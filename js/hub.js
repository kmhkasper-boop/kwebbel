/* Kwebbel – praten met de huis-hub (alleen versleutelde pakketjes). */
(function (G) {
  'use strict';
  const DB = () => G.KDB, KC = () => G.KC, S = () => G.KW.S;
  const te = new TextEncoder();

  function toast(m, ms) { if (G.KW && G.KW !== G) { /* filled after app loads */ } }

  const H = {
    cfg: null, online: false, pushing: false, timer: 0, ev: null, flushBusy: false,
    lastErr: '', lastPush: null, maxBlob: 50 * 1024 * 1024,
  };

  function headers() {
    return H.cfg && H.cfg.auth ? { Authorization: 'Bearer ' + H.cfg.id + ':' + H.cfg.auth } : {};
  }
  function mixed(url) {
    try { return location.protocol === 'https:' && new URL(url, location.href).protocol === 'http:'; }
    catch (e) { return false; }
  }
  async function req(path, opt) {
    if (!H.cfg || !H.cfg.url) throw new Error('geen hub');
    if (mixed(H.cfg.url)) throw new Error('mixed-https');
    const o = Object.assign({ headers: Object.assign({ 'Content-Type': 'application/json' }, headers(), (opt && opt.headers) || {}) }, opt || {});
    if (o.body instanceof ArrayBuffer || o.body instanceof Uint8Array) {
      delete o.headers['Content-Type'];
    }
    const r = await fetch(H.cfg.url.replace(/\/+$/, '') + path, o);
    const ct = r.headers.get('content-type') || '';
    const body = ct.includes('json') ? await r.json() : await r.arrayBuffer();
    if (!r.ok) {
      const err = (body && body.error) || ('fout ' + r.status);
      const e = new Error(err); e.status = r.status; e.body = body; throw e;
    }
    return body;
  }

  function parseCode(text) {
    text = String(text || '').trim();
    if (!text.startsWith('KWH1:')) throw new Error('Dit is geen hub-code');
    let s = text.slice(5).replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    const j = JSON.parse(atob(s));
    if (!j.u || !j.i || !j.t) throw new Error('Deze code is onvolledig');
    return j;
  }

  async function save() { await DB().put('kv', H.cfg, 'hub'); }
  async function load() {
    H.cfg = (await DB().get('kv', 'hub')) || null;
    return H.cfg;
  }

  async function pair(code) {
    const j = typeof code === 'string' ? parseCode(code) : code;
    if (mixed(j.u)) {
      const e = new Error('mixed-https'); e.info = j; throw e;
    }
    const info = await fetch(j.u.replace(/\/+$/, '') + '/v1/info', { cache: 'no-store' }).then((r) => r.json());
    if (info.id && j.i && info.id !== j.i) throw new Error('Dit is een andere hub dan de code zegt');
    const me = S().me, prof = S().prof;
    const body = { id: me.id, sp: me.sp, ep: me.ep, name: prof.name, avatar: prof.avatar, color: prof.color, role: me.role, token: j.t, ts: Date.now() };
    const r = await fetch(j.u.replace(/\/+$/, '') + '/v1/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const out = await r.json();
    if (!r.ok) throw new Error(out.error || 'Koppelen lukte niet');
    H.cfg = { url: j.u.replace(/\/+$/, ''), id: me.id, hubId: out.id || j.i, name: out.name || j.n || info.name, auth: out.auth, vapid: out.vapidPublicKey || info.vapidPublicKey, added: Date.now() };
    H.maxBlob = out.maxBlob || info.maxBlob || H.maxBlob;
    await save();
    H.online = true;
    start();
    return H.cfg;
  }

  async function unpair() {
    try { if (H.cfg) await req('/v1/unpair', { method: 'POST', body: '{}' }); } catch (e) {}
    stop();
    H.cfg = null; H.online = false;
    await DB().del('kv', 'hub');
  }

  function stop() {
    if (H.timer) { clearInterval(H.timer); H.timer = 0; }
    if (H.linkTimer) { clearInterval(H.linkTimer); H.linkTimer = 0; }
    if (H.ev) { try { H.ev.close(); } catch (e) {} H.ev = null; }
  }

  function start() {
    stop();
    if (!H.cfg) return;
    sync().catch(() => {});
    H.timer = setInterval(() => sync().catch(() => {}), 20000);
    if (H.linkTimer) clearInterval(H.linkTimer);
    H.linkTimer = setInterval(() => autoLink().catch(() => {}), 7000);
    openEvents();
  }

  function openEvents() {
    if (!H.cfg || mixed(H.cfg.url) || typeof EventSource === 'undefined') return;
    try {
      // EventSource cannot set Authorization headers. Use fetch-stream if possible; else poll only.
      // We poll + a fetch-based SSE.
      sseFetch();
    } catch (e) {}
  }

  async function sseFetch() {
    if (!H.cfg || H._sseWait) return;
    H._sseWait = true;
    try {
      const r = await fetch(H.cfg.url.replace(/\/+$/, '') + '/v1/events', { headers: headers() });
      if (!r.ok || !r.body) return;
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      H.online = true;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          if (/event: inbox|event: receipt|event: signal|event: peer/.test(chunk)) sync().catch(() => {});
        }
      }
    } catch (e) { H.online = false; }
    finally {
      H._sseWait = false;
      if (H.cfg) setTimeout(() => { if (H.cfg && !H._sseWait) sseFetch(); }, 3000);
    }
  }

  async function sync() {
    if (!H.cfg) return;
    try {
      const box = await req('/v1/inbox');
      H.online = true; H.lastErr = '';
      for (const it of (box.items || [])) {
        try { await take(it); } catch (e) { console.warn('hub take', e); }
      }
      for (const rec of (box.receipts || [])) {
        try { await applyReceipt(rec); } catch (e) {}
      }
      if ((box.receipts || []).length) {
        await req('/v1/ack', { method: 'POST', body: JSON.stringify({ ids: [], receipts: box.receipts.map((r) => r.id) }) });
      }
      const sigIds = [];
      for (const sg of (box.signals || [])) {
        try { await takeSignal(sg); sigIds.push(sg.id); } catch (e) { console.warn('hub signal', e); }
      }
      if (sigIds.length) await req('/v1/ack-signal', { method: 'POST', body: JSON.stringify({ ids: sigIds }) });
      await flush();
      autoLink().catch((e) => console.warn('autolink', e));
    } catch (e) {
      H.online = false;
      H.lastErr = e.message === 'mixed-https' ? 'mixed' : (e.message || 'offline');
    }
    if (G.KW && G.KW.refresh) G.KW.refresh();
  }

  async function take(it) {
    const env = new Uint8Array(await req('/v1/blob/' + encodeURIComponent(it.id), { headers: headers() }));
    const peer = S().contacts.get(it.from);
    const unpacked = await openEnvelope(it.from, peer, env);
    await ingest(unpacked, it.from, peer);
    await req('/v1/ack', { method: 'POST', body: JSON.stringify({ ids: [it.id] }) });
  }

  async function openEnvelope(fromId, peer, env) {
    if (!peer) throw new Error('onbekende afzender');
    const plain = await KC().openFrom(S().me, peer.sp, peer.ep, env);
    return KC().unpackStore(plain);
  }

  async function ingest(pack, fromId, peer) {
    const m = pack.json;
    if (m.k === 'm') {
      const ex = await DB().get('msgs', m.id);
      if (ex && (ex.status === 'received' || ex.status === 'delivered' || ex.from === S().me.id)) return;
      if (ex && ex.conv !== peer.id) return;
      const rec = {
        id: m.id, conv: peer.id, from: peer.id, ts: Math.min(Date.now(), m.ts || Date.now()),
        kind: ['text', 'photo', 'video', 'voice', 'file'].includes(m.kind) ? m.kind : 'file',
        text: m.kind === 'text' ? String(m.text || '').slice(0, 5000) : undefined,
        name: m.name, size: +m.size || (pack.file ? pack.file.length : 0), type: m.type, dur: m.dur,
        fid: m.fid || undefined, status: 'received', prog: 1, via: 'hub',
      };
      if (pack.file && rec.fid) {
        const blob = new Blob([pack.file], { type: rec.type || 'application/octet-stream' });
        await DB().putFile(rec.fid, blob);
      } else if (pack.file && !rec.fid) {
        rec.fid = 'h-' + rec.id; await DB().putFile(rec.fid, new Blob([pack.file], { type: rec.type || 'application/octet-stream' }));
      }
      await DB().put('msgs', rec);
      if (G.KW && G.KW._receivedHub) await G.KW._receivedHub(rec, peer);
    } else if (m.k === 'cp' && peer.role === 'child') {
      const id = peer.id + '|' + m.id;
      const ex = await DB().get('mirror', id);
      if (ex && ex.status === 'received') return;
      const rec = { id, child: peer.id, conv: m.conv, dir: m.dir === 'out' ? 'out' : 'in', m: m.m, fid: m.fid || null, ts: (m.m && m.m.ts) || Date.now(), status: 'received', via: 'hub' };
      if (pack.file && rec.fid) await DB().putFile(rec.fid, new Blob([pack.file], { type: (m.m && m.m.type) || 'application/octet-stream' }));
      await DB().put('mirror', rec);
      if (G.KW && G.KW.refresh) G.KW.refresh();
    }
  }

  async function applyReceipt(rec) {
    const m = await DB().get('msgs', rec.of);
    if (!m) return;
    if (m.status === 'sent' || m.status === 'queued') { m.status = 'delivered'; await DB().put('msgs', m); }
  }

  async function packFor(peer, json, fileBlob) {
    let fileU8 = null;
    if (fileBlob) {
      const buf = await fileBlob.arrayBuffer();
      fileU8 = new Uint8Array(buf);
    }
    const plain = KC().packStore(json, fileU8);
    return KC().sealTo(S().me, peer.ep, plain);
  }

  async function sendRaw(to, msgId, u8) {
    const path = '/v1/send?to=' + encodeURIComponent(to) + '&id=' + encodeURIComponent(msgId);
    return req(path, { method: 'POST', body: u8, headers: Object.assign({}, headers()) });
  }

  async function enqueue(m) {
    if (!H.cfg || !m || m._hubOk) return false;
    const peer = S().contacts.get(m.conv); if (!peer) return false;
    if (m.fid && (m.size || 0) > H.maxBlob) return false;
    try {
      let file = null;
      if (m.fid) file = await DB().getFile(m.fid);
      const u8 = await packFor(peer, Object.assign({ k: 'm' }, G.KW._meta ? G.KW._meta(m) : metaLocal(m), { fid: m.fid || null }), file);
      await sendRaw(peer.id, m.id, u8);
      m._hubOk = true;
      if (m.status === 'queued') { m.status = 'sent'; m.via = 'hub'; await DB().put('msgs', m); if (G.KW.refresh) G.KW.refresh(); }
      return true;
    } catch (e) {
      if (e.status === 404) { /* ontvanger niet op deze hub */ }
      H.lastErr = e.message || 'send';
      return false;
    }
  }

  async function enqueueCopy(q, m, convContact) {
    if (!H.cfg || !q) return false;
    const parent = S().contacts.get(q.parent); if (!parent) return false;
    try {
      const withFile = !!(m.fid && S().settings.copyFiles !== false && (m.size || 0) <= 50 * 1024 * 1024 && (m.size || 0) <= H.maxBlob);
      const file = withFile && m.fid ? await DB().getFile(m.fid) : null;
      const c = convContact || S().contacts.get(m.conv) || { id: m.conv, name: '?' };
      const json = { k: 'cp', id: q.id, conv: { id: c.id, name: c.name, avatar: c.avatar, color: c.color }, dir: m.from === S().me.id ? 'out' : 'in', m: G.KW._meta ? G.KW._meta(m) : metaLocal(m), fid: withFile ? m.fid : null };
      const u8 = await packFor(parent, json, file);
      await sendRaw(parent.id, q.id, u8);
      q._hubOk = true;
      return true;
    } catch (e) { return false; }
  }

  function metaLocal(m) { return { id: m.id, ts: m.ts, from: m.from, kind: m.kind, text: m.text, name: m.name, size: m.size, type: m.type, dur: m.dur }; }

  async function flush() {
    if (!H.cfg || H.flushBusy) return;
    H.flushBusy = true;
    try {
      const me = S().me; if (!me) return;
      const all = await DB().all('msgs');
      for (const m of all) {
        if (m.from === me.id && (m.status === 'queued' || (m.status === 'sent' && !m._hubOk && m.via !== 'p2p-only'))) {
          // only push queued (not yet sent). If already sent via p2p, skip.
          if (m.status === 'queued') await enqueue(m);
        }
      }
      const copies = await DB().all('copyq');
      for (const q of copies) {
        if (q._hubOk) continue;
        const m = await DB().get('msgs', q.msgId);
        if (m) await enqueueCopy(q, m);
      }
    } finally { H.flushBusy = false; }
  }

  function b64ToU8(s) {
    s = String(s).replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u;
  }

  function canPush() {
    if (!('serviceWorker' in navigator) || !('PushManager' in G) || !('Notification' in G)) return { ok: false, why: 'Dit apparaat of deze browser ondersteunt geen meldingen.' };
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const stand = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    if (ios && !stand) return { ok: false, why: 'iphone-install', ios: true };
    if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return { ok: false, why: 'Meldingen werken alleen via https (of op deze computer zelf).' };
    return { ok: true, ios };
  }

  async function enablePush() {
    const c = canPush();
    if (!c.ok) throw new Error(c.why);
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('Geen toestemming voor meldingen');
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const key = b64ToU8(H.cfg.vapid);
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    }
    const raw = sub.toJSON();
    await req('/v1/push', { method: 'POST', body: JSON.stringify(raw) });
    H.pushing = true;
    S().settings.notify = true;
    if (G.KW && G.KW._saveSettings) await G.KW._saveSettings();
    else await DB().put('kv', S().settings, 'settings');
    return raw;
  }

  async function testPush() { return req('/v1/push/test', { method: 'POST', body: '{}' }); }


  /* Automatisch opnieuw verbinden via de hub: geen QR. Degene met de 'hoogste' id stuurt de offer. */
  const pendingL = new Map();
  function iOffer(peerId) { return !!(S().me && S().me.id > peerId); }
  function alreadyOn(id) { const s = S().sess && S().sess.get(id); return s && !s.closed && (s.ready || s.helloSent); }

  function b64std(s) {
    s = String(s).replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u;
  }

  async function postSignal(to, typ, obj) {
    const peer = S().contacts.get(to); if (!peer) throw new Error('geen contact');
    const u8 = await packFor(peer, Object.assign({ k: 'sig', typ }, obj), null);
    return req('/v1/signal?to=' + encodeURIComponent(to) + '&typ=' + encodeURIComponent(typ), { method: 'POST', body: u8, headers: Object.assign({}, headers()) });
  }

  async function takeSignal(sg) {
    const peer = S().contacts.get(sg.from);
    if (!peer) return;
    const env = sg.blob ? b64std(sg.blob) : new Uint8Array(await req('/v1/signal/' + encodeURIComponent(sg.id), { headers: headers() }));
    const pack = await openEnvelope(sg.from, peer, env);
    const j = pack.json || {};
    const typ = j.typ || sg.typ;
    if (typ === 'offer' && j.sdp) await handleOffer(peer, j);
    else if (typ === 'answer' && j.sdp) await handleAnswer(peer, j);
  }

  async function handleOffer(peer, j) {
    if (alreadyOn(peer.id)) return;
    if (iOffer(peer.id) && pendingL.has(peer.id)) return; // glare: wij hadden al een offer
    dropPending(peer.id);
    if (!G.KLink || !G.KW || !G.KW._startHubSession) return;
    const L = await G.KLink.signalAccept(peer, j.sdp, { stun: true });
    pendingL.set(peer.id, L);
    G.KW._startHubSession(L, peer);
    await postSignal(peer.id, 'answer', { typ: 'answer', sdp: L.answerSdp });
  }

  async function handleAnswer(peer, j) {
    const L = pendingL.get(peer.id);
    if (!L || !L.offerSdp || !G.KLink) return;
    await G.KLink.signalApplyAnswer(L, j.sdp);
  }

  function dropPending(id) {
    const L = pendingL.get(id);
    if (L) {
      pendingL.delete(id);
      const s = S().sess && S().sess.get(id);
      if (s && s.pc === L.pc && s.ready) return;
      try { L.pc.close(); } catch (e) {}
    }
  }

  async function sendOffer(peer) {
    if (!iOffer(peer.id) || alreadyOn(peer.id)) return;
    if (!G.KLink || !G.KW || !G.KW._startHubSession) return;
    const old = pendingL.get(peer.id);
    if (old && old._t && Date.now() - old._t < 10000) return;
    dropPending(peer.id);
    const L = await G.KLink.signalOffer(peer, { stun: true });
    L._t = Date.now();
    pendingL.set(peer.id, L);
    G.KW._startHubSession(L, peer);
    await postSignal(peer.id, 'offer', { typ: 'offer', sdp: L.offerSdp });
  }

  async function autoLink() {
    if (!H.cfg || !H.online || !S().contacts) return;
    for (const c of S().contacts.values()) {
      try { await sendOffer(c); } catch (e) { console.warn('offer', e); }
    }
  }

  function status() {
    if (!H.cfg) return 'none';
    if (H.online) return 'on';
    if (H.lastErr === 'mixed' || H.lastErr === 'mixed-https') return 'mixed';
    return 'off';
  }

  G.KHub = H;
  H.parseCode = parseCode; H.mixed = mixed; H.load = load; H.save = save;
  H.pair = pair; H.unpair = unpair; H.start = start; H.stop = stop; H.sync = sync;
  H.enqueue = enqueue; H.enqueueCopy = enqueueCopy; H.flush = flush;
  H.enablePush = enablePush; H.testPush = testPush; H.canPush = canPush; H.status = status;
  H.req = req; H.autoLink = autoLink; H.postSignal = postSignal; H.pendingL = pendingL;
})(window);

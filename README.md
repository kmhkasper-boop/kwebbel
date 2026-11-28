# Kwebbel

Veilig kletsen, foto’s, bestanden en spraakberichtjes sturen. Voor kinderen die nog geen WhatsApp mogen. Versleuteld, zonder account of reclame.

**App:** https://kmhkasper-boop.github.io/kwebbel/

## Wat is er nieuw in 1.1

- **Huis-hub** (optioneel, op je eigen Mac of Raspberry Pi): berichtjes komen aan als de app even dicht is. De hub bewaart alleen versleutelde pakketjes en kan ze niet lezen.
- **Eén keer koppelen.** Na de eerste QR-code (vriendje toevoegen) verbindt Kwebbel daarna **vanzelf** via de hub, ook als je de app sluit en later weer opent. Een code scannen is alleen nog nodig als de hub niet bereikbaar is.
- **Meldingen** (“Nieuw bericht van …”, zonder de tekst van het bericht). Op iPhone: app op het beginscherm, iOS 16.4+.

Zie de map **Kwebbel-hub** (installer + handleiding) en de [handleiding voor ouders](Kwebbel-handleiding-voor-ouders.pdf).

## Zonder hub (zoals 1.0)

Dan gaan berichten rechtstreeks over hetzelfde wifi, zolang beide apps openstaan. Verbinden doe je met een QR-code. Op een gast- of schoolnetwerk lukt dat vaak niet (client-isolatie). Een telefoon-hotspot werkt meestal wel.

## Eerlijke beperkingen

- **Hub uit of Mac in slaapstand:** geen bezorging en geen automatische herverbinding; val terug op een QR-code op hetzelfde wifi.
- **GitHub Pages is https:** de app kan geen `http://` in huis aanroepen. Gebruik de Cloudflare Tunnel in de hub (opt-in; data blijft versleuteld) of een vast https-adres.
- **Meldingen** hebben internet nodig (Apple/Google). De inhoud van het bericht gaat niet mee.
- **iPhone:** bij een vergrendeld scherm of wisselen van app stopt een rechtstreekse (P2P) verbinding snel. Met de hub blijven berichtjes bewaard; meldingen vragen de app op het beginscherm.
- Niet getest is telt niet als garantie: we hebben de hub en de app getest in browsers (o.a. sluiten/heropenen zonder code, en Web Push naar een test-eindpunt). Op een echte iPhone hangt meldingen-gedrag af van iOS.

## Techniek

End-to-end: ECDH P-256, ECDSA, AES-256-GCM. De hub ziet alleen van, naar en grootte. Bron: deze map (`app/`, `hub/`). Tests: `python3 test-e2e.py`.

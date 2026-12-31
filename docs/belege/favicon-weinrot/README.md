# Beleg Favicon mit weißem Flügel auf Weinrot

`vorher-nachher.jpg`: oben vorher (gezeichneter Flügel auf Schwarz), unten nachher. Spalten: `favicon.svg` im dunklen Tab und `favicon.ico` im hellen Tab (je 16 px), `favicon.svg` (64 px), `favicon.ico` (32 px), `apple-touch-icon.png`.

- Vorlage ist das Profilbild auf X, LinkedIn und TikTok. `apple-touch-icon.png` ist genau dieses Bild in 180 px.
- `favicon.svg` und `favicon.ico` zeigen denselben Flügel (`apps/web/public/assets/gestaltung/geschichte/reel-fluegel.png`), für 16 px aufgehellt, auf `#6b2634`. Das ist etwas heller als das Weinrot der Seite (`#55222e`), das in einem dunklen Tab kaum zu sehen ist.
- `?v=3` an den Adressen lässt Browser das neue Bild laden.
- Das Logo im KI-Assistenten (`src/utils/brand-icon-data.js`, `public/brand/hermes-icon.png`) ist unverändert.

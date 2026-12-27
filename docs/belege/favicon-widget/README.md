# Beleg Favicon im Look des neuen Widgets

`vorher-nachher.jpg`: obere Zeile vorher (master `2a75f071f`), untere Zeile nachher. Spalten: `favicon.svg`, `favicon.ico` (32 px, vergroessert), `apple-touch-icon.png`.

- Flügel-Marke unverändert, nur Farben: Flügel marmorweiß `#f2ece3`, Grund warmes Dunkel `#15130f` (Thema Nacht des Anruf-Widgets, siehe `docs/belege/widgets-4397/`). Vorher Weiß auf Marineblau `#18192d`.
- Umfärbung per Helligkeitsabbildung auf die bestehenden Bilder (Anti-Aliasing bleibt).
- `src/utils/brand-icon-data.js` (MCP-serverInfo-Icon) und alle Widget-HTML-Dateien sind unverändert.

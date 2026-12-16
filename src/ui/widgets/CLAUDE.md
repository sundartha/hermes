# Widgets

Je Widget ein Ordner `src/ui/widgets/<widget>/` mit:

- `start.ts`: einziger Einstieg; nur diese Datei tut beim Laden etwas.
- `geruest.html`: das Gerüst der Seite, mit beiden Marken `/*__AUSSEHEN__*/` und `<!--__CODE__-->`.
- `aussehen.css`: das Aussehen.

Gemeinsamer Code liegt in `src/ui/widgets/gemeinsam/`. Alle Dateien außer `start.ts` stellen nur Funktionen bereit.

- Imports nur innerhalb von `src/ui/widgets/`; der Bau bricht sonst ab.
- Keine Node-Globals (`process`, `require`, `Buffer`, `__dirname`): Die Typprüfung (`tsconfig.json` hier, `types: []`) kennt sie nicht.
- Gebaut wird nur über `src/ui/widget-bauen.ts`.

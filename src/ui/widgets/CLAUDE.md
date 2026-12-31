# Widgets

Je Widget ein Ordner `src/ui/widgets/<widget>/` mit:

- `start.ts`: einziger Einstieg; nur diese Datei tut beim Laden etwas.
- `geruest.html`: das Gerüst der Seite, mit beiden Marken `/*__AUSSEHEN__*/` und `<!--__CODE__-->`.
- `aussehen.css`: das Aussehen.
- `schrift.woff2`: nur bei der Anrufkarte, deren Gerüst die Marke `/*__SCHRIFT__*/` trägt. Der Bau bettet dort Space Grotesk ein (lateinische Zeichen, alles andere erscheint in der Systemschrift). Auf der Website bleibt die Marke leer: Die Seite lädt die Schrift selbst, und ihre Inhaltsrichtlinie verbietet Schriften als `data:`.

Gemeinsamer Code liegt in `src/ui/widgets/gemeinsam/`. Alle Dateien außer `start.ts` stellen nur Funktionen bereit.

- Sonderfall: `src/ui/widgets/uebersetzung/` hat nur `start.ts`, kein Gerüst und kein Aussehen; der Ordner entfällt, sobald alle Karten ihr eigenes `start.ts` haben (#8069 bis #8071).
- Imports nur innerhalb von `src/ui/widgets/`; der Bau bricht sonst ab.
- Keine Node-Globals (`process`, `require`, `Buffer`, `__dirname`): Die Typprüfung (`tsconfig.json` hier, `types: []`) kennt sie nicht.
- Gebaut wird nur über `src/ui/widget-bauen.ts`.
- Gerüst, Aussehen, Karten-CSS und Flügel setzt nur `src/ui/karte-zusammensetzen.ts` zusammen. Die Datei rechnet nur auf Text und lädt weder `node:`-Module noch `config.ts` oder esbuild, damit auch der Bau der Website sie benutzen kann.
- Die Website zeigt die Anrufkarte in der Geschichte der Startseite (`schattenInhalt` für Gerüst und Stile, `Karte` für das Verhalten). Eine Änderung an der Karte ist dort nach dem nächsten Bau zu sehen; ein neues sichtbares Wort braucht eine deutsche Beschriftung in `KARTE_DEUTSCH` (`apps/web/src/lib/texte/geschichte.js`).
- Der Flügel der Anrufkarte bewegt sich nur nach einem bestätigten Stand (`Karte.anrufStatus`: Antwort auf `get_call_status`, auf der Website das Drehbuch). `Karte.anrufGemeldet` nimmt das Ergebnis von `place_call`, das immer `dialing` meldet, und füllt nur die Texte. Die Rechnung steht in `call/bewegung.ts` (ohne DOM), Zeichnen und Bildschleife in `call/szene.ts`.
- Was im Fach der Anrufkarte steht, entscheidet allein `fachInhalt` in `call/fach.ts`; `Fach` schreibt es. Nach dem Ende des Anrufs wechselt der Text erst, wenn der Flügel zurück ist (`Szene.unterwegs`), sofort bei „Bewegung reduzieren“, unsichtbarer Karte und `haltStill`. Dieselbe Funktion entscheidet, was dabei unten rechts steht: der Knopf für die nächsten Schritte, „No next steps“ oder die Uhrzeit.
- Welche Gesprächszeile neu ist und wann welches Wort erscheint, entscheidet allein `call/satz.ts`. Als gesehen zählen nur Zeilen aus einem bestätigten Stand. Bei „Bewegung reduzieren“, unsichtbarer Karte und `haltStill` steht der neueste Satz sofort ganz da.
- `Karte.haltStill` hält Flügel, Büste und Lichter an und lässt den Glasfilter weg, damit das Scrollen auf der Website flüssig bleibt; im Chat ruft es niemand auf. Eine neue Endlosbewegung gehört in die Regel `.w[data-still]` in `call/aussehen.css`, einmalige Bewegungen wie `.rise` nicht: Neue Zeilen blieben sonst unsichtbar.
- „Send feedback“ baut `gemeinsam/feedback.ts` erst beim Start aus `start.ts` in die Marke jeder Karte ein, nicht über das Gerüst. So erscheint es nur im Chat und nicht auf der Website. In der Anrufkarte bleibt es verborgen, bis der Anruf zu Ende ist (`call/aussehen.css`), damit neben „Cancel call“ nichts steht. Offen legt sich das Blatt über die Karte; die Anrufkarte behält dabei ihre Höhe.
- Die HTML-Widgets neben diesem Dokument bekommen gemeinsamen Code bis zu ihrem Umzug nur über das Bündel aus `widget-bauen.ts`.

`bruecke/` hat nur `start.ts`: den Einstieg der Brücke zum Chat-Programm (`gemeinsam/bruecke-felder.ts`, `gemeinsam/bruecke-host.ts`). Der Katalog setzt sie vor `</body>` jedes Widgets ein. Die Brücke nimmt nur Nachrichten vom Elternfenster an.
- Bis Karten-CSS und Flügel-CSS/-Markup umgezogen sind, trägt das Gerüst zusätzlich `/*__HUD_CARD_CSS__*/`, `/*__WING_CSS__*/` und `<!--__WING_MARKUP__-->`; `karte-zusammensetzen.ts` setzt sie ein. `seiteBauen` bündelt ohne Leerraum (`minifyWhitespace`).

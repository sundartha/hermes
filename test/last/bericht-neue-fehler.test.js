import assert from "node:assert/strict";
import { test } from "node:test";

import { baueBericht } from "../../scripts/last/bericht.mjs";
import { FEHLT, laeufe } from "./bericht-welt.js";

const NIE_GEMESSEN = [FEHLT, FEHLT, FEHLT];
const SCHNELL = [100, 100, 100];
const LANGSAM = [900, 900, 900];

const FAELLE = [
  { fall: "keine Seite hat Fehler", ohneNeueFehler: true },
  { fall: "beide Seiten haben gleich viele Fehler, nur in anderen Runden", vorher: { fehlerquoteProzent: [2, 0, 0], verloreneAnrufe: [0, 3, 0] }, nachher: { fehlerquoteProzent: [0, 0, 2], verloreneAnrufe: [3, 0, 0] }, ohneNeueFehler: true },
  { fall: "der neue Stand hat weniger Fehler", vorher: { fehlerquoteProzent: [2, 2, 2], verloreneAnrufe: [1, 1, 1] }, ohneNeueFehler: true },
  { fall: "der neue Stand ist nur langsamer", vorher: { anweisungen: SCHNELL }, nachher: { anweisungen: LANGSAM }, ohneNeueFehler: true },
  { fall: "nur Starts wurden verpasst", nachher: { verpassteStarts: [0, 7, 0] }, ohneNeueFehler: true },
  { fall: "die Fehlerquote steigt in einer Runde", nachher: { fehlerquoteProzent: [0, 0.1, 0] }, ohneNeueFehler: false },
  { fall: "ein Anruf geht verloren", nachher: { verloreneAnrufe: [0, 0, 1] }, ohneNeueFehler: false },
  { fall: "ein Anruf geht verloren, während die Fehlerquote sinkt und alles schneller wird", vorher: { fehlerquoteProzent: [2, 2, 2], anweisungen: LANGSAM }, nachher: { verloreneAnrufe: [1, 0, 0], anweisungen: SCHNELL }, ohneNeueFehler: false },
  { fall: "ein Anruf geht verloren, und zugleich wurden Starts verpasst", nachher: { verloreneAnrufe: [1, 0, 0], verpassteStarts: [0, 7, 0] }, ohneNeueFehler: false },
  { fall: "beim neuen Stand endet kein Anruf, verlorene sind deshalb nicht zählbar", nachher: { verloreneAnrufe: NIE_GEMESSEN }, ohneNeueFehler: false },
  { fall: "beim neuen Stand endet nur in einer Runde kein Anruf", nachher: { verloreneAnrufe: [0, FEHLT, 0] }, ohneNeueFehler: false },
  { fall: "die Fehlerquote fehlt in einer Runde des alten Stands", vorher: { fehlerquoteProzent: [FEHLT, 0, 0] }, ohneNeueFehler: false },
  { fall: "verlorene Anrufe sind auf keiner Seite gemessen", vorher: { verloreneAnrufe: NIE_GEMESSEN }, nachher: { verloreneAnrufe: NIE_GEMESSEN }, ohneNeueFehler: false },
  { fall: "die Fehlerquote ist auf keiner Seite gemessen", vorher: { fehlerquoteProzent: NIE_GEMESSEN }, nachher: { fehlerquoteProzent: NIE_GEMESSEN }, ohneNeueFehler: false },
];

for (const { fall, vorher, nachher, ohneNeueFehler } of FAELLE) {
  test(`Vergleich zweier Stände, ${fall}: ${ohneNeueFehler ? "ohne neue Fehler" : "neue Fehler sind nicht ausgeschlossen"}`, () => {
    const bericht = baueBericht({ vorher: laeufe(vorher), nachher: laeufe(nachher), gepaart: true });
    assert.equal(bericht.ohneNeueFehler, ohneNeueFehler, bericht.markdown);
  });
}

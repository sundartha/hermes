import assert from "node:assert/strict";
import { test } from "node:test";

import { zuLoeschendeNummern } from "../../src/nummern/nummern-loeschauswahl.ts";

const JETZT_MS = Date.parse("2026-12-30T12:00:00.000Z");
const nummer = (nr, werte = {}) => ({
  id: `pn_${nr}`,
  e164: `+493055500400${nr}`,
  connectionId: "conn_1",
  gekauftAm: "2026-12-01T12:00:00.000Z",
  ...werte,
});
const VOR_24_H_UND_1_MS = "2026-12-29T11:59:59.999Z";
const VOR_24_H = "2026-12-29T12:00:00.000Z";
const VOR_1_H = "2026-12-30T11:00:00.000Z";

const FAELLE = [
  { lage: "24 Stunden und 1 Millisekunde alt", nummern: [nummer(1, { gekauftAm: VOR_24_H_UND_1_MS })], loeschen: ["pn_1"], anzahl: 1, hindernis: null },
  { lage: "genau 24 Stunden alt", nummern: [nummer(1, { gekauftAm: VOR_24_H })], loeschen: [], anzahl: 0, hindernis: null },
  { lage: "1 Stunde alt", nummern: [nummer(1, { gekauftAm: VOR_1_H })], loeschen: [], anzahl: 0, hindernis: null },
  { lage: "1 Stunde alt, Löschen nicht freigegeben", nummern: [nummer(1, { gekauftAm: VOR_1_H })], freigegeben: false, loeschen: [], anzahl: 0, hindernis: null },
  { lage: "ohne Kaufdatum", nummern: [nummer(1, { gekauftAm: null })], loeschen: [], anzahl: 0, hindernis: null },
  { lage: "alt, an der Verbindung einer anderen Umgebung", nummern: [nummer(1, { connectionId: "conn_andere" })], loeschen: [], anzahl: 0, hindernis: null },
  { lage: "alt, ohne Verbindung", nummern: [nummer(1, { connectionId: null })], loeschen: [], anzahl: 0, hindernis: null },
  { lage: "alt, eigene Verbindung und Verbindung der Nummer leer", nummern: [nummer(1, { connectionId: "" })], eigeneVerbindung: "", loeschen: [], anzahl: 0, hindernis: null },
  { lage: "drei alte Nummern", nummern: [nummer(1), nummer(2), nummer(3)], loeschen: ["pn_1", "pn_2", "pn_3"], anzahl: 3, hindernis: null },
  { lage: "vier alte Nummern", nummern: [nummer(1), nummer(2), nummer(3), nummer(4)], loeschen: [], anzahl: 4, hindernis: "zu_viele" },
  { lage: "alt, Löschen nicht freigegeben", nummern: [nummer(1)], freigegeben: false, loeschen: [], anzahl: 1, hindernis: "nicht_freigegeben" },
  { lage: "vier alte Nummern, Löschen nicht freigegeben", nummern: [nummer(1), nummer(2), nummer(3), nummer(4)], freigegeben: false, loeschen: [], anzahl: 4, hindernis: "nicht_freigegeben" },
];

for (const { lage, nummern, eigeneVerbindung = "conn_1", freigegeben = true, loeschen, anzahl, hindernis } of FAELLE) {
  test(`Nummer ohne Konto, ${lage}: ${loeschen.length} werden gelöscht, Hindernis ${hindernis ?? "keins"}`, () => {
    const auswahl = zuLoeschendeNummern({ nummernOhneKonto: nummern, eigeneVerbindung, jetztMs: JETZT_MS, freigegeben });
    assert.deepEqual({ ...auswahl, loeschen: auswahl.loeschen.map(({ id }) => id) }, { loeschen, anzahl, hindernis });
  });
}

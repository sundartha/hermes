import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufkosten } from "../../src/store/eingang.js";

const MANDANT = "t_ohne_speicher";
const ANRUF = "call_ohne_speicher";

const KOSTENZEILE = Object.freeze({
  tenantId: MANDANT,
  callId: ANRUF,
  elevenlabsMikroUsd: 120_000,
  telnyxMinuten: 2,
  telnyxMikroUsd: 80_200,
  elevenlabsLoeschenOffen: true,
});

const ANFRAGE = Object.freeze({
  seitIso: "2026-03-01T10:00:00.000Z",
  bisIso: "2026-03-04T09:58:00.000Z",
  bepreisteZiele: [],
});

const AUFRUFE = [
  { fall: "ablegen tut nichts", aufruf: () => anrufkosten.ablegen(KOSTENZEILE), ergebnis: undefined },
  { fall: "gespraechGeloescht tut nichts", aufruf: () => anrufkosten.gespraechGeloescht({ tenantId: MANDANT, callId: ANRUF }), ergebnis: undefined },
  { fall: "offeneAnrufe liefert keine Anrufe", aufruf: () => anrufkosten.offeneAnrufe(ANFRAGE), ergebnis: [] },
  {
    fall: "unbestimmbarVermerken vermerkt nichts",
    aufruf: () => anrufkosten.unbestimmbarVermerken({ tenantId: MANDANT, callId: ANRUF, grund: "kein_minutenpreis" }),
    ergebnis: false,
  },
];

for (const { fall, aufruf, ergebnis } of AUFRUFE)
  test(`anrufkosten ohne geöffneten Speicher: ${fall}`, async () => {
    assert.deepEqual(await aufruf(), ergebnis);
  });

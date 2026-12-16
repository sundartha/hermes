import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufkosten } from "../../src/store.js";

const MANDANT = "t_ohne_speicher";
const ANRUF = "call_ohne_speicher";
const ELEVENLABS_MIKRO_USD = 120_000;

const KOSTENZEILE = Object.freeze({
  tenantId: MANDANT,
  callId: ANRUF,
  elevenlabsMikroUsd: ELEVENLABS_MIKRO_USD,
  geprueft: false,
  telnyxMinuten: 2,
  telnyxMikroUsd: 80_200,
});

const ANFRAGE = Object.freeze({
  seitIso: "2026-03-01T10:00:00.000Z",
  bisIso: "2026-03-04T09:58:00.000Z",
  reifBisIso: "2026-03-04T05:00:00.000Z",
});

const AUFRUFE = [
  { fall: "ablegen tut nichts", aufruf: () => anrufkosten.ablegen(KOSTENZEILE), ergebnis: undefined },
  {
    fall: "elevenlabsGeprueft tut nichts",
    aufruf: () => anrufkosten.elevenlabsGeprueft({ tenantId: MANDANT, callId: ANRUF, elevenlabsMikroUsd: ELEVENLABS_MIKRO_USD }),
    ergebnis: undefined,
  },
  { fall: "offeneAnrufe liefert keine Anrufe", aufruf: () => anrufkosten.offeneAnrufe(ANFRAGE), ergebnis: [] },
];

for (const { fall, aufruf, ergebnis } of AUFRUFE)
  test(`anrufkosten ohne geöffneten Speicher: ${fall}`, async () => {
    assert.deepEqual(await aufruf(), ergebnis);
  });

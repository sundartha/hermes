import { mock } from "node:test";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";

const LAENGER_ALS_JEDE_PAUSE_MS = 8000;
const PLATZHALTER_DER_TESTUHR_MS = 2_147_483_647;

const pauseVergeht = () => steuereTestUhr({ art: "vorstellen", ms: LAENGER_ALS_JEDE_PAUSE_MS });

export async function mitVergehendenPausen(arbeit, vergeht = pauseVergeht) {
  const gescheitert = new Set();
  const { fetch: echtesFetch } = globalThis;
  steuereTestUhr({ art: "anhalten" });

  const wecker = mock.method(globalThis, "setTimeout");
  const gestellteWecker = () => {
    const { calls } = wecker.mock;
    return calls.filter(({ arguments: [, ms] }) => ms === PLATZHALTER_DER_TESTUHR_MS).length;
  };

  const lassPauseVergehen = (adresse, bisher) => {
    if (!gescheitert.has(adresse)) return;
    if (gestellteWecker() > bisher) vergeht();
    else setImmediate(lassPauseVergehen, adresse, bisher);
  };

  const abruf = mock.method(globalThis, "fetch", async (ziel, optionen) => {
    const adresse = String(ziel);
    gescheitert.delete(adresse);
    const antwort = await echtesFetch(ziel, optionen);
    if (!antwort.ok) {
      gescheitert.add(adresse);
      setImmediate(lassPauseVergehen, adresse, gestellteWecker());
    }
    return antwort;
  });

  try {
    return await arbeit();
  } finally {
    gescheitert.clear();
    abruf.mock.restore();
    wecker.mock.restore();
  }
}

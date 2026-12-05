import assert from "node:assert/strict";
import { test } from "node:test";

import * as pgHilfen from "../pg-helpers.js";
import { seedCall, seedState } from "../helpers.js";

const KURZE_FRIST_MS = 300;

function waitForStoreStatePg(...argumente) {
  assert.equal(typeof pgHilfen.waitForStoreStatePg, "function", "die Testhilfe waitForStoreStatePg fehlt");
  return pgHilfen.waitForStoreStatePg(...argumente);
}

function ausStand(staende) {
  let aufrufe = 0;
  return {
    get aufrufe() {
      return aufrufe;
    },
    leseSpeicher: async () => staende[Math.min(aufrufe++, staende.length - 1)],
  };
}

test("waitForStoreStatePg liefert den Stand, sobald die Bedingung nach einem spaeteren Lesen erfuellt ist", async () => {
  const hermes = ausStand([{ calls: [] }, { calls: [] }, { calls: [{ id: "a" }] }]);
  const stand = await waitForStoreStatePg(hermes, (s) => s.calls.length > 0);
  assert.deepEqual(stand, { calls: [{ id: "a" }] });
  assert.equal(hermes.aufrufe, 3);
});

test("waitForStoreStatePg wirft nach der Frist mit den Anrufen des letzten Stands", async () => {
  const hermes = ausStand([{ calls: [{ id: "nie" }] }]);
  await assert.rejects(
    waitForStoreStatePg(hermes, () => false, KURZE_FRIST_MS),
    (fehler) => fehler.message.startsWith("Store-Zustand nicht erreicht:") && fehler.message.includes('[{"id":"nie"}]'),
  );
});

test("waitForStoreStatePg liest einen echten Hermes auf pglite ueber leseSpeicher", async () => {
  const hermes = await pgHilfen.starteHermesAufPglite({ seed: seedState({ calls: [seedCall({ id: "call_pg_warten" })] }) });
  try {
    const stand = await waitForStoreStatePg(hermes, (s) => s.calls.some((c) => c.id === "call_pg_warten"));
    assert.equal(stand.calls.find((c) => c.id === "call_pg_warten").status, "active");
  } finally {
    await hermes.stop();
  }
});

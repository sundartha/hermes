import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall, DOMESTIC_TEST_NUMBER } from "../helpers.js";
import { echtWarten } from "../echt-warten.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ANSWERED_AT = "2026-01-01T00:00:00.000Z";
const ENDED_AT = "2026-01-01T00:05:00.000Z";
const BILLED_MINUTES = 5;
const DOMESTIC_TARIFF_CENTS = 20;
const DEFAULT_TARIFF_CENTS = 300;
const DOMESTIC_TO = "+4915112345678";
const CALL_ID = "bill_once";
const HTTP_OK = 200;
const ABSCHLUSS_FRIST_MS = 30000;
const ABFRAGE_ABSTAND_MS = 20;

const TARIFF_ENV = {
  VOICE_TARIFF_DOMESTIC_CENTS: String(DOMESTIC_TARIFF_CENTS),
  VOICE_TARIFF_DEFAULT_CENTS: String(DEFAULT_TARIFF_CENTS),
};

const postStatus = (srv, callId, fields) =>
  abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    body: new URLSearchParams(fields),
  });

function abschlussMeldungen(store, callId) {
  return store.notifications.filter((notification) => notification.callId === callId).length;
}

async function warteBisSpeicherzustand(srv, predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let store = await srv.leseSpeicher();
  while (!predicate(store)) {
    if (Date.now() > deadline) throw new Error(`Store-Zustand nicht erreicht:\n${JSON.stringify(store.calls)}`);
    await echtWarten(ABFRAGE_ABSTAND_MS);
    store = await srv.leseSpeicher();
  }
  return store;
}

async function completeCall(srv, callId) {
  const meldungenVorher = abschlussMeldungen(await srv.leseSpeicher(), callId);
  const res = await postStatus(srv, callId, { CallStatus: "completed" });
  assert.equal(res.status, HTTP_OK);
  await warteBisSpeicherzustand(
    srv,
    (store) => abschlussMeldungen(store, callId) > meldungenVorher,
    ABSCHLUSS_FRIST_MS,
  );
}

async function ownerCostCents(srv) {
  const { usage } = await srv.leseSpeicher();
  return usage[BOOTSTRAP_TENANT_ID].costCents;
}

test("finishCall bucht Voice-Minuten genau einmal ueber einen Prozess-Neustart hinweg", async () => {
  const seed = seedState({
    calls: [
      seedCall({
        id: CALL_ID,
        direction: "outbound",
        to: DOMESTIC_TO,
        from: DOMESTIC_TEST_NUMBER.e164,
        status: "completed",
        answeredAt: ANSWERED_AT,
        endedAt: ENDED_AT,
      }),
    ],
  });

  const srv1 = await starteHermesAufPglite({ env: TARIFF_ENV, seed });
  const expectedCostCents = BILLED_MINUTES * DOMESTIC_TARIFF_CENTS;
  let laufend = srv1;
  try {
    await completeCall(srv1, CALL_ID);
    assert.equal(await ownerCostCents(srv1), expectedCostCents, "erste Buchung: Minuten x Inlandstarif");
    const persisted = (await srv1.leseSpeicher()).calls.find((call) => call.id === CALL_ID);
    assert.equal(
      Object.prototype.hasOwnProperty.call(persisted, "_finished"),
      false,
      "_finished ist strukturell ephemer und landet nie auf Platte",
    );
    assert.ok(persisted.billedAt, "billedAt ist der persistierte, prozessuebergreifende Marker");
    const srv2 = await srv1.neustart();
    laufend = srv2;
    await completeCall(srv2, CALL_ID);
    assert.equal(
      await ownerCostCents(srv2),
      expectedCostCents,
      "zweiter /voice/status-Callback nach Restart bucht NICHT erneut (bleibt X, nicht 2X)",
    );
  } finally {
    await laufend.stop();
  }
});

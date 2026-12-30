import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState, DOMESTIC_TEST_NUMBER, seedLaufenderAnruf } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const VOR_250_SEKUNDEN_ABGEHOBEN_SQL = "UPDATE call SET answered_at = now() - interval '250 seconds' WHERE id = $1";
const BILLED_MINUTES = 5;
const DOMESTIC_TARIFF_CENTS = 20;
const DEFAULT_TARIFF_CENTS = 300;
const DOMESTIC_TO = "+4915112345678";
const CALL_ID = "bill_once";
const KONTROLLANRUF_ID = "bill_once_kontrolle";
const HTTP_OK = 200;
const KEINE_CENT = 0;
const ZEITGRENZE_MS = 120_000;
const MINUTEN_SQL = "SELECT quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";
const ABGERECHNET_SQL = "SELECT billed_at IS NOT NULL AS abgerechnet FROM call WHERE id = $1";

const TARIFF_ENV = {
  VOICE_TARIFF_DOMESTIC_CENTS: String(DOMESTIC_TARIFF_CENTS),
  VOICE_TARIFF_DEFAULT_CENTS: String(DEFAULT_TARIFF_CENTS),
};

const laufenderAnruf = (id) =>
  seedLaufenderAnruf({
    id,
    direction: "outbound",
    to: DOMESTIC_TO,
    from: DOMESTIC_TEST_NUMBER.e164,
  });

const postStatus = (srv, callId, fields) =>
  abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    body: new URLSearchParams(fields),
  });

async function completeCall(srv, callId) {
  const res = await postStatus(srv, callId, { CallStatus: "completed" });
  assert.equal(res.status, HTTP_OK);
}

async function istAbgerechnet(srv, callId) {
  const { rows } = await srv.sql(ABGERECHNET_SQL, [callId]);
  return rows[0].abgerechnet;
}

const bisAbgerechnet = (t, srv, callId) => srv.warteBis(t, () => istAbgerechnet(srv, callId));

async function ownerCostCents(srv) {
  const { usage } = await srv.leseSpeicher();
  return usage[BOOTSTRAP_TENANT_ID].costCents;
}

async function gebuchteMinuten(srv) {
  const { rows } = await srv.sql(MINUTEN_SQL, [CALL_ID]);
  return rows.map((zeile) => zeile.minuten);
}

test("finishCall bucht Voice-Minuten genau einmal ueber einen Prozess-Neustart hinweg", { timeout: ZEITGRENZE_MS }, async (t) => {
  const seed = seedState({ calls: [CALL_ID, KONTROLLANRUF_ID].map(laufenderAnruf) });

  const srv1 = await starteHermesAufTestdatenbank({ env: TARIFF_ENV, seed });
  let laufend = srv1;
  try {
    await srv1.sql(VOR_250_SEKUNDEN_ABGEHOBEN_SQL, [CALL_ID]);
    await completeCall(srv1, CALL_ID);
    await bisAbgerechnet(t, srv1, CALL_ID);
    assert.deepEqual(await gebuchteMinuten(srv1), [BILLED_MINUTES], "erste Buchung: alle Minuten in einem Ereignis voice_minute");
    assert.equal(await ownerCostCents(srv1), KEINE_CENT, "beim Auflegen wird keine Cent-Schätzung gebucht");
    const persisted = (await srv1.leseSpeicher()).calls.find((call) => call.id === CALL_ID);
    assert.equal(
      Object.prototype.hasOwnProperty.call(persisted, "_finished"),
      false,
      "_finished ist strukturell ephemer und landet nie auf Platte",
    );
    assert.ok(persisted.billedAt, "billedAt ist der persistierte, prozessuebergreifende Marker");
    const srv2 = await srv1.neustart();
    laufend = srv2;
    assert.equal(await istAbgerechnet(srv2, KONTROLLANRUF_ID), false, "der Kontrollanruf ist vor seiner Meldung noch offen, sonst belegt er nicht, dass die Meldung davor verarbeitet ist");
    await completeCall(srv2, CALL_ID);
    await completeCall(srv2, KONTROLLANRUF_ID);
    await bisAbgerechnet(t, srv2, KONTROLLANRUF_ID);
    assert.deepEqual(
      await gebuchteMinuten(srv2),
      [BILLED_MINUTES],
      "zweiter /voice/status-Callback nach Restart bucht NICHT erneut (ein Ereignis, nicht zwei)",
    );
  } finally {
    await laufend.stop();
  }
});

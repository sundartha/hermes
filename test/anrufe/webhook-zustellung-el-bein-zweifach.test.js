import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { TELNYX_GAP10_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { nowSeconds } from "../helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { WEBHOOK_ZUSTELLUNG_SECRET, mitDatenbankVorDemStart } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const FRIST_FAELLIG_SQL = "UPDATE anruf_frist SET faellig_um = now() WHERE call_id = $1 AND art = 'uebergabe'";
const ANRUF = "call_bein1";
const ANRUF_SID = "tnx_bein1";
const KONTO = "acct_bein";
const KOSTENPROFIL_SQL =
  "UPDATE call SET cost_profile = 'telnyx_outbound_el_convai', twilio_sid = $2 WHERE id = $1";
const UMLEITUNGS_PFAD = `/v2/texml/Accounts/${KONTO}/Calls/${ANRUF_SID}`;

function signierterBeinStatus(signer) {
  const rumpf = new URLSearchParams({ CallStatus: "in-progress", CallSid: ANRUF_SID }).toString();
  const zeitstempel = String(nowSeconds());
  return {
    pfad: `/voice/el-bein?callId=${ANRUF}`,
    optionen: {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf),
        "telnyx-timestamp": zeitstempel,
      },
      body: rumpf,
    },
  };
}

const senden = async (instanz, zustellung) =>
  (await abrufMitFrist(`${instanz.localUrl}${zustellung.pfad}`, zustellung.optionen)).status;

function starteTelnyxAttrappe(umleitungen) {
  return starteAttrappe((anfrage, antwort) => {
    anfrage.resume();
    anfrage.on("end", () => {
      if (anfrage.url === UMLEITUNGS_PFAD) umleitungen.push(anfrage.url);
      antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
      antwort.end("{}");
    });
  });
}

test("el-bein gleichzeitig an zwei Instanzen: die Umleitung in den Rückfall wird genau einmal ausgelöst", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umleitungen = [];
  const telnyx = await starteTelnyxAttrappe(umleitungen);
  t.after(() => telnyx.close());
  const env = {
    TELNYX_API_BASE: telnyx.url,
    TELNYX_API_KEY: TELNYX_GAP10_SCHLUESSEL,
    TELNYX_ACCOUNT_SID: KONTO,
    WEBHOOK_ZUSTELLUNG_SECRET,
  };
  await mitDatenbankVorDemStart(t, { anrufe: [ANRUF], env }, async ({ sql, signer, starte }) => {
    await sql(KOSTENPROFIL_SQL, [ANRUF, ANRUF_SID]);
    await sql("UPDATE call SET answered_at = now()::text WHERE id = $1", [ANRUF]);
    const [a, b] = [await starte(), await starte()];
    const aufBeiden = (schritt) => Promise.all([schritt(a), schritt(b)]);
    const zustellung = signierterBeinStatus(signer);
    const [vonA, vonB] = await Promise.all([senden(a, zustellung), senden(b, zustellung)]);
    assert.equal(vonA, HTTP_OK);
    assert.equal(vonB, HTTP_OK);
    await aufBeiden((instanz) => instanz.hintergrund.abwarten());
    assert.equal((await sql(FRIST_FAELLIG_SQL, [ANRUF])).rowCount, 1);
    await aufBeiden((instanz) => instanz.hintergrund.starte("fristen"));
    await aufBeiden((instanz) => instanz.hintergrund.starte("fristen"));
    assert.equal(umleitungen.length, 1);
  });
});

import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { TELNYX_AUFLEGEN_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { nowSeconds } from "../helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { mitInstanzenAufEchtemPostgres } from "./instanzen-auf-echtem-postgres.js";
import { WARTEZEIT_VERGEHT_SQL } from "./leitung-nachfrage-attrappe.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const HTTP_SERVER_FEHLER = 500;
const WARTEZEIT_MS = 60_000;
const ANRUF = "call_9010_zwei_instanzen";
const LEITUNG = "cc_9010_zwei_instanzen";
const BEENDET_SQL = "UPDATE call SET status = 'failed', failure_reason = 'network', ended_at = now()::text, billed_at = now()::text WHERE id = $1";

function telnyxAttrappe() {
  const stand = { befehle: 0, haelt: undefined };
  const behandeln = async (anfrage, antwort) => {
    anfrage.resume();
    await once(anfrage, "end");
    if (!anfrage.url.endsWith(`/calls/${LEITUNG}/actions/hangup`)) {
      antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
      return antwort.end(JSON.stringify({ data: { result: "ok" } }));
    }
    stand.befehle += 1;
    const gehalten = stand.haelt;
    stand.haelt = undefined;
    gehalten?.eingetroffen();
    await gehalten?.freigabe;
    antwort.writeHead(HTTP_SERVER_FEHLER, { "content-type": "application/json" });
    return antwort.end(JSON.stringify({ errors: [{ code: "10007", title: "Fehler" }] }));
  };
  const halteNaechstenBefehl = () => {
    const eingang = Promise.withResolvers();
    const antwort = Promise.withResolvers();
    stand.haelt = { eingetroffen: eingang.resolve, freigabe: antwort.promise };
    return { eingetroffen: eingang.promise, gibFrei: antwort.resolve };
  };
  return { befehle: () => stand.befehle, behandeln, halteNaechstenBefehl };
}

async function waehrendTelnyxDenBefehlHaelt(telnyx, loeseAus, pruefe) {
  const befehl = telnyx.halteNaechstenBefehl();
  const ausgeloest = loeseAus();
  try {
    await Promise.race([befehl.eingetroffen, ausgeloest]);
    await pruefe();
  } finally {
    befehl.gibFrei();
  }
  await ausgeloest;
}

function meldeSpaeteLeitung(instanz, signer) {
  const roh = JSON.stringify({ data: { id: "evt-9010-zwei", event_type: "call.answered", payload: { call_control_id: LEITUNG } } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${instanz.localUrl}/voice/vorspann?callId=${ANRUF}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": signer.sign(zeit, roh) },
    body: roh,
  });
}

test("9010 K5: laufen zwei Instanzen auf derselben Datenbank und ist ein Auflegebefehl bei Telnyx noch offen, schickt die andere Instanz fuer dieselbe Leitung keinen zweiten; erst nach Antwort und Wartezeit folgt genau ein weiterer", { timeout: ZEITGRENZE_MS }, async (t) => {
  const telnyx = telnyxAttrappe();
  const attrappe = await starteAttrappe(telnyx.behandeln);
  t.after(() => attrappe.close());
  const env = {
    TELNYX_API_BASE: attrappe.url,
    TELNYX_API_KEY: TELNYX_AUFLEGEN_SCHLUESSEL,
    TELNYX_CONNECTION_ID: "conn_9010_zwei",
    TELNYX_ACCOUNT_SID: "acct_9010_zwei",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_9010_zwei",
    AUFLEGEN_ERNEUT_MS: String(WARTEZEIT_MS),
  };
  await mitInstanzenAufEchtemPostgres(t, { anrufe: [ANRUF], env }, async ({ instanzen: [a, b], sql, signer }) => {
    await Promise.all([a.hintergrund.anhalten(), b.hintergrund.anhalten()]);
    assert.equal((await sql(BEENDET_SQL, [ANRUF])).rowCount, 1);

    const meldungAnA = async () => {
      assert.equal((await meldeSpaeteLeitung(a, signer)).status, HTTP_OK);
      await a.hintergrund.abwarten();
    };
    await waehrendTelnyxDenBefehlHaelt(telnyx, meldungAnA, async () => {
      await b.hintergrund.starte("fristen");
      assert.equal(telnyx.befehle(), 1, "solange der erste Befehl von A offen ist, schickt B keinen zweiten");
    });

    await b.hintergrund.starte("fristen");
    assert.equal(telnyx.befehle(), 1, "nach der Antwort folgt in der Wartezeit kein weiterer Befehl");

    await sql(WARTEZEIT_VERGEHT_SQL, [ANRUF, WARTEZEIT_MS]);
    await waehrendTelnyxDenBefehlHaelt(telnyx, () => a.hintergrund.starte("fristen"), async () => {
      await b.hintergrund.starte("fristen");
      assert.equal(telnyx.befehle(), 2, "nach der Wartezeit wiederholt A den Befehl genau einmal, und solange er offen ist, schickt B keinen weiteren");
    });
  });
});

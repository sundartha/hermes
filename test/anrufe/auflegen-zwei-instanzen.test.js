import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { TELNYX_AUFLEGEN_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { nowSeconds } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { mitInstanzenAufEchtemPostgres } from "./instanzen-auf-echtem-postgres.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const HTTP_SERVER_FEHLER = 500;
const TAKT_MS = 40;
const ERNEUT_MS = 50;
const HALTEN_MS = 3 * TAKT_MS;
const BEFEHLE_GENUG = 6;
const BEFEHLE_SPAETESTENS_MS = 30_000;
const ANRUF = "call_9010_zwei_instanzen";
const LEITUNG = "cc_9010_zwei_instanzen";
const BEENDET_SQL = "UPDATE call SET status = 'failed', failure_reason = 'network', ended_at = now()::text, billed_at = now()::text WHERE id = $1";

function verstrichen(ms) {
  const signal = AbortSignal.timeout(ms);
  return new Promise((weiter) => signal.addEventListener("abort", weiter, { once: true }));
}

function telnyxAttrappe() {
  const stand = { befehle: 0, offen: 0, hoechstensOffen: 0 };
  const behandeln = async (anfrage, antwort) => {
    anfrage.resume();
    await new Promise((fertig) => anfrage.on("end", fertig));
    if (!anfrage.url.endsWith(`/calls/${LEITUNG}/actions/hangup`)) {
      antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
      return antwort.end(JSON.stringify({ data: { result: "ok" } }));
    }
    stand.befehle += 1;
    stand.offen += 1;
    stand.hoechstensOffen = Math.max(stand.hoechstensOffen, stand.offen);
    await verstrichen(HALTEN_MS);
    stand.offen -= 1;
    antwort.writeHead(HTTP_SERVER_FEHLER, { "content-type": "application/json" });
    return antwort.end(JSON.stringify({ errors: [{ code: "10007", title: "Fehler" }] }));
  };
  return { stand, behandeln };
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

test("9010 K5: laufen zwei Instanzen auf derselben Datenbank und ist ein Auflegen offen, ueberlappen sich bei Telnyx nie zwei Befehle fuer dieselbe Leitung, auch wenn eine Antwort laenger als ein Takt dauert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const telnyx = telnyxAttrappe();
  const attrappe = await starteAttrappe(telnyx.behandeln);
  t.after(() => attrappe.close());
  const env = {
    TELNYX_API_BASE: attrappe.url,
    TELNYX_API_KEY: TELNYX_AUFLEGEN_SCHLUESSEL,
    TELNYX_CONNECTION_ID: "conn_9010_zwei",
    TELNYX_ACCOUNT_SID: "acct_9010_zwei",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_9010_zwei",
    FRISTEN_TAKT_MS: String(TAKT_MS),
    AUFLEGEN_ERNEUT_MS: String(ERNEUT_MS),
  };
  await mitInstanzenAufEchtemPostgres(t, { anrufe: [ANRUF], env }, async ({ instanzen, sql, signer }) => {
    assert.equal((await sql(BEENDET_SQL, [ANRUF])).rowCount, 1);
    assert.equal((await meldeSpaeteLeitung(instanzen[0], signer)).status, HTTP_OK);

    const signal = AbortSignal.timeout(BEFEHLE_SPAETESTENS_MS);
    await warteBis({ signal }, { quellen: [attrappe.ereignisse] }, () => telnyx.stand.befehle >= BEFEHLE_GENUG).catch((fehler) => {
      if (!signal.aborted) throw fehler;
    });

    assert.ok(telnyx.stand.befehle >= BEFEHLE_GENUG, `das offene Auflegen wird wiederholt (${telnyx.stand.befehle} Befehle)`);
    assert.equal(telnyx.stand.hoechstensOffen, 1, "zu keinem Zeitpunkt sind zwei Auflegebefehle fuer dieselbe Leitung gleichzeitig offen");
  });
});

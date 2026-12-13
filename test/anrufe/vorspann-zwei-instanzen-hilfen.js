import assert from "node:assert/strict";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { echteDatenbank } from "../gemeinsam/echtes-postgres.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { mitZweiHermesAufPostgres } from "./hermes-mit-postgres.js";

export const HTTP_OK = 200;
export const AUDIO = Buffer.alloc(200_000, 0xab);
export const CALLEE_BEIN = "cc_callee_spaet";
export const EL_BEIN = "cc_el_spaet";
export const ZIEL = "+4915112399006";
export const ZUSTAND_FEHLT = "rueckfall grund=zustand_fehlt";
export const EL_BEIN_SQL = "SELECT el_call_control_id FROM call WHERE id = $1";
export const GEWAEHLT_SQL = "SELECT call_control_id FROM call WHERE id = $1";
export const ABRECHNUNG_SQL = "SELECT billed_at FROM call WHERE id = $1";
export const SCHLUESSEL_SPERRE_SQL = "LOCK TABLE anruf_schluessel IN ACCESS EXCLUSIVE MODE";
export const NUTZUNG_SQL = "SELECT * FROM usage";
const WARTENDE_SQL = "SELECT count(*)::int AS anzahl FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()";
const FREMDE_SPERRE = 6374;
const SPERRE_NEHMEN_SQL = "SELECT pg_advisory_lock($1)";
const SPERRE_GEBEN_SQL = "SELECT pg_advisory_unlock($1)";
const WARTET_AUF_SPERRE_SQL = "SELECT count(*)::int AS anzahl FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'";

export const beinFuer = (roh) => (roh.includes('-el"') ? EL_BEIN : CALLEE_BEIN);

export function starteAnbieter() {
  const aufrufe = { wiedergaben: [], auflegen: [] };
  const anfrageVon = (anfrage) =>
    new Promise((fertig) => {
      const teile = [];
      anfrage.on("data", (stueck) => teile.push(stueck));
      anfrage.on("end", () => fertig(Buffer.concat(teile).toString()));
    });
  const server = starteAttrappe(async (anfrage, antwort) => {
    const roh = await anfrageVon(anfrage);
    if (anfrage.url.startsWith("/v1/text-to-speech/")) {
      antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
      return antwort.end(AUDIO);
    }
    if (anfrage.url.endsWith("/actions/playback_start")) aufrufe.wiedergaben.push(JSON.parse(roh));
    if (anfrage.url.endsWith("/actions/hangup")) aufrufe.auflegen.push(anfrage.url);
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify({ data: { sid: "v3:spaet", result: "ok", call_control_id: beinFuer(roh) } }));
  });
  return server.then((attrappe) => ({ attrappe, aufrufe }));
}

export const wartenAuf = (quellen) => (t, bedingung) => warteBis(t, { quellen }, bedingung);

export function ereignis(signer, srv, { callId, art: eventType, kennung }) {
  const rumpf = JSON.stringify({
    data: { id: `evt-${eventType}-${callId}-${kennung}`, event_type: eventType, payload: { call_control_id: CALLEE_BEIN, status: "ok" } },
  });
  const zeitstempel = String(nowSeconds());
  return abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf), "telnyx-timestamp": zeitstempel },
    body: rumpf,
  });
}

export const zaehleMarke = (instanzen, marke) => instanzen.reduce((summe, srv) => summe + srv.stdout.split(marke).length - 1, 0);

export async function mitAnbieter(t, lauf, zusatzEnv = {}) {
  const signer = makeTelnyxSigner();
  const { attrappe, aufrufe } = await starteAnbieter();
  t.after(() => attrappe.close());
  const env = {
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    ELEVENLABS_API_BASE: attrappe.url,
    TELNYX_API_BASE: attrappe.url,
    ...zusatzEnv,
  };
  await mitZweiHermesAufPostgres(t, { env, aenderungen: true }, async (instanzen) => {
    const quellen = [instanzen.aenderungen, instanzen.a.ereignisse, instanzen.b.ereignisse, attrappe.ereignisse];
    const sperren = await sperrAenderungen(t, instanzen.db.adresse);
    return lauf({ ...instanzen, sperren, signer, aufrufe, warteBis: wartenAuf(quellen) });
  });
}

export async function platziereUndHebeAb(t, { a, b, sql, signer, aufrufe, warteBis: warten }) {
  const start = await abrufMitFrist(`${a.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      to: ZIEL,
      objective: "Termin am Donnerstag vereinbaren",
      opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren.",
    }),
  });
  assert.equal(start.status, HTTP_OK);
  const { rows } = await sql("SELECT id FROM call WHERE to_e164 = $1", [ZIEL]);
  assert.equal(rows.length, 1);
  const callId = rows[0].id;
  await warten(t, async () => Boolean((await sql(GEWAEHLT_SQL, [callId])).rows[0]?.call_control_id));
  assert.equal((await ereignis(signer, b, { callId, art: "call.answered", kennung: "ab" })).status, HTTP_OK);
  await warten(t, () => aufrufe.wiedergaben.length === 1);
  await warten(t, async () => (await sql(EL_BEIN_SQL, [callId])).rows[0]?.el_call_control_id === EL_BEIN);
  return { callId };
}

export const elAuflegen = (aufrufe) => aufrufe.auflegen.filter((url) => url.includes(EL_BEIN));

export const istVerarbeitet = (instanz, callId, name) =>
  instanz.stdout.includes(`[vorspann] verarbeitet {"callId":"${callId}","ereignis":"${name}"}`);

export async function bisWartende(t, { sql, sperren }, mindestens) {
  await warteBis(t, { quellen: [sperren] }, async () => (await sql(WARTENDE_SQL)).rows[0].anzahl >= mindestens);
}

export async function mitFremdemWartenden(t, lauf) {
  const fremd = await echteDatenbank(t);
  const halter = await fremd.verbinden();
  const wartender = await fremd.verbinden();
  await halter.query(SPERRE_NEHMEN_SQL, [FREMDE_SPERRE]);
  const wartet = wartender.query(SPERRE_NEHMEN_SQL, [FREMDE_SPERRE]);
  const sperren = await sperrAenderungen(t, fremd.adresse);
  const fremdeWartende = async () => {
    const { rows } = await halter.query(WARTET_AUF_SPERRE_SQL, [wartender.processID]);
    return rows[0].anzahl;
  };
  try {
    await warteBis(t, { quellen: [sperren] }, async () => (await fremdeWartende()) === 1);
    await lauf();
  } finally {
    await halter.query(SPERRE_GEBEN_SQL, [FREMDE_SPERRE]);
    await wartet;
  }
}

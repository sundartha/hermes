import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { mitZweiHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { bisWartende, wartenAuf } from "./vorspann-zwei-instanzen-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_SERVERFEHLER = 500;
const AUDIO = Buffer.alloc(200_000, 0xab);
const CALLEE = "cc_callee_einzel";
const EL = "cc_el_einzel";
const ZIEL = "+4915112399005";
const ZEILE_SQL = "SELECT aufgelegt FROM vorspann_zustand WHERE call_id = $1";
const EL_BEIN_SQL = "SELECT el_call_control_id FROM call WHERE id = $1";
const SPERRTRIGGER_SQL = `CREATE FUNCTION aufgelegt_gesperrt() RETURNS trigger AS $$ BEGIN
  IF NEW.aufgelegt IS DISTINCT FROM OLD.aufgelegt THEN RAISE EXCEPTION 'aufgelegt gesperrt'; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER aufgelegt_gesperrt BEFORE UPDATE ON vorspann_zustand FOR EACH ROW EXECUTE FUNCTION aufgelegt_gesperrt()`;

const beinFuer = (roh) => (roh.includes('-el"') ? EL : CALLEE);

function starteAnbieter({ elAuflegen }) {
  const aufrufe = { wiedergaben: [], auflegen: [] };
  const aufrufQuelle = new EventEmitter();
  const server = starteAttrappe(async (anfrage, antwort) => {
    const teile = [];
    for await (const stueck of anfrage) teile.push(stueck);
    const roh = Buffer.concat(teile).toString();
    if (anfrage.url.startsWith("/v1/text-to-speech/")) {
      antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
      return antwort.end(AUDIO);
    }
    if (anfrage.url.endsWith("/actions/playback_start")) aufrufe.wiedergaben.push(JSON.parse(roh));
    if (anfrage.url.endsWith("/actions/hangup")) {
      aufrufe.auflegen.push(anfrage.url.includes(EL) ? EL : CALLEE);
      aufrufQuelle.emit("aenderung", "auflegen");
      if (anfrage.url.includes(EL) && (await elAuflegen())) {
        antwort.writeHead(HTTP_SERVERFEHLER, { "content-type": "application/json" });
        return antwort.end("{}");
      }
    }
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify({ data: { sid: "v3:einzel", result: "ok", call_control_id: beinFuer(roh) } }));
  });
  return server.then((attrappe) => ({ attrappe, aufrufe, aufrufQuelle }));
}

function ereignis(signer, srv, { callId, art: eventType, bein = CALLEE, kennung }) {
  const rumpf = JSON.stringify({
    data: { id: `evt-${eventType}-${callId}-${kennung}`, event_type: eventType, payload: { call_control_id: bein, status: "ok" } },
  });
  const zeitstempel = String(nowSeconds());
  return abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf), "telnyx-timestamp": zeitstempel },
    body: rumpf,
  });
}

const platziere = (srv) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: ZIEL, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
  });

async function mitAnbieter(t, verhalten, lauf) {
  const signer = makeTelnyxSigner();
  const { attrappe, aufrufe, aufrufQuelle } = await starteAnbieter(verhalten);
  t.after(() => attrappe.close());
  const env = {
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    ELEVENLABS_API_BASE: attrappe.url,
    TELNYX_API_BASE: attrappe.url,
  };
  await mitZweiHermesAufPostgres(t, { env, aenderungen: true }, async (instanzen) => {
    const quellen = [instanzen.aenderungen, instanzen.a.ereignisse, instanzen.b.ereignisse, attrappe.ereignisse, aufrufQuelle];
    const sperren = await sperrAenderungen(t, instanzen.db.adresse);
    return lauf({ ...instanzen, sperren, signer, aufrufe, warteBis: wartenAuf(quellen) });
  });
}

async function bisAbgebrochen(t, { a, sql, signer, aufrufe, warteBis }, art) {
  assert.equal((await platziere(a)).status, HTTP_OK);
  const { rows } = await sql("SELECT id FROM call WHERE to_e164 = $1", [ZIEL]);
  const callId = rows[0].id;
  assert.equal((await ereignis(signer, a, { callId, art: "call.answered", kennung: "ab" })).status, HTTP_OK);
  await warteBis(t, () => aufrufe.wiedergaben.length === 1);
  await warteBis(t, async () => ((await sql(EL_BEIN_SQL, [callId])).rows[0]?.el_call_control_id ?? null) === EL);
  return { callId, abbruch: (srv) => ereignis(signer, srv, { callId, art, kennung: "ende" }) };
}

const verarbeitet = (instanzen) =>
  instanzen.reduce((summe, srv) => summe + srv.stdout.split('"ereignis":"wiedergabe_ende"').length - 1, 0);

test("Scheitert das Schreiben von aufgelegt in der Zeile, werden beide Beine trotzdem aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, { elAuflegen: async () => false }, async ({ a, sql, signer, aufrufe, warteBis }) => {
    const { callId, abbruch } = await bisAbgebrochen(t, { a, sql, signer, aufrufe, warteBis }, "call.playback.ended");
    await sql(SPERRTRIGGER_SQL);
    assert.equal((await abbruch(a)).status, HTTP_OK);
    await warteBis(t, () => aufrufe.auflegen.includes(EL) && aufrufe.auflegen.includes(CALLEE));
    assert.deepEqual((await sql(ZEILE_SQL, [callId])).rows[0].aufgelegt, []);
  });
});

test("6759 K11: wirft das Schreiben von aufgelegt, wird je Bein trotzdem aufgelegt und je Bein genau eine Fehlerzeile mit zustand und dem Fehlertext geloggt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, { elAuflegen: async () => false }, async ({ a, sql, signer, aufrufe, warteBis }) => {
    const { callId, abbruch } = await bisAbgebrochen(t, { a, sql, signer, aufrufe, warteBis }, "call.playback.ended");
    await sql(SPERRTRIGGER_SQL);
    assert.equal((await abbruch(a)).status, HTTP_OK);
    await warteBis(t, () => aufrufe.auflegen.includes(EL) && aufrufe.auflegen.includes(CALLEE));
    const marke = `[el-vorspann] zustand fehlgeschlagen call=${callId}: `;
    await warteBis(t, () => a.stdout.split(marke).length - 1 === 2);
    assert.equal(a.stdout.split(`${marke}aufgelegt gesperrt`).length - 1, 2);
    assert.equal(a.stdout.split("auflegen fehlgeschlagen").length - 1, 0);
  });
});

test("6759: steht ein Bein beim Auflegen schon als aufgelegt in der Zeile, legt diese Instanz es nicht noch einmal auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, { elAuflegen: async () => false }, async ({ a, sql, sperren, signer, aufrufe, warteBis }) => {
    const { callId, abbruch } = await bisAbgebrochen(t, { a, sql, signer, aufrufe, warteBis }, "call.playback.ended");
    await sql("BEGIN");
    await sql("UPDATE vorspann_zustand SET aufgelegt = $2::jsonb WHERE call_id = $1", [callId, JSON.stringify([CALLEE, EL])]);
    const antwort = abbruch(a);
    await bisWartende(t, { sperren }, 1);
    await sql("COMMIT");
    assert.equal((await antwort).status, HTTP_OK);
    await warteBis(t, () => verarbeitet([a]) === 1);
    assert.deepEqual(aufrufe.auflegen, []);
    const { aufgelegt } = (await sql(ZEILE_SQL, [callId])).rows[0];
    assert.deepEqual([...aufgelegt].sort(), [CALLEE, EL]);
  });
});

const RUECKNAHME_SPERRE_SQL = `CREATE FUNCTION ruecknahme_gesperrt() RETURNS trigger AS $$ BEGIN
  IF jsonb_array_length(NEW.aufgelegt) < jsonb_array_length(OLD.aufgelegt) THEN RAISE EXCEPTION 'ruecknahme gesperrt'; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER ruecknahme_gesperrt BEFORE UPDATE ON vorspann_zustand FOR EACH ROW EXECUTE FUNCTION ruecknahme_gesperrt()`;

async function legeAufMitGesperrterRuecknahme(t, { elAuflegenScheitert }) {
  let ergebnis;
  await mitAnbieter(t, { elAuflegen: async () => elAuflegenScheitert }, async ({ a, sql, signer, aufrufe, warteBis }) => {
    const { callId, abbruch } = await bisAbgebrochen(t, { a, sql, signer, aufrufe, warteBis }, "call.playback.ended");
    await sql(RUECKNAHME_SPERRE_SQL);
    assert.equal((await abbruch(a)).status, HTTP_OK);
    await warteBis(t, () => aufrufe.auflegen.includes(EL) && aufrufe.auflegen.includes(CALLEE));
    await warteBis(t, () => verarbeitet([a]) === 1);
    const { aufgelegt } = (await sql(ZEILE_SQL, [callId])).rows[0];
    ergebnis = { stdout: a.stdout, aufgelegt };
  });
  return ergebnis;
}

test("9010: scheitert das Auflegen eines Beins, bleibt es in der Zeile als aufgelegt beansprucht, weil der Auflegevermerk die Wiederholung uebernimmt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  const { stdout, aufgelegt } = await legeAufMitGesperrterRuecknahme(t, { elAuflegenScheitert: true });
  assert.equal(stdout.split("zustand fehlgeschlagen").length - 1, 0);
  assert.deepEqual([...aufgelegt].sort(), [CALLEE, EL]);
});

test("6759: gelingt das Auflegen beider Beine, wird nichts zurueckgenommen und kein zustand-Fehler gemeldet", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  const { stdout } = await legeAufMitGesperrterRuecknahme(t, { elAuflegenScheitert: false });
  assert.equal(stdout.split("zustand fehlgeschlagen").length - 1, 0);
});

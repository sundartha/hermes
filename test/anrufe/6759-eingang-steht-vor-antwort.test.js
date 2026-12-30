import assert from "node:assert/strict";
import { test } from "node:test";

import { LOCALES } from "../../src/i18n/locales.ts";
import { starteHermesImTestprozess } from "../abrechnung/server-mit-testdatenbank.js";
import { halteDatenbankAn, hermesImSelbenProzess, stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { fehlerzeilen } from "../gemeinsam/fehlerzeilen.js";
import { OWNER_TEST_NUMBER } from "../helpers.js";

const ZEITGRENZE_MS = 120_000;
const ANRUFER = "+4915112346761";
const KUNDE = "t_6759_h2_kunde";
const HTTP_OK = 200;
const GEGENPROBEN = 5;
const KOSTENPROFIL_EINGANG = "telnyx_inbound_el_convai";
const JETZT = "2026-11-30T09:00:00.000Z";
const TECHNISCHE_ANSAGE = LOCALES.en.turnErrorSpeech.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const TECHNISCHES_ENDE = new RegExp(`<Say [^>]*>${TECHNISCHE_ANSAGE}</Say><Hangup/></Response>$`);
const LANGSAMES_NACHSCHLAGEN_MS = 800;
const REICHLICHE_LESEFRIST_MS = 60_000;
const SOFORT_ABGELAUFENE_LESEFRIST_MS = 1;
const PFAD_OHNE_DATENBANK = "/.well-known/security.txt";

const ANLEGEN = Object.freeze({ tabelle: "call", bei: "INSERT" });

const PROBE_SQL = `CREATE TABLE anlegen_probe (anweisung text, sperre text, mandant text);
  CREATE FUNCTION anlegen_beobachten() RETURNS trigger AS $$ BEGIN
  INSERT INTO anlegen_probe VALUES (current_setting('statement_timeout'), current_setting('lock_timeout'), current_setting('app.current_tenant'));
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER anlegen_beobachten BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION anlegen_beobachten()`;

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "" });
const { makePgStore, testdatenbankAlsRolleOhneSuperuser, warteBis } = await import("../pg-helpers.js");

const instanzAuf = async (db, optionen) => {
  const store = makePgStore({ withClient: (fn) => fn({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) }, optionen);
  await store.init();
  return store;
};

const alsKunde = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function zeilenMitSid(sid) {
  const { db } = laufendesHermes();
  const treffer = [];
  for (const { id } of (await db.query("SELECT id FROM tenant")).rows) {
    await alsKunde(db, id);
    treffer.push(...(await db.query("SELECT id, status, cost_profile FROM call WHERE twilio_sid = $1", [sid])).rows);
  }
  return treffer;
}

async function telnyxMeldet(pfad, felder) {
  const antwort = await laufendesHermes().anfrage(pfad, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(felder).toString(),
  });
  return { status: antwort.status, xml: await antwort.text() };
}

const eingang = (sid) => telnyxMeldet("/voice/incoming", { CallSid: sid, From: ANRUFER, To: OWNER_TEST_NUMBER.e164 });

async function anrufEndet(sid) {
  assert.equal((await telnyxMeldet("/voice/status", { CallSid: sid, CallStatus: "completed" })).status, HTTP_OK);
}

async function lesefristSetzen(t, ms) {
  const { config } = await import("../../src/config.ts");
  const vorher = config.store.webhookZustellungZugriffFristMs;
  const setzen = (neu) => Object.assign(config.store, { webhookZustellungZugriffFristMs: neu });
  setzen(ms);
  t.after(() => setzen(vorher));
  return setzen;
}

async function testuhrFuerDenRestDerDateiAnhalten() {
  const { steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
  steuereTestUhr({ art: "anhalten" });
  return (ms) => steuereTestUhr({ art: "vorstellen", ms });
}

const serverSql = (text, werte) => laufendesHermes().db.query(text, werte);
const halteServerAn = (t, bestellung) => halteDatenbankAn(t, hermesImSelbenProzess(serverSql), bestellung);

async function spaetereAnfragenOhneDatenbank(anzahl) {
  for (let nummer = 0; nummer < anzahl; nummer += 1) await (await laufendesHermes().anfrage(PFAD_OHNE_DATENBANK)).arrayBuffer();
}

test("6759 K4: lehnt die Datenbank das Anlegen ab, endet der Eingang mit der technischen Ansage, ohne Anrufzeile und ohne Leitungsplatz", async (t) => {
  const { db } = laufendesHermes();
  const gesperrt = await stoereDatenbank(t, serverSql, ANLEGEN);
  const { zeilen } = fehlerzeilen(t);
  const antwort = await eingang("v3:6759-h2-abgelehnt");
  assert.equal(antwort.status, HTTP_OK);
  assert.match(antwort.xml, TECHNISCHES_ENDE);
  assert.ok(zeilen.includes(`[incoming] ${gesperrt.meldung}`), zeilen.join("\n"));
  assert.ok(zeilen.some((zeile) => zeile.startsWith("[pg] Schreiben zu einem Anruf fehlgeschlagen")), `Nach dieser Zeile sucht die Bereitschaft beim Alarm datenbank-speichern-fehlt:\n${zeilen.join("\n")}`);
  assert.deepEqual(await zeilenMitSid("v3:6759-h2-abgelehnt"), []);
  assert.deepEqual((await db.query("SELECT call_id FROM leitungsplatz")).rows, []);
});

test("6759 K4: der Eingang antwortet erst, wenn die Anrufzeile steht, und eine neu gestartete Instanz findet den laufenden Anruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const sid = "v3:6759-h2-wartet";
  const halt = await halteServerAn(t, ANLEGEN);
  let beantwortet = false;
  const antwort = eingang(sid).finally(() => {
    beantwortet = true;
  });
  await halt.erreicht(t);
  await spaetereAnfragenOhneDatenbank(GEGENPROBEN);
  assert.equal(beantwortet, false);
  await halt.freigeben();
  const { status, xml } = await antwort;
  assert.equal(status, HTTP_OK);
  assert.doesNotMatch(xml, TECHNISCHES_ENDE);
  const [zeile] = await zeilenMitSid(sid);
  assert.equal(zeile?.status, "active");
  const neuGestartet = await instanzAuf(laufendesHermes().db, { prepareSchema: async () => {} });
  assert.equal((await neuGestartet.leseCall(zeile.id)).status, "active");
  await anrufEndet(sid);
});

test("6759 K4: beim Antworten traegt die Anrufzeile schon das Kostenprofil, auch wenn das spaetere Schreiben der Annahmezeit scheitert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const sid = "v3:6759-h2-profil";
  const { quelle } = fehlerzeilen(t);
  const gestoert = await stoereDatenbank(t, serverSql, { tabelle: "call", bei: "UPDATE", wenn: `NEW.twilio_sid = '${sid}' AND NEW.answered_at IS DISTINCT FROM OLD.answered_at` });
  assert.equal((await eingang(sid)).status, HTTP_OK);
  const [zeile] = await zeilenMitSid(sid);
  assert.equal(zeile?.cost_profile, KOSTENPROFIL_EINGANG);
  await warteBis(t, { quellen: [quelle] }, async () => (await gestoert.treffer()) > 0);
  await gestoert.beheben();
  await anrufEndet(sid);
});

async function mitKunde() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await instanzAuf(db);
  await alsKunde(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  return { db, a: await instanzAuf(db) };
}

const neuerAnruf = (store, tenantId = KUNDE) =>
  store.createCall({ direction: "inbound", from: ANRUFER, to: "+4930555006761", tenantId, provider: "telnyx" });

async function transkriptVon(db, callId) {
  await alsKunde(db, KUNDE);
  const { rows } = await db.query("SELECT text FROM transcript_segment WHERE call_id = $1 ORDER BY id", [callId]);
  return rows.map((zeile) => zeile.text);
}

async function uebernommenerAnruf() {
  const { db, a } = await mitKunde();
  const call = neuerAnruf(a);
  await a.persistCall(call.id);
  await a.addTranscript(call.id, "agent", "Guten Tag");
  const b = await instanzAuf(db);
  const kopie = await b.attachActiveCall(call.id);
  return { db, a, b, kopie, callId: call.id };
}

test("6759 K1: Zeile und Transkript von Instanz A ueberstehen den naechsten Schreibvorgang von Instanz B mit aelterer Kopie", async () => {
  const { db, a, b, callId } = await uebernommenerAnruf();
  await a.addTranscript(callId, "caller", "Ich moechte einen Termin");
  await b.recordCallControlId(callId, "cc_spaeter");
  assert.deepEqual(await transkriptVon(db, callId), ["Guten Tag", "Ich moechte einen Termin"]);
  await alsKunde(db, KUNDE);
  assert.deepEqual((await db.query("SELECT status FROM call WHERE id = $1", [callId])).rows, [{ status: "active" }]);
});

test("6759 K1: eine Zeile, die nur in der Kopie steht, schreibt der naechste Schreibvorgang nicht in die Datenbank", async () => {
  const { db, b, kopie, callId } = await uebernommenerAnruf();
  kopie.transcript.push({ role: "agent", text: "nur in der Kopie", at: JETZT });
  await b.recordCallControlId(callId, "cc_spaeter");
  assert.deepEqual(await transkriptVon(db, callId), ["Guten Tag"]);
});

test("6759: das Anlegen wird unter dem Mandanten des Anrufs und mit Fristen fuer Anweisung und Sperre geschrieben", async () => {
  const { db, a } = await mitKunde();
  await db.exec(PROBE_SQL);
  await a.persistCall(neuerAnruf(a).id);
  const { rows } = await db.query("SELECT DISTINCT anweisung, sperre, mandant FROM anlegen_probe");
  assert.deepEqual(rows, [{ anweisung: "5s", sperre: "5s", mandant: KUNDE }]);
});

test("6759 K4: ein abgelehntes Anlegen bleibt abgelehnt, auch wenn erst spaeter bestaetigt wird, und der Anruf ist nicht mehr bewacht", async (t) => {
  const { db, a } = await mitKunde();
  const gesperrt = await stoereDatenbank(t, db.query, ANLEGEN);
  const call = neuerAnruf(a);
  await Promise.allSettled([a.schreibvorgaengeAbwarten()]);
  await gesperrt.beheben();
  await assert.rejects(a.persistCall(call.id), { message: gesperrt.meldung }, "das abgelehnte Anlegen meldet persistCall, auch wenn erst nach dem Wegfall der Sperre bestaetigt wird");
  assert.equal(await a.leseCall(call.id), null);
  assert.equal(a.anrufHierBewacht(call.id), false);
  assert.deepEqual(await transkriptVon(db, call.id), []);
});

test("9962: braucht die Datenbank 800 ms, um nach einer frueheren Meldung des Anrufs zu suchen, nimmt Hermes den eingehenden Anruf trotzdem an", { timeout: ZEITGRENZE_MS }, async (t) => {
  const sid = "v3:9962-langsames-nachschlagen";
  await lesefristSetzen(t, REICHLICHE_LESEFRIST_MS);
  const halt = await halteServerAn(t, sucheUeberAlleKunden("call"));
  const testuhrVorstellen = await testuhrFuerDenRestDerDateiAnhalten();
  const antwort = eingang(sid);
  await halt.erreicht(t);
  testuhrVorstellen(LANGSAMES_NACHSCHLAGEN_MS);
  await halt.freigeben();
  const { status, xml } = await antwort;
  assert.equal(status, HTTP_OK);
  assert.doesNotMatch(xml, TECHNISCHES_ENDE);
  assert.equal((await zeilenMitSid(sid)).length, 1);
});

test("10225: dauert die Suche nach einer frueheren Meldung des Anrufs 3 Sekunden, nimmt Hermes den Anruf an, auch wenn die Lesefrist der anderen Webhooks laengst um ist", { timeout: ZEITGRENZE_MS }, async (t) => {
  const sid = "v3:10225-nachschlagen-dauert-3s";
  const lesefristAendern = await lesefristSetzen(t, SOFORT_ABGELAUFENE_LESEFRIST_MS);
  const halt = await halteServerAn(t, sucheUeberAlleKunden("call"));
  const testuhrVorstellen = await testuhrFuerDenRestDerDateiAnhalten();
  const antwort = eingang(sid);
  await halt.erreicht(t);
  await spaetereAnfragenOhneDatenbank(GEGENPROBEN);
  lesefristAendern(REICHLICHE_LESEFRIST_MS);
  testuhrVorstellen(3_000);
  await halt.freigeben();
  const { status, xml } = await antwort;
  assert.equal(status, HTTP_OK);
  assert.match(xml, /<Dial\b/);
  assert.equal((await zeilenMitSid(sid)).length, 1);
  await anrufEndet(sid);
});

test("6759 F4: laesst sich der Anruf bei der Wiederholungs-Pruefung 13,5 Sekunden lang nicht lesen, hoert der Anrufer die technische Ansage, und die naechste Zustellung wird angenommen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const sid = "v3:6759-h2-lesefrist";
  const halt = await halteServerAn(t, sucheUeberAlleKunden("call"));
  const testuhrVorstellen = await testuhrFuerDenRestDerDateiAnhalten();
  const erste = eingang(sid);
  await halt.erreicht(t);
  testuhrVorstellen(13_500);
  const { status, xml } = await erste;
  assert.equal(status, HTTP_OK);
  assert.match(xml, TECHNISCHES_ENDE);
  assert.deepEqual(await zeilenMitSid(sid), []);
  await halt.freigeben();
  const zweite = await eingang(sid);
  assert.equal(zweite.status, HTTP_OK);
  assert.match(zweite.xml, /<Dial\b/);
  assert.equal((await zeilenMitSid(sid)).length, 1);
  await anrufEndet(sid);
});

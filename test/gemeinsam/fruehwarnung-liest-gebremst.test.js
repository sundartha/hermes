import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { nowSeconds, postTelnyxIncoming, TELNYX_TEST_OWNER_NUMBER, TELNYX_TEST_PEER_NUMBER } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { halteDatenbankAn, liestNur, stoereDatenbank } from "./datenbank-stoerung.js";
import { bearer, SCHLUESSEL, STATUS_PATH } from "./statusroute-hilfe.mjs";

const HTTP_OK = 200;
const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60 * MS_PER_SECOND;
const STAND_GILT_MS = 30 * MS_PER_SECOND;
const NAECHSTE_LESUNG_FAELLIG_MS = STAND_GILT_MS + MS_PER_SECOND;
const KURZ_NACH_DER_LESUNG_MS = 5 * MS_PER_SECOND;
const LESE_FRIST_MS = 2 * MS_PER_SECOND;
const LETZTE_MILLISEKUNDE = 1;
const UEBER_DER_HOECHSTDAUER_MS = 21 * MS_PER_MINUTE;
const ABRUFE_JE_ADRESSE = 3;
const LESUNG = { tabelle: "anruf_frist", bei: "lesen", wenn: `gelesen.art = 'beginn' AND ${liestNur("anruf_frist")}` };
const PFAD_OHNE_DATENBANK = "/.well-known/security.txt";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal,
  started_at, answered_at, max_duration_s, provider)
  VALUES ($1, $2, 'tok_' || $1, 'outbound', 'active', '+4930555000402', '+4915112345678', 'Testziel', $3, $3, 7200, 'telnyx')`;
const BEENDEN_SQL = "UPDATE call SET status = 'completed', ended_at = $2 WHERE id = $1";
const ALLE_BEENDEN_SQL = "UPDATE call SET status = 'completed', ended_at = $1 WHERE status = 'active'";

let srv;
let jetztMs = nowSeconds() * MS_PER_SECOND;
let eigene = [];

const vorMinuten = (minuten) => new Date(jetztMs - minuten * MS_PER_MINUTE).toISOString();
const jetzt = () => vorMinuten(0);

async function vorstellen(ms) {
  await srv.uhr.vorstellen(ms);
  jetztMs += ms;
}

const anrufNurInDerDatenbank = (id, alterMinuten) => srv.sql(ANRUF_SQL, [id, BOOTSTRAP_TENANT_ID, vorMinuten(alterMinuten)]);

const inDerDatenbankBeendet = (id) => srv.sql(BEENDEN_SQL, [id, jetzt()]);

async function eigenerAnruf(callSid) {
  const antwort = await postTelnyxIncoming(srv, { callSid, from: TELNYX_TEST_PEER_NUMBER, to: TELNYX_TEST_OWNER_NUMBER.e164 });
  assert.equal(antwort.status, HTTP_OK, await antwort.text());
  const { rows } = await srv.sql("SELECT id, status FROM call WHERE twilio_sid = $1", [callSid]);
  assert.equal(rows[0]?.status, "active", "Testaufbau: der eingehende Anruf läuft");
  eigene.push(rows[0].id);
  return rows[0].id;
}

async function eigenenAnrufAuflegen(callId) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "completed", CallDuration: "60" }),
  });
  assert.equal(antwort.status, HTTP_OK, await antwort.text());
}

async function status() {
  const antwort = await abrufMitFrist(`${srv.localUrl}${STATUS_PATH}`, { headers: { authorization: bearer(SCHLUESSEL) } });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, text);
  return JSON.parse(text).anrufeUeberHoechstdauer;
}

async function healthz() {
  const antwort = await abrufMitFrist(`${srv.localUrl}/healthz`);
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `Healthz bleibt grün: ${text}`);
  return JSON.parse(text).anrufeUeberHoechstdauer ?? 0;
}

async function hermesHatAllesAngenommen() {
  await (await abrufMitFrist(`${srv.localUrl}${PFAD_OHNE_DATENBANK}`)).text();
}

async function healthzWaehrendDieLesungHaengt() {
  let beantwortet = false;
  const antwort = healthz().finally(() => {
    beantwortet = true;
  });
  antwort.catch(() => {});
  while (!beantwortet) {
    await hermesHatAllesAngenommen();
    if (!beantwortet) await vorstellen(LESE_FRIST_MS);
  }
  return antwort;
}

before(async () => {
  srv = await starteHermesAufTestdatenbank({ env: { HERMES_STATUS_TOKEN: SCHLUESSEL }, ownerNumber: TELNYX_TEST_OWNER_NUMBER });
  await srv.uhr.stellen(jetzt());
}, ZEITGRENZE);

after(() => srv?.stop());

beforeEach(async () => {
  await srv.sql(ALLE_BEENDEN_SQL, [jetzt()]);
  await vorstellen(NAECHSTE_LESUNG_FAELLIG_MS);
}, ZEITGRENZE);

afterEach(async () => {
  for (const callId of eigene) await eigenenAnrufAuflegen(callId);
  eigene = [];
}, ZEITGRENZE);

test("Konnte Hermes die laufenden Anrufe seit dem Start nie lesen, zählt die Frühwarnung die eigenen Anrufe dieser Instanz", ZEITGRENZE, async (t) => {
  await eigenerAnruf("CAnie_gelesen");
  await stoereDatenbank(t, srv.sql, LESUNG);
  assert.equal(await status(), 0, "der eigene Anruf hat gerade erst begonnen");
  await vorstellen(UEBER_DER_HOECHSTDAUER_MS);
  assert.equal(await status(), 1, "nach 21 Minuten zählt der eigene Anruf");
  await vorstellen(NAECHSTE_LESUNG_FAELLIG_MS);
  assert.equal(await healthz(), 1, "auch nach dem nächsten gescheiterten Versuch");
});

test("Ein laufender Anruf von 25 Minuten, der nur in der Datenbank steht, zählt in Status und Healthz, ein beendeter nicht", ZEITGRENZE, async () => {
  await anrufNurInDerDatenbank("call_alt", 25);
  await anrufNurInDerDatenbank("call_jung", 19);
  await anrufNurInDerDatenbank("call_fertig", 21);
  await inDerDatenbankBeendet("call_fertig");
  assert.equal(await status(), 1);
  assert.equal(await healthz(), 1);
});

test("Ein laufender Anruf von 19 Minuten zählt 2 Minuten später auch ohne neue Lesung, ein beendeter nie", ZEITGRENZE, async (t) => {
  await anrufNurInDerDatenbank("call_wird_alt", 19);
  await anrufNurInDerDatenbank("call_bleibt_fertig", 21);
  await inDerDatenbankBeendet("call_bleibt_fertig");
  assert.equal(await status(), 0);
  assert.equal(await healthz(), 0);
  await stoereDatenbank(t, srv.sql, LESUNG);
  await vorstellen(2 * MS_PER_MINUTE);
  assert.equal(await status(), 1, "der zuletzt gelesene Anruf ist jetzt 21 Minuten alt");
});

test("Ein nach der Lesung eingetragener Anruf erscheint nach 29 Sekunden noch nicht, nach 30 Sekunden schon", ZEITGRENZE, async () => {
  await anrufNurInDerDatenbank("call_bremse_eins", 25);
  assert.equal(await status(), 1);
  await anrufNurInDerDatenbank("call_bremse_zwei", 25);
  await vorstellen(STAND_GILT_MS - MS_PER_SECOND);
  assert.equal(await status(), 1, "29 Sekunden nach der Lesung gilt noch der gelesene Stand");
  assert.equal(await healthz(), 1, "Healthz teilt den gelesenen Stand");
  await vorstellen(MS_PER_SECOND);
  assert.equal(await healthz(), 2, "30 Sekunden nach der Lesung wird neu gelesen");
});

test("Sechs gleichzeitige Abrufe von Status und Healthz lösen genau eine Lesung aus und nennen denselben Wert", ZEITGRENZE, async (t) => {
  await anrufNurInDerDatenbank("call_geteilt", 25);
  const lesung = await halteDatenbankAn(t, srv, LESUNG);
  const abrufe = Promise.all(Array.from({ length: ABRUFE_JE_ADRESSE }, () => [healthz(), status()]).flat());
  abrufe.catch(() => {});
  await lesung.erreicht(t);
  await hermesHatAllesAngenommen();
  await lesung.freigeben();
  assert.deepEqual(await abrufe, Array(2 * ABRUFE_JE_ADRESSE).fill(1));
  assert.equal(await lesung.halte(), 1, "alle Abrufe teilen sich eine Lesung");
});

test("Scheitert die Lesung, gilt der zuletzt gelesene Stand, und erst nach 30 Sekunden folgt der nächste Versuch", ZEITGRENZE, async (t) => {
  await anrufNurInDerDatenbank("call_stand_eins", 25);
  assert.equal(await status(), 1);
  await anrufNurInDerDatenbank("call_stand_zwei", 25);
  const stoerung = await stoereDatenbank(t, srv.sql, LESUNG);
  await vorstellen(NAECHSTE_LESUNG_FAELLIG_MS);
  assert.equal(await healthz(), 1);
  assert.equal(await status(), 1);
  await stoerung.beheben();
  await vorstellen(KURZ_NACH_DER_LESUNG_MS);
  assert.equal(await status(), 1, "5 Sekunden nach dem gescheiterten Versuch wird noch nicht wieder gelesen");
  await vorstellen(NAECHSTE_LESUNG_FAELLIG_MS);
  assert.equal(await status(), 2, "der nächste Versuch liest beide Anrufe");
});

test("Scheitert die Lesung, zählt der höhere Wert aus letztem Stand und eigenen Anrufen, nach der nächsten gelungenen Lesung nur der gelesene", ZEITGRENZE, async (t) => {
  await anrufNurInDerDatenbank("call_letzter_stand", 25);
  assert.equal(await status(), 1);
  const eigeneAnrufe = [await eigenerAnruf("CAeigener_eins"), await eigenerAnruf("CAeigener_zwei")];
  const stoerung = await stoereDatenbank(t, srv.sql, LESUNG);
  await vorstellen(UEBER_DER_HOECHSTDAUER_MS);
  assert.equal(await status(), 2, "zwei eigene Anrufe sind mehr als der eine aus dem letzten Stand");
  await srv.hintergrund.abwarten();
  for (const callId of eigeneAnrufe) await inDerDatenbankBeendet(callId);
  await vorstellen(KURZ_NACH_DER_LESUNG_MS);
  assert.equal(await healthz(), 2, "auch zwischen zwei Leseversuchen");
  await stoerung.beheben();
  await vorstellen(NAECHSTE_LESUNG_FAELLIG_MS);
  assert.equal(await healthz(), 1, "nach der gelungenen Lesung zählt nur, was in der Datenbank läuft");
  await vorstellen(KURZ_NACH_DER_LESUNG_MS);
  assert.equal(await status(), 1, "auch 5 Sekunden später ohne neue Lesung");
});

test("Ist die Lesung nach 1.999 ms fertig, nennt Healthz ihr Ergebnis", ZEITGRENZE, async (t) => {
  assert.equal(await healthz(), 0);
  await anrufNurInDerDatenbank("call_rechtzeitig", 25);
  await vorstellen(NAECHSTE_LESUNG_FAELLIG_MS);
  const lesung = await halteDatenbankAn(t, srv, LESUNG);
  const antwort = healthz();
  antwort.catch(() => {});
  await lesung.erreicht(t);
  await vorstellen(LESE_FRIST_MS - LETZTE_MILLISEKUNDE);
  await lesung.freigeben();
  assert.equal(await antwort, 1);
});

test("Dauert die Lesung 2.000 ms, antwortet Healthz mit dem alten Stand, und solange sie hängt, beginnt keine zweite", ZEITGRENZE, async (t) => {
  await anrufNurInDerDatenbank("call_alter_stand", 25);
  assert.equal(await healthz(), 1);
  await anrufNurInDerDatenbank("call_zu_spaet", 25);
  await vorstellen(NAECHSTE_LESUNG_FAELLIG_MS);
  const lesung = await halteDatenbankAn(t, srv, LESUNG);
  const antwort = healthz();
  antwort.catch(() => {});
  await lesung.erreicht(t);
  await vorstellen(LESE_FRIST_MS);
  assert.equal(await antwort, 1, "nach 2.000 ms antwortet Healthz mit dem alten Stand");
  await vorstellen(NAECHSTE_LESUNG_FAELLIG_MS);
  assert.equal(await healthzWaehrendDieLesungHaengt(), 1, "auch nach 30 Sekunden gilt der alte Stand, solange die Lesung hängt");
  await lesung.freigeben();
  await srv.sql("SELECT 1");
  assert.equal(await lesung.halte(), 1, "neben der hängenden Lesung hat keine zweite begonnen");
  assert.equal(await healthz(), 2, "danach zählt wieder der gelesene Stand");
});

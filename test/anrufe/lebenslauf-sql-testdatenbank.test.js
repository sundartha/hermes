import assert from "node:assert/strict";
import { test } from "node:test";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { andereInstanzSchreibtZuerst, lesenDesAnrufs, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { nowSeconds } from "../helpers.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser, warteBis } from "../pg-helpers.js";
import { postgresAenderungen } from "./hermes-mit-postgres.js";
import { mitInstanzHinterDatenbankRelais } from "./instanzen-auf-echtem-postgres.js";

const GEPINNTER_TENANT = { ELEVENLABS_INBOUND_SCOPE: "allowlist", ELEVENLABS_INBOUND_TENANT_IDS: BOOTSTRAP_TENANT_ID };

const KUNDE = "t_lsql_kunde";
const FREMD = "t_lsql_fremd";
const ZIEL = "+4915112349922";
const SPAETER = "2030-01-02T03:04:05.000Z";
const ABGEHOBEN = "2030-01-02T03:00:00.000Z";
const KURZ_DANACH = "2030-01-02T03:00:07.000Z";
const NEUNZIG_SEKUNDEN_NACH_ABHEBEN = "2030-01-02T03:01:30.000Z";

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function mitKunden(db) {
  await neueInstanz(db);
  for (const id of [KUNDE, FREMD]) {
    await setzeKontext(db, id);
    await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [id]);
  }
  return neueInstanz(db);
}

async function legeAn(store) {
  const call = store.createCall({ direction: "outbound", from: "+4930555000300", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await store.persistCall(call.id);
  return call;
}

async function zeile(db, tenantId, callId) {
  await setzeKontext(db, tenantId);
  const { rows } = await db.query(
    `SELECT status, answered_at, ended_at, answered_unclear_reason, consults FROM call WHERE id = $1`,
    [callId],
  );
  return rows[0];
}

test("LEBENSLAUF-1: markAnswered steht nach dem Warten in der Datenbank, nur einmal, und eine zweite Instanz sieht es", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const b = await neueInstanz(db);
  const call = await legeAn(a);
  const ergebnis = await a.markAnswered(call.id);
  const erster = (await zeile(db, KUNDE, call.id)).answered_at;
  assert.equal(erster, ergebnis.answeredAt);
  assert.match(erster, /^\d{4}-\d\d-\d\dT/);
  await a.markAnswered(call.id);
  assert.equal((await zeile(db, KUNDE, call.id)).answered_at, erster);
  assert.equal((await b.attachActiveCall(call.id)).answeredAt, erster);
});

test("LEBENSLAUF-3: recordAnsweredUnclearReason steht in der Datenbank und bleibt beim zweiten Aufruf beim ersten Wert", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.recordAnsweredUnclearReason(call.id, "stille");
  await a.recordAnsweredUnclearReason(call.id, "anderes");
  assert.equal((await zeile(db, KUNDE, call.id)).answered_unclear_reason, "stille");
});

test("LEBENSLAUF-4: endCallRecord schliesst einmal ab und laesst offene Rueckfragen verfallen", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.emitConsult(call.id, ["Passt Donnerstag?"]);
  const ergebnis = await a.endCallRecord(call.id, "failed");
  assert.equal(ergebnis.status, "failed");
  const erste = await zeile(db, KUNDE, call.id);
  assert.equal(erste.status, "failed");
  assert.equal(erste.ended_at, ergebnis.endedAt);
  assert.equal(erste.consults[0].status, "expired");
  await a.endCallRecord(call.id, "completed");
  const zweite = await zeile(db, KUNDE, call.id);
  assert.equal(zweite.status, "failed");
  assert.equal(zweite.ended_at, erste.ended_at);
});

test("LEBENSLAUF-5: nennt das Ende einen Zeitpunkt, endet der Anruf zu genau diesem Zeitpunkt", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.setCallEndedAt(call.id, "completed", SPAETER);
  const { status, ended_at: endeUm } = await zeile(db, KUNDE, call.id);
  assert.deepEqual({ status, endeUm }, { status: "completed", endeUm: SPAETER });
});

test("LEBENSLAUF-5: nennt das Ende keinen Status, gilt der Anruf als completed", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.endCallRecord(call.id);
  assert.equal((await zeile(db, KUNDE, call.id)).status, "completed");
});

test("LEBENSLAUF-6: Mandant Fremd sieht die Zeile nicht, auch wenn die Verbindung mit fremdem Kontext schreibt", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await setzeKontext(db, FREMD);
  await a.markAnswered(call.id);
  assert.equal(await zeile(db, FREMD, call.id), undefined);
  assert.notEqual((await zeile(db, KUNDE, call.id)).answered_at, null);
});

test("LEBENSLAUF-7: ein Schreibfehler wirft und laesst den Anruf unveraendert", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.markAnswered(call.id);
  const vorher = (await zeile(db, KUNDE, call.id)).answered_at;
  await db.exec("ALTER TABLE call RENAME TO call_versteckt");
  await assert.rejects(a.endCallRecord(call.id, "failed"));
  await db.exec("ALTER TABLE call_versteckt RENAME TO call");
  const gelesen = await a.leseCall(call.id);
  assert.equal(gelesen.answeredAt, vorher);
  assert.equal(gelesen.status, "active");
  assert.equal(gelesen.endedAt ?? null, null);
  const danach = await zeile(db, KUNDE, call.id);
  assert.deepEqual([danach.answered_at, danach.status, danach.ended_at], [vorher, "active", null]);
});

test("LEBENSLAUF-8: ein unbekannter Anruf liefert wie bisher nichts und schreibt nichts", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  assert.equal(await a.markAnswered("call_unbekannt"), null);
  assert.equal(await a.endCallRecord("call_unbekannt"), null);
});

test("LEBENSLAUF-9: eine Instanz mit altem Stand ueberschreibt weder Abheben, Grund noch Ende einer anderen Instanz", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const b = await neueInstanz(db);
  const call = await legeAn(a);
  await b.attachActiveCall(call.id);
  await a.markAnswered(call.id);
  await a.recordAnsweredUnclearReason(call.id, "erster");
  await a.endCallRecord(call.id, "completed");
  const erste = await zeile(db, KUNDE, call.id);
  await b.markAnswered(call.id);
  await b.recordAnsweredUnclearReason(call.id, "zweiter");
  await b.endCallRecord(call.id, "failed");
  const danach = await zeile(db, KUNDE, call.id);
  assert.deepEqual(
    [danach.answered_at, danach.answered_unclear_reason, danach.status, danach.ended_at],
    [erste.answered_at, "erster", "completed", erste.ended_at],
  );
});

test("LEBENSLAUF-13: scheitert das Schreiben, laesst jede Anrufart ihre Felder auf der Zeile unveraendert", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const eins = await legeAn(a);
  const drei = await legeAn(a);
  const vierzig = await legeAn(a);
  await a.emitConsult(vierzig.id, ["Passt Donnerstag?"]);
  await db.exec("ALTER TABLE call RENAME TO call_versteckt");
  await assert.rejects(a.markAnswered(eins.id));
  await assert.rejects(a.recordAnsweredUnclearReason(drei.id, "stille"));
  await assert.rejects(a.setCallEndedAt(vierzig.id, "failed", SPAETER));
  await db.exec("ALTER TABLE call_versteckt RENAME TO call");
  assert.equal((await zeile(db, KUNDE, eins.id)).answered_at, null);
  assert.equal((await zeile(db, KUNDE, drei.id)).answered_unclear_reason, null);
  const nachSetzen = await zeile(db, KUNDE, vierzig.id);
  assert.deepEqual(
    [nachSetzen.status, nachSetzen.ended_at, nachSetzen.consults.map((rueckfrage) => rueckfrage.status)],
    ["active", null, ["open"]],
  );
  await db.exec("ALTER TABLE call RENAME TO call_versteckt");
  await assert.rejects(a.endCallRecord(vierzig.id, "failed"));
  await db.exec("ALTER TABLE call_versteckt RENAME TO call");
  const nachEnde = await zeile(db, KUNDE, vierzig.id);
  assert.deepEqual(
    [nachEnde.status, nachEnde.ended_at, nachEnde.consults.map((rueckfrage) => rueckfrage.status)],
    ["active", null, ["open"]],
  );
});

test("Abheben: wird dasselbe Abheben zweimal gemeldet, bekommt auch die zweite Meldung den zuerst gespeicherten Zeitpunkt", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  await a.markAnswered(call.id, ABGEHOBEN);

  const zweiteMeldung = await a.markAnswered(call.id, KURZ_DANACH);

  assert.equal(zweiteMeldung?.answeredAt, ABGEHOBEN);
});

test("Abheben: wer den Anruf liest, waehrend das Abheben noch gespeichert wird, bekommt ihn mit dem Abheben", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);

  const speichern = a.markAnswered(call.id, ABGEHOBEN);
  const gelesen = await a.leseCall(call.id);
  await speichern;

  assert.equal(gelesen.answeredAt, ABGEHOBEN);
});

test("Abheben: hat eine andere Instanz das Abheben gerade gespeichert, bleibt deren Zeitpunkt stehen, denn ab ihm zaehlen die Minuten", async (t) => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  const andere = await andereInstanzSchreibtZuerst(t, (text) => db.query(text), {
    ...lesenDesAnrufs(call.id),
    schreibt: `UPDATE call SET answered_at = '${ABGEHOBEN}' WHERE id = '${call.id}'`,
  });

  await a.markAnswered(call.id, KURZ_DANACH);
  await andere.beheben();

  assert.equal((await zeile(db, KUNDE, call.id)).answered_at, ABGEHOBEN);
});

test("Abheben: hat eine andere Instanz den Grund fuer unklares Abheben gerade gespeichert, bleibt deren Grund stehen", async (t) => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  const andere = await andereInstanzSchreibtZuerst(t, (text) => db.query(text), {
    ...lesenDesAnrufs(call.id),
    schreibt: `UPDATE call SET answered_unclear_reason = 'stille' WHERE id = '${call.id}'`,
  });

  await a.recordAnsweredUnclearReason(call.id, "anderes");
  await andere.beheben();

  assert.equal((await zeile(db, KUNDE, call.id)).answered_unclear_reason, "stille");
});

test("Abheben: liess es sich nicht speichern, traegt das Ende den Zeitpunkt nach und bucht 90 Sekunden als zwei angefangene Minuten", async (t) => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunden(db);
  const call = await legeAn(a);
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), {
    tabelle: "call",
    bei: "UPDATE",
    wenn: "NEW.answered_at IS DISTINCT FROM OLD.answered_at AND NEW.status = OLD.status",
  });
  await assert.rejects(a.markAnswered(call.id, ABGEHOBEN), { message: stoerung.meldung });
  await stoerung.beheben();

  await a.setCallEndedAt(call.id, "completed", NEUNZIG_SEKUNDEN_NACH_ABHEBEN);

  const { answered_at: abgehoben } = await zeile(db, KUNDE, call.id);
  const { rows } = await db.query("SELECT quantity::float AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'", [call.id]);
  assert.deepEqual({ abgehoben, gebucht: rows }, { abgehoben: ABGEHOBEN, gebucht: [{ minuten: 2 }] });
});

const EINGANG_NUMMER = "+15005550006";
const EINGANG_ANRUFER = "+4915112345678";
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;

const instanzWarten = (instanz, weitereQuellen = []) => ({
  quellen: [instanz.ereignisse, ...weitereQuellen],
  kind: instanz.child,
  ausgabe: () => instanz.stdout,
});

function signierterEingang(signer, callSid, felder = {}) {
  const rumpf = new URLSearchParams({ From: EINGANG_ANRUFER, To: EINGANG_NUMMER, CallSid: callSid, ...felder }).toString();
  const zeitstempel = String(nowSeconds());
  return {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf),
      "telnyx-timestamp": zeitstempel,
    },
    body: rumpf,
  };
}

test("LEBENSLAUF-14: laesst sich das Abheben eines eingehenden Anrufs nicht speichern, wird der Anrufer trotzdem verbunden, und am Ende stehen seine Minuten genau einmal auf der Rechnung", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitInstanzHinterDatenbankRelais(t, { env: GEPINNTER_TENANT }, async ({ a, sql, signer, relais }) => {
    const aenderungen = await postgresAenderungen(t, relais.adresse);
    const stoerung = await stoereDatenbank(t, sql, {
      tabelle: "call",
      bei: "UPDATE",
      wenn: "NEW.answered_at IS DISTINCT FROM OLD.answered_at AND NEW.status = OLD.status",
    });
    const sid = "CAlebenslauf_abgerechnet";

    const annahme = await abrufMitFrist(`${a.localUrl}/voice/incoming`, signierterEingang(signer, sid));
    assert.equal(annahme.status, HTTP_OK);
    assert.match(await annahme.text(), /<Dial/);
    await warteBis(t, instanzWarten(a), async () => (await stoerung.treffer()) > 0);

    const ende = await abrufMitFrist(
      `${a.localUrl}/voice/status`,
      signierterEingang(signer, sid, { CallStatus: "completed" }),
    );
    assert.equal(ende.status, HTTP_OK);
    await warteBis(t, instanzWarten(a, [aenderungen]), async () => {
      const { rows } = await sql("SELECT 1 FROM call WHERE twilio_sid = $1 AND billed_at IS NOT NULL", [sid]);
      return rows.length > 0;
    });
    const { rows } = await sql("SELECT call_id FROM usage_event WHERE kind = 'voice_minute'");
    assert.equal(rows.length, 1);
    await stoerung.beheben();
  });
});

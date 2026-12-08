import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CONSULT_ANSWER, CONSULT_WAIT } from "../../src/begriffe/rueckfrage.ts";
import { config } from "../../src/config.ts";
import { speicherBereiche } from "../../src/store.js";
import * as jsonSpeicher from "../../src/store/json.js";
import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_6759_rueckfrage_kunde";
const OFFEN_MS = 60_000;
const ENDE = "2026-12-08T10:00:00.000Z";
const JETZT_MS = Date.parse(ENDE);
const GEFRAGT_UM = "2026-12-08T09:50:00.000Z";
const BEANTWORTET_UM = "2026-12-08T09:51:00.000Z";
const ANTWORT_VON_B = "Bello";
const ZWEI_ZUEGE_VON_A = 2;
const DRITTER_ZUG = 3;
const FEHLERTEXT_DER_DATENBANK = "rueckfrage gesperrt 6759";
const RECHERCHE_FAKT_VON_A = "Bello frisst nur Trockenfutter";
const ANGENOMMEN_UM = "2026-12-08T09:45:00.000Z";
const WARTEN_MS = 1_200_000;
const LANGE_OFFEN_MS = 3_600_000;
const JEDES_SCHREIBEN_GESPERRT_SQL = `CREATE FUNCTION zeile_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION 'zeile geschrieben 6759'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER zeile_gesperrt BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION zeile_gesperrt()`;

const BEANTWORTETE_RUECKFRAGE = {
  id: "c0",
  seq: 0,
  questions: ["Wie heisst der Hund?"],
  status: "answered",
  askedAt: GEFRAGT_UM,
  answeredAt: BEANTWORTET_UM,
  answeredFacts: 1,
  answeredFactsFrom: 0,
};
const OFFENE_RUECKFRAGE = {
  id: "c1",
  seq: 1,
  questions: ["Passt Donnerstag?"],
  status: "open",
  askedAt: GEFRAGT_UM,
  answeredAt: null,
  answeredFacts: 0,
};

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function mitAnruf() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await neueInstanz(db);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: "+4930555006759", to: "+4915112346759", goal: "Termin vereinbaren", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  await a.drainFlushes();
  return { db, a, callId: call.id };
}

async function zeileVon(db, callId) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query(`SELECT status, consults, context, caller_turns FROM call WHERE id = $1`, [callId]);
  return rows[0];
}

async function rueckfragenAufZeileSetzen(db, callId, rueckfragen) {
  await setzeKontext(db, KUNDE);
  await db.query(`UPDATE call SET consults = $2::jsonb WHERE id = $1`, [callId, JSON.stringify(rueckfragen)]);
}

async function imGespraechGefragtAufZeile(db, callId) {
  await setzeKontext(db, KUNDE);
  await db.query(`UPDATE call SET answered_at = $2, consults = jsonb_set(consults, '{0,askedAt}', to_jsonb($3::text)) WHERE id = $1`, [callId, ANGENOMMEN_UM, GEFRAGT_UM]);
}

const wartenImGespraech = (store, callId) =>
  store.advanceInCallConsult(callId, { nowMs: JETZT_MS, waitMs: WARTEN_MS, openMs: LANGE_OFFEN_MS });

const beantworte = (store, callId, eventId) =>
  store.answerConsult(callId, { eventId, facts: [ANTWORT_VON_B], nowMs: JETZT_MS, openMs: OFFEN_MS });

const verwaisteSchliessen = (store, callId) =>
  speicherBereiche(store).rueckfrageAbschluss.verwaisteSchliessen(callId, { nowMs: JETZT_MS, openMs: OFFEN_MS });

async function fehlerVon(schreiben) {
  try {
    await schreiben();
    return null;
  } catch (fehler) {
    return fehler;
  }
}

const sperreSql = (spalte) => `CREATE FUNCTION rueckfrage_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION '${FEHLERTEXT_DER_DATENBANK}'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER rueckfrage_gesperrt BEFORE UPDATE ON call FOR EACH ROW
  WHEN (NEW.status = 'active' AND NEW.${spalte} IS DISTINCT FROM OLD.${spalte}) EXECUTE FUNCTION rueckfrage_gesperrt()`;
const SPERRE_AUFHEBEN_SQL = `DROP TRIGGER rueckfrage_gesperrt ON call`;

test("6759 K15: A stellt eine Rueckfrage, B beantwortet sie, A beendet danach den Anruf: die Zeile zeigt die Rueckfrage beantwortet mit der Antwort von B", async () => {
  const { db, a, callId } = await mitAnruf();
  await a.emitConsult(callId, ["Wie heisst der Hund?"]);
  await a.drainFlushes();
  const b = await neueInstanz(db);
  await b.attachActiveCall(callId);
  const beantwortet = await beantworte(b, callId, "c0");
  assert.equal(beantwortet.outcome, "accepted", "B nimmt die Antwort auf die Rueckfrage von A an");
  await b.drainFlushes();

  await a.endCallRecord(callId);

  const zeile = await zeileVon(db, callId);
  assert.equal(zeile.status, "completed");
  assert.equal(zeile.consults[0].status, "answered", "das Ende durch A setzt die von B beantwortete Rueckfrage nicht auf verfallen");
  assert.ok(zeile.consults[0].answeredAt, "die Zeit der Antwort von B bleibt nach dem Ende durch A auf der Zeile");
  assert.deepEqual(zeile.context?.key_facts, [ANTWORT_VON_B], "die Antwort von B steht nach dem Ende durch A auf der Zeile");
});

const ENDE_SCHREIBER = [
  ["endCallRecord", (store, callId) => store.endCallRecord(callId, "completed")],
  ["setCallEndedAt", (store, callId) => store.setCallEndedAt(callId, "completed", ENDE)],
  ["beendeAnrufEinmal", (store, callId) => store.beendeAnrufEinmal(callId, "completed", undefined)],
];

for (const [name, beende] of ENDE_SCHREIBER) {
  test(`6759 K15: ${name}: eine nur auf der Zeile offene Rueckfrage steht nach dem Ende verfallen, die beantwortete davor bleibt unveraendert`, async () => {
    const { db, a, callId } = await mitAnruf();
    await rueckfragenAufZeileSetzen(db, callId, [BEANTWORTETE_RUECKFRAGE, OFFENE_RUECKFRAGE]);

    await beende(a, callId);

    const zeile = await zeileVon(db, callId);
    assert.equal(zeile.status, "completed");
    assert.ok(Array.isArray(zeile.consults), `${name} schreibt die Rueckfragen nicht aus der Kopie von A, die keine kennt`);
    assert.deepEqual(zeile.consults, [BEANTWORTETE_RUECKFRAGE, { ...OFFENE_RUECKFRAGE, status: "expired" }], `${name} laesst nur die auf der Zeile offene Rueckfrage verfallen`);
  });
}

test("6759 K15: verwaisteSchliessen auf B fuer einen Anruf von A setzt die offene Rueckfrage auf der Zeile auf verfallen, laesst die beantwortete unveraendert, und das Speichern von A setzt nichts zurueck", async () => {
  const { db, a, callId } = await mitAnruf();
  await a.emitConsult(callId, ["Wie heisst der Hund?"]);
  await a.emitConsult(callId, ["Passt Donnerstag?"]);
  await beantworte(a, callId, "c0");
  await a.drainFlushes();
  const vorher = await zeileVon(db, callId);
  assert.equal(vorher.consults[0].status, "answered");
  const b = await neueInstanz(db);

  await verwaisteSchliessen(b, callId);

  const danach = await zeileVon(db, callId);
  assert.deepEqual(danach.consults[0], vorher.consults[0], "verwaisteSchliessen laesst die beantwortete Rueckfrage unveraendert");
  assert.equal(danach.consults[1].status, "expired", "verwaisteSchliessen hat die offene Rueckfrage auf der Zeile verfallen lassen, sobald es fertig ist");
  await a.save();
  await a.drainFlushes();
  assert.equal((await zeileVon(db, callId)).consults[1].status, "expired", "das Speichern der Kopie von A setzt die verfallene Rueckfrage nicht wieder auf offen");
});

test("6759 K1: eine Instanz ohne Kopie des Anrufs beantwortet die Rueckfrage von A, und die Antwort steht danach auf der Zeile", async () => {
  const { db, a, callId } = await mitAnruf();
  await a.emitConsult(callId, ["Wie heisst der Hund?"]);
  await a.drainFlushes();
  const b = await neueInstanz(db);

  const beantwortet = await beantworte(b, callId, "c0");

  assert.equal(beantwortet.outcome, "accepted", "B ohne Kopie nimmt die Antwort auf die Rueckfrage von A an, statt den Anruf fuer beendet zu halten");
  const zeile = await zeileVon(db, callId);
  assert.equal(zeile.consults[0].status, "answered", "die Antwort von B ohne Kopie steht auf der Zeile");
  assert.deepEqual(zeile.context?.key_facts, [ANTWORT_VON_B]);
});

test("6759 K1: B hat den Anruf vorher gelesen, A beantwortet danach die Rueckfrage, und das Speichern von B setzt sie nicht auf offen zurueck", async () => {
  const { db, a, callId } = await mitAnruf();
  await a.emitConsult(callId, ["Wie heisst der Hund?"]);
  await a.drainFlushes();
  const b = await neueInstanz(db);
  await b.attachActiveCall(callId);
  await beantworte(a, callId, "c0");
  await a.drainFlushes();

  await b.save();
  await b.drainFlushes();

  assert.equal((await zeileVon(db, callId)).consults[0].status, "answered", "das Speichern der alten Kopie von B ueberschreibt die Rueckfrage von A nicht");
});

test("6759 K1: B hat den Anruf vorher gelesen, A zaehlt danach zwei Gespraechszuege, und der Zug von B zaehlt auf dem Stand der Zeile weiter", async () => {
  const { db, a, callId } = await mitAnruf();
  const b = await neueInstanz(db);
  await b.attachActiveCall(callId);
  await a.countCallerTurn(callId);
  await a.countCallerTurn(callId);
  await a.drainFlushes();
  assert.equal((await zeileVon(db, callId)).caller_turns, ZWEI_ZUEGE_VON_A);

  const gezaehlt = await b.countCallerTurn(callId);

  assert.equal(gezaehlt, DRITTER_ZUG, "B zaehlt den dritten Zug auf den zwei Zuegen von A, nicht auf seiner alten Kopie");
  assert.equal((await zeileVon(db, callId)).caller_turns, DRITTER_ZUG, "der dritte Zug steht danach auf der Zeile");
});

test("6759 K1: B ohne Kopie fragt die wartende Rueckfrage von A wiederholt ab; nur ein geaenderter Stand wird geschrieben, ein Abruf ohne Aenderung schreibt die Zeile nicht", async () => {
  const { db, a, callId } = await mitAnruf();
  await a.emitConsult(callId, ["Wie heisst der Hund?"]);
  await a.drainFlushes();
  await imGespraechGefragtAufZeile(db, callId);
  const b = await neueInstanz(db);

  assert.equal(await wartenImGespraech(b, callId), CONSULT_WAIT.HOLD, "B haelt die Rueckfrage von A an, die auf der Zeile offen steht");
  assert.equal(await wartenImGespraech(b, callId), CONSULT_WAIT.PENDING);
  const zeile = await zeileVon(db, callId);
  assert.equal(zeile.consults[0].held, true, "das Anhalten durch B steht auf der Zeile");
  assert.equal(zeile.consults[0].pendingNoted, true, "der Wartehinweis von B steht auf der Zeile");
  await db.exec(JEDES_SCHREIBEN_GESPERRT_SQL);

  assert.equal(await wartenImGespraech(b, callId), CONSULT_WAIT.NONE, "ein Abruf ohne Aenderung schreibt die Zeile nicht");
});

test("6759 K15: verwaisteSchliessen auf B fuer eine noch lebende Rueckfrage von A setzt sie auf der Zeile auf verfallen und markiert sie als verwaist", async () => {
  const { db, a, callId } = await mitAnruf();
  await a.emitConsult(callId, ["Wie heisst der Hund?"]);
  await a.drainFlushes();
  await imGespraechGefragtAufZeile(db, callId);
  const b = await neueInstanz(db);

  await speicherBereiche(b).rueckfrageAbschluss.verwaisteSchliessen(callId, { nowMs: JETZT_MS, openMs: LANGE_OFFEN_MS });

  const rueckfrage = (await zeileVon(db, callId)).consults[0];
  assert.equal(rueckfrage.status, "expired", "die lebende Rueckfrage steht verfallen auf der Zeile, sobald verwaisteSchliessen fertig ist");
  assert.ok(rueckfrage.orphanedAt, "die lebende Rueckfrage traegt auf der Zeile die Marke orphanedAt");
});

test("6759 K1: B beantwortet die Rueckfrage von A mit Fakten, danach speichert A seine alte Kopie, und die Fakten von B bleiben auf der Zeile", async () => {
  const { db, a, callId } = await mitAnruf();
  await a.emitConsult(callId, ["Wie heisst der Hund?"]);
  await a.drainFlushes();
  const b = await neueInstanz(db);
  await b.attachActiveCall(callId);
  await beantworte(b, callId, "c0");
  await b.drainFlushes();
  assert.deepEqual((await zeileVon(db, callId)).context?.key_facts, [ANTWORT_VON_B]);

  a.recordCallLookup(callId, "Futter fuer Bello");
  await a.save();
  await a.drainFlushes();

  assert.deepEqual((await zeileVon(db, callId)).context?.key_facts, [ANTWORT_VON_B], "das Speichern der alten Kopie von A setzt die Fakten von B nicht zurueck");
});

test("6759 K1: B beantwortet die Rueckfrage von A mit Fakten, danach findet die Recherche auf A einen Fakt, und auf der Zeile stehen beide, die von B zuerst", async () => {
  const { db, a, callId } = await mitAnruf();
  await a.emitConsult(callId, ["Wie heisst der Hund?"]);
  await a.drainFlushes();
  const b = await neueInstanz(db);
  await b.attachActiveCall(callId);
  await beantworte(b, callId, "c0");
  await b.drainFlushes();

  const uebernommen = await a.addLookupFacts(callId, [RECHERCHE_FAKT_VON_A]);
  await a.drainFlushes();

  assert.equal(uebernommen, 1);
  assert.deepEqual((await zeileVon(db, callId)).context?.key_facts, [ANTWORT_VON_B, RECHERCHE_FAKT_VON_A], "die Recherche von A haengt ihren Fakt an die Fakten von B auf der Zeile an");
});

const ABGELEHNTE_SCHREIBER = [
  {
    name: "emitConsult",
    spalte: "consults",
    vorbereiten: async () => {},
    schreibe: (store, callId) => store.emitConsult(callId, ["Passt Donnerstag?"]),
  },
  {
    name: "answerConsult",
    spalte: "consults",
    vorbereiten: (store, callId) => store.emitConsult(callId, ["Wie heisst der Hund?"]),
    schreibe: (store, callId) => beantworte(store, callId, "c0"),
  },
  {
    name: "verwaisteSchliessen",
    spalte: "consults",
    vorbereiten: (store, callId) => store.emitConsult(callId, ["Wie heisst der Hund?"]),
    schreibe: (store, callId) => verwaisteSchliessen(store, callId),
  },
  {
    name: "addLookupFacts",
    spalte: "context",
    vorbereiten: async () => {},
    schreibe: (store, callId) => store.addLookupFacts(callId, [RECHERCHE_FAKT_VON_A]),
  },
  {
    name: "countCallerTurn",
    spalte: "caller_turns",
    vorbereiten: async () => {},
    schreibe: (store, callId) => store.countCallerTurn(callId),
  },
];

for (const { name, spalte, vorbereiten, schreibe } of ABGELEHNTE_SCHREIBER) {
  test(`6759 K6: ${name}: lehnt die Datenbank das Schreiben ab, bekommt der Aufrufer den Fehler, die Zeile bleibt, und der Anruf endet trotzdem`, async () => {
    const { db, a, callId } = await mitAnruf();
    await vorbereiten(a, callId);
    await a.drainFlushes();
    const vorher = await zeileVon(db, callId);
    await db.exec(sperreSql(spalte));

    const fehler = await fehlerVon(() => schreibe(a, callId));

    assert.match(String(fehler?.message), new RegExp(FEHLERTEXT_DER_DATENBANK), `${name} meldet die Ablehnung der Datenbank an den Aufrufer`);
    assert.deepEqual((await zeileVon(db, callId))[spalte], vorher[spalte], `nach dem abgelehnten ${name} ist ${spalte} auf der Zeile unveraendert`);
    await a.setCallEndedAt(callId, "completed", ENDE);
    assert.equal((await zeileVon(db, callId)).status, "completed", `nach dem abgelehnten ${name} endet der Anruf trotzdem`);
  });
}

test("6759 K6: eine abgelehnte Antwort auf die Rueckfrage holt das naechste Speichern nicht nach", async () => {
  const { db, a, callId } = await mitAnruf();
  await a.emitConsult(callId, ["Wie heisst der Hund?"]);
  await a.drainFlushes();
  await db.exec(sperreSql("consults"));
  await fehlerVon(() => beantworte(a, callId, "c0"));
  await fehlerVon(() => a.drainFlushes());
  await db.exec(SPERRE_AUFHEBEN_SQL);

  await a.save();
  await a.drainFlushes();

  assert.equal((await zeileVon(db, callId)).consults[0].status, "open", "das Speichern nach der abgelehnten Antwort schreibt sie nicht auf die Zeile");
});

test("6759 K1: eine Instanz ohne Kopie liest die offene Rueckfrage von A von der Zeile, ohne die Zeile zu schreiben", async () => {
  const { db, a, callId } = await mitAnruf();
  await a.emitConsult(callId, ["Wie heisst der Hund?"]);
  await a.emitConsult(callId, ["Passt Donnerstag?"]);
  await a.drainFlushes();
  const b = await neueInstanz(db);
  await db.exec(JEDES_SCHREIBEN_GESPERRT_SQL);

  const erste = await b.pendingConsult(callId, null);
  const nachDerErsten = await b.pendingConsult(callId, "c0");

  assert.equal(erste?.id, "c0", "B ohne Kopie liest die erste offene Rueckfrage von A von der Zeile");
  assert.equal(nachDerErsten?.id, "c1", "nach der Rueckfrage c0 liefert B die naechste offene Rueckfrage der Zeile");
  assert.equal(await b.pendingConsult("call_gibt_es_nicht_6759", null), null, "fuer einen unbekannten Anruf gibt es keine offene Rueckfrage");
});

test("6759 K1: die Rueckfrage-Schreiber liefern fuer einen unbekannten Anruf das Ergebnis ohne Anruf und schreiben nichts", async () => {
  const { db, a } = await mitAnruf();
  const unbekannt = "call_gibt_es_nicht_6759";
  await db.exec(JEDES_SCHREIBEN_GESPERRT_SQL);

  assert.equal(await a.emitConsult(unbekannt, ["Passt Donnerstag?"]), null);
  assert.equal((await beantworte(a, unbekannt, "c0")).outcome, CONSULT_ANSWER.CALL_ENDED);
  assert.equal(await a.countCallerTurn(unbekannt), 0);
  assert.equal(await a.addLookupFacts(unbekannt, [RECHERCHE_FAKT_VON_A]), 0);
  assert.equal(await wartenImGespraech(a, unbekannt), CONSULT_WAIT.NONE);
  assert.equal(await a.expireOpenConsults(unbekannt), null);
});

test("6759 K15: expireOpenConsults auf B ohne Kopie laesst die auf der Zeile offene Rueckfrage von A verfallen, ohne sie als verwaist zu markieren", async () => {
  const { db, callId } = await mitAnruf();
  await rueckfragenAufZeileSetzen(db, callId, [BEANTWORTETE_RUECKFRAGE, OFFENE_RUECKFRAGE]);
  const b = await neueInstanz(db);

  const anruf = await b.expireOpenConsults(callId);

  const erwartet = [BEANTWORTETE_RUECKFRAGE, { ...OFFENE_RUECKFRAGE, status: "expired" }];
  assert.deepEqual((await zeileVon(db, callId)).consults, erwartet, "die offene Rueckfrage der Zeile steht verfallen auf der Zeile, ohne Marke orphanedAt");
  assert.deepEqual(anruf?.consults, erwartet, "expireOpenConsults liefert den Anruf mit dem Stand der Zeile");
});

test("6759 K12: traegt die Zeile einen defekten Rueckfragen-Wert, bekommt der Aufrufer einen Fehler und der Wert wird nicht durch eine Liste ersetzt", async () => {
  const { db, a, callId } = await mitAnruf();
  const DEFEKT = {};
  await rueckfragenAufZeileSetzen(db, callId, DEFEKT);

  const fehler = await fehlerVon(() => a.emitConsult(callId, ["Passt Donnerstag?"]));
  await fehlerVon(() => a.drainFlushes());

  assert.ok(fehler instanceof Error, "die Rueckfrage auf einem defekten Wert der Zeile scheitert mit einem Fehler an den Aufrufer");
  assert.deepEqual((await zeileVon(db, callId)).consults, DEFEKT, "der defekte Wert bleibt auf der Zeile und wird nicht still repariert");
});

async function mitJsonAnrufImGespraech(t) {
  t.mock.timers.enable({ apis: ["Date"], now: JETZT_MS });
  config.server.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-6759-rueckfrage-json-"));
  const call = jsonSpeicher.createCall({ direction: "outbound", from: "+4930555006759", to: "+4915112346759", goal: "Termin vereinbaren", tenantId: KUNDE });
  await jsonSpeicher.markAnswered(call.id);
  jsonSpeicher.emitConsult(call.id, ["Wie heisst der Hund?"]);
  return call.id;
}

const speicherDatei = () => path.join(config.server.dataDir, "store.json");
function rueckfragenInDatei(callId) {
  const { calls } = JSON.parse(fs.readFileSync(speicherDatei(), "utf8"));
  return calls.find((anruf) => anruf.id === callId).consults;
}

test("6759 K15: JSON-Speicher: expireOpenConsults mit Eingabe laesst die lebende Rueckfrage verfallen, markiert sie als verwaist und speichert das", async (t) => {
  const callId = await mitJsonAnrufImGespraech(t);

  const ergebnis = await jsonSpeicher.expireOpenConsults(callId, { nowMs: JETZT_MS, openMs: LANGE_OFFEN_MS });

  assert.equal(ergebnis?.orphaned, 1, "expireOpenConsults mit Eingabe zaehlt die lebende Rueckfrage als verwaist");
  assert.equal(ergebnis?.changed, true);
  const [rueckfrage] = rueckfragenInDatei(callId);
  assert.equal(rueckfrage.status, "expired", "die verfallene Rueckfrage steht in der Speicherdatei");
  assert.ok(rueckfrage.orphanedAt, "die Marke orphanedAt steht in der Speicherdatei");
});

test("6759 K15: JSON-Speicher: expireOpenConsults mit Eingabe speichert nicht, wenn keine Rueckfrage mehr offen ist", async (t) => {
  const callId = await mitJsonAnrufImGespraech(t);
  await jsonSpeicher.expireOpenConsults(callId, { nowMs: JETZT_MS, openMs: LANGE_OFFEN_MS });
  const dateiVorher = fs.statSync(speicherDatei()).ino;

  const ergebnis = await jsonSpeicher.expireOpenConsults(callId, { nowMs: JETZT_MS, openMs: LANGE_OFFEN_MS });

  assert.deepEqual([ergebnis?.changed, ergebnis?.orphaned], [false, 0], "ohne offene Rueckfrage aendert expireOpenConsults nichts");
  assert.equal(fs.statSync(speicherDatei()).ino, dateiVorher, "ohne Aenderung schreibt der JSON-Speicher die Speicherdatei nicht neu");
});

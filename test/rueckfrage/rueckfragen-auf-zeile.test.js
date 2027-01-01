import assert from "node:assert/strict";
import { test } from "node:test";

import { CONSULT_ANSWER } from "../../src/begriffe/rueckfrage.ts";
import { speicherBereiche } from "../../src/store/eingang.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_6759_rueckfrage_kunde";
const OFFEN_MS = 60_000;
const ENDE = "2026-12-08T10:00:00.000Z";
const JETZT_MS = Date.parse(ENDE);
const GEFRAGT_UM = "2026-12-08T09:50:00.000Z";
const BEANTWORTET_UM = "2026-12-08T09:51:00.000Z";
const ANTWORT_VON_B = "Bello";
const FEHLERTEXT_DER_DATENBANK = "rueckfrage gesperrt 6759";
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

const db = await testdatenbankAlsRolleOhneSuperuser();

const runner = {
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
};

const setzeKontext = (tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz() {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function sperren(t, { sql, funktion }) {
  await db.exec(sql);
  t.after(() => db.exec(`DROP FUNCTION ${funktion}() CASCADE`));
}

await neueInstanz();
await setzeKontext(KUNDE);
await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);

async function mitAnruf() {
  const a = await neueInstanz();
  const call = a.createCall({ direction: "outbound", from: "+4930555006759", to: "+4915112346759", goal: "Termin vereinbaren", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  return { a, callId: call.id };
}

async function zeileVon(callId) {
  await setzeKontext(KUNDE);
  const { rows } = await db.query(`SELECT status, consults, context FROM call WHERE id = $1`, [callId]);
  return rows[0];
}

async function rueckfragenAufZeileSetzen(callId, rueckfragen) {
  await setzeKontext(KUNDE);
  await db.query(`UPDATE call SET consults = $2::jsonb WHERE id = $1`, [callId, JSON.stringify(rueckfragen)]);
}

const beantworte = (store, callId, eventId) =>
  store.answerConsult(callId, { eventId, facts: [ANTWORT_VON_B], nowMs: JETZT_MS, openMs: OFFEN_MS });

const verwaisteSchliessen = (store, callId) =>
  speicherBereiche(store).rueckfrageAbschluss.verwaisteSchliessen(callId);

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
  const { a, callId } = await mitAnruf();
  await a.emitConsult(callId, ["Wie heisst der Hund?"]);
  const b = await neueInstanz();
  await b.attachActiveCall(callId);
  const beantwortet = await beantworte(b, callId, "c0");
  assert.equal(beantwortet.outcome, "accepted", "B nimmt die Antwort auf die Rueckfrage von A an");

  await a.endCallRecord(callId);

  const zeile = await zeileVon(callId);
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
    const { a, callId } = await mitAnruf();
    await rueckfragenAufZeileSetzen(callId, [BEANTWORTETE_RUECKFRAGE, OFFENE_RUECKFRAGE]);

    await beende(a, callId);

    const zeile = await zeileVon(callId);
    assert.equal(zeile.status, "completed");
    assert.ok(Array.isArray(zeile.consults), `${name} schreibt die Rueckfragen nicht aus der Kopie von A, die keine kennt`);
    assert.deepEqual(zeile.consults, [BEANTWORTETE_RUECKFRAGE, { ...OFFENE_RUECKFRAGE, status: "expired" }], `${name} laesst nur die auf der Zeile offene Rueckfrage verfallen`);
  });
}

test("6759 K1: eine Instanz ohne Kopie des Anrufs beantwortet die Rueckfrage von A, und die Antwort steht danach auf der Zeile", async () => {
  const { a, callId } = await mitAnruf();
  await a.emitConsult(callId, ["Wie heisst der Hund?"]);
  const b = await neueInstanz();

  const beantwortet = await beantworte(b, callId, "c0");

  assert.equal(beantwortet.outcome, "accepted", "B ohne Kopie nimmt die Antwort auf die Rueckfrage von A an, statt den Anruf fuer beendet zu halten");
  const zeile = await zeileVon(callId);
  assert.equal(zeile.consults[0].status, "answered", "die Antwort von B ohne Kopie steht auf der Zeile");
  assert.deepEqual(zeile.context?.key_facts, [ANTWORT_VON_B]);
});

test("6759 K1: B beantwortet die Rueckfrage von A mit Fakten, danach vermerkt A eine Suche, und die Fakten von B bleiben auf der Zeile", async () => {
  const { a, callId } = await mitAnruf();
  await a.emitConsult(callId, ["Wie heisst der Hund?"]);
  const b = await neueInstanz();
  await b.attachActiveCall(callId);
  await beantworte(b, callId, "c0");
  assert.deepEqual((await zeileVon(callId)).context?.key_facts, [ANTWORT_VON_B]);

  await a.recordCallLookup(callId, "Futter fuer Bello");

  assert.deepEqual((await zeileVon(callId)).context?.key_facts, [ANTWORT_VON_B], "die Suche von A setzt die Fakten von B nicht zurueck");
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
];

for (const { name, spalte, vorbereiten, schreibe } of ABGELEHNTE_SCHREIBER) {
  test(`6759 K6: ${name}: lehnt die Datenbank das Schreiben ab, bekommt der Aufrufer den Fehler, die Zeile bleibt, und der Anruf endet trotzdem`, async (t) => {
    const { a, callId } = await mitAnruf();
    await vorbereiten(a, callId);
    const vorher = await zeileVon(callId);
    await sperren(t, { sql: sperreSql(spalte), funktion: "rueckfrage_gesperrt" });

    const fehler = await fehlerVon(() => schreibe(a, callId));

    assert.match(String(fehler?.message), new RegExp(FEHLERTEXT_DER_DATENBANK), `${name} meldet die Ablehnung der Datenbank an den Aufrufer`);
    assert.deepEqual((await zeileVon(callId))[spalte], vorher[spalte], `nach dem abgelehnten ${name} ist ${spalte} auf der Zeile unveraendert`);
    await a.setCallEndedAt(callId, "completed", ENDE);
    assert.equal((await zeileVon(callId)).status, "completed", `nach dem abgelehnten ${name} endet der Anruf trotzdem`);
  });
}

test("6759 K6: eine abgelehnte Antwort auf die Rueckfrage wird nicht nachgeholt, die Rueckfrage bleibt auf der Zeile offen", async (t) => {
  const { a, callId } = await mitAnruf();
  await a.emitConsult(callId, ["Wie heisst der Hund?"]);
  await sperren(t, { sql: sperreSql("consults"), funktion: "rueckfrage_gesperrt" });
  await fehlerVon(() => beantworte(a, callId, "c0"));
  await db.exec(SPERRE_AUFHEBEN_SQL);

  await Promise.allSettled([a.schreibvorgaengeAbwarten()]);

  assert.equal((await zeileVon(callId)).consults[0].status, "open", "nach der abgelehnten Antwort schreibt niemand sie spaeter auf die Zeile");
});

test("6759 K1: eine Instanz ohne Kopie liest die offene Rueckfrage von A von der Zeile, ohne die Zeile zu schreiben", async (t) => {
  const { a, callId } = await mitAnruf();
  await a.emitConsult(callId, ["Wie heisst der Hund?"]);
  await a.emitConsult(callId, ["Passt Donnerstag?"]);
  const b = await neueInstanz();
  await sperren(t, { sql: JEDES_SCHREIBEN_GESPERRT_SQL, funktion: "zeile_gesperrt" });

  const { consult: erste } = await b.rueckfrageGelesen(callId, KUNDE, null);
  const { consult: nachDerErsten } = await b.rueckfrageGelesen(callId, KUNDE, "c0");

  assert.equal(erste?.id, "c0", "B ohne Kopie liest die erste offene Rueckfrage von A von der Zeile");
  assert.equal(nachDerErsten?.id, "c1", "nach der Rueckfrage c0 liefert B die naechste offene Rueckfrage der Zeile");
  const { consult: unbekannt } = await b.rueckfrageGelesen("call_gibt_es_nicht_6759", KUNDE, null);
  assert.equal(unbekannt, null, "fuer einen unbekannten Anruf gibt es keine offene Rueckfrage");
});

test("6759 K1: die Rueckfrage-Schreiber liefern fuer einen unbekannten Anruf das Ergebnis ohne Anruf und schreiben nichts", async (t) => {
  const { a } = await mitAnruf();
  const unbekannt = "call_gibt_es_nicht_6759";
  await sperren(t, { sql: JEDES_SCHREIBEN_GESPERRT_SQL, funktion: "zeile_gesperrt" });

  assert.equal(await a.emitConsult(unbekannt, ["Passt Donnerstag?"]), null);
  assert.equal((await beantworte(a, unbekannt, "c0")).outcome, CONSULT_ANSWER.CALL_ENDED);
  assert.equal(await a.expireOpenConsults(unbekannt), null);
});

test("6759 K15: expireOpenConsults auf B ohne Kopie laesst die auf der Zeile offene Rueckfrage von A verfallen und schreibt ohne offene Rueckfrage nichts", async (t) => {
  const { callId } = await mitAnruf();
  await rueckfragenAufZeileSetzen(callId, [BEANTWORTETE_RUECKFRAGE, OFFENE_RUECKFRAGE]);
  const b = await neueInstanz();

  const anruf = await b.expireOpenConsults(callId);

  const erwartet = [BEANTWORTETE_RUECKFRAGE, { ...OFFENE_RUECKFRAGE, status: "expired" }];
  assert.deepEqual((await zeileVon(callId)).consults, erwartet, "die offene Rueckfrage der Zeile steht verfallen auf der Zeile");
  assert.deepEqual(anruf?.consults, erwartet, "expireOpenConsults liefert den Anruf mit dem Stand der Zeile");
  await sperren(t, { sql: JEDES_SCHREIBEN_GESPERRT_SQL, funktion: "zeile_gesperrt" });

  const nochmal = await b.expireOpenConsults(callId);

  assert.deepEqual(nochmal?.consults, erwartet, "ohne offene Rueckfrage aendert expireOpenConsults nichts und schreibt die Zeile nicht");
});

const FRIST_MS = 60_000;
const GEFRAGT_MS = Date.parse(GEFRAGT_UM);
const fristAblaufen = (store, callId, { nachMs }) =>
  store.timeOutStagedConsult(callId, { consultId: "c1", reason: "not_acked", nowMs: GEFRAGT_MS + nachMs, stageMs: FRIST_MS });

for (const { fall, rueckfrage, nachMs, erwartet } of [
  {
    fall: "Trifft die Antwort ein, kurz bevor die Frist der Rückfrage abläuft, bleibt die Rückfrage beantwortet",
    rueckfrage: { ...OFFENE_RUECKFRAGE, status: "answered", answeredAt: BEANTWORTET_UM, answeredFacts: 1 },
    nachMs: FRIST_MS,
    erwartet: { ...OFFENE_RUECKFRAGE, status: "answered", answeredAt: BEANTWORTET_UM, answeredFacts: 1 },
  },
  {
    fall: "Eine Millisekunde vor Ablauf der Frist bleibt eine Rückfrage offen",
    rueckfrage: OFFENE_RUECKFRAGE,
    nachMs: FRIST_MS - 1,
    erwartet: OFFENE_RUECKFRAGE,
  },
  {
    fall: "Mit Ablauf der Frist ist eine offene Rückfrage abgelaufen und nennt den Grund",
    rueckfrage: OFFENE_RUECKFRAGE,
    nachMs: FRIST_MS,
    erwartet: { ...OFFENE_RUECKFRAGE, status: "timed_out", timeoutReason: "not_acked" },
  },
])
  test(fall, async () => {
    const { a, callId } = await mitAnruf();
    await rueckfragenAufZeileSetzen(callId, [BEANTWORTETE_RUECKFRAGE, rueckfrage]);

    await fristAblaufen(a, callId, { nachMs });

    assert.deepEqual((await zeileVon(callId)).consults, [BEANTWORTETE_RUECKFRAGE, erwartet]);
  });

test("Hat der Agent auf eine Frage vom Klingeln schon gewartet, wartet er auch über eine andere Instanz nicht noch einmal auf sie", async () => {
  const { a, callId } = await mitAnruf();
  await rueckfragenAufZeileSetzen(callId, [OFFENE_RUECKFRAGE]);
  await db.query(`UPDATE call SET el_bound_at = $2 WHERE id = $1`, [callId, BEANTWORTET_UM]);
  const b = await neueInstanz();

  assert.equal((await a.takeOpeningAnswerOrWait(callId)).waitFor, "c1", "beim ersten Mal wartet der Agent auf die offene Frage");
  assert.equal((await b.takeOpeningAnswerOrWait(callId)).waitFor, null, "beim zweiten Mal wartet er nicht mehr");
});

test("6759 K12: traegt die Zeile einen defekten Rueckfragen-Wert, bekommt der Aufrufer einen Fehler und der Wert wird nicht durch eine Liste ersetzt", async () => {
  const { a, callId } = await mitAnruf();
  const DEFEKT = {};
  await rueckfragenAufZeileSetzen(callId, DEFEKT);

  const fehler = await fehlerVon(() => a.emitConsult(callId, ["Passt Donnerstag?"]));

  assert.ok(fehler instanceof Error, "die Rueckfrage auf einem defekten Wert der Zeile scheitert mit einem Fehler an den Aufrufer");
  assert.deepEqual((await zeileVon(callId)).consults, DEFEKT, "der defekte Wert bleibt auf der Zeile und wird nicht still repariert");
});

test("6759 K19: das Suchprotokoll der Recherche liefert ohne Kennung des Anrufs dasselbe Ergebnis wie fuer einen unbekannten, wirft nicht und schreibt nichts", async (t) => {
  const { a } = await mitAnruf();
  const ohneKennung = undefined;
  const unbekannt = "call_gibt_es_nicht_6759";
  const ersteLaufnummer = 0;
  const ausgang = { ok: true, factCount: 1, dauerMs: 40 };
  await sperren(t, { sql: JEDES_SCHREIBEN_GESPERRT_SQL, funktion: "zeile_gesperrt" });

  assert.equal(await a.recordCallLookup(ohneKennung, "Futter fuer Bello"), null, "ohne Kennung wird keine Suche vermerkt und nichts wirft");
  assert.equal(await a.finishCallLookup(ohneKennung, ersteLaufnummer, ausgang), false, "ohne Kennung wird keine Suche abgeschlossen und nichts wirft");
  assert.equal(await a.recordCallLookup(unbekannt, "Futter fuer Bello"), null, "fuer einen unbekannten Anruf wird keine Suche vermerkt");
  assert.equal(await a.finishCallLookup(unbekannt, ersteLaufnummer, ausgang), false, "fuer einen unbekannten Anruf wird keine Suche abgeschlossen");
});

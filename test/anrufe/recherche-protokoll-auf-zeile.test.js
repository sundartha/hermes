import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_6759_recherche_kunde";
const ENDE = "2026-12-08T10:00:00.000Z";
const SUCHE_VON_A = "Oeffnungszeiten Tierarzt Bello";
const SUCHE_VON_B = "Futter fuer Bello";
const FEHLERTEXT_DER_DATENBANK = "recherche gesperrt 6759";
const UNBEKANNTE_LAUFNUMMER = 99;
const ERSTE_LAUFNUMMER = 0;
const ZWEITE_LAUFNUMMER = 1;
const GEFUNDENE_FAKTEN = 2;
const SUCHDAUER_MS = 812;
const AUSGANG = { ok: true, factCount: GEFUNDENE_FAKTEN, dauerMs: SUCHDAUER_MS };
const JEDES_SCHREIBEN_GESPERRT_SQL = `CREATE FUNCTION zeile_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION 'zeile geschrieben 6759'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER zeile_gesperrt BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION zeile_gesperrt()`;
const RECHERCHE_GESPERRT_SQL = `CREATE FUNCTION recherche_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION '${FEHLERTEXT_DER_DATENBANK}'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER recherche_gesperrt BEFORE UPDATE ON call FOR EACH ROW
  WHEN (NEW.status = 'active' AND NEW.lookup_log IS DISTINCT FROM OLD.lookup_log) EXECUTE FUNCTION recherche_gesperrt()`;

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
  const { rows } = await db.query(`SELECT status, lookup_log FROM call WHERE id = $1`, [callId]);
  return rows[0];
}

async function protokollAufZeileSetzen(callId, protokoll) {
  await setzeKontext(KUNDE);
  await db.query(`UPDATE call SET lookup_log = $2::jsonb WHERE id = $1`, [callId, JSON.stringify(protokoll)]);
}

const ohneFragezeit = (protokoll) =>
  Array.isArray(protokoll) ? protokoll.map((suche) => Object.fromEntries(Object.entries(suche).filter(([feld]) => feld !== "askedAt"))) : protokoll;

const offeneSuche = (seq, query) => ({ seq, query, dauerMs: null, ok: null, factCount: null });

async function fehlerVon(schreiben) {
  try {
    await schreiben();
    return null;
  } catch (fehler) {
    return fehler;
  }
}

test("6759 K1: eine Instanz ohne Kopie des Anrufs vermerkt die Suche fuer den Anruf von A, und sie steht danach auf der Zeile", async () => {
  const { callId } = await mitAnruf();
  const b = await neueInstanz();

  const laufnummer = await b.recordCallLookup(callId, SUCHE_VON_B);

  assert.equal(laufnummer, ERSTE_LAUFNUMMER, "B ohne Kopie vermerkt die erste Suche des Anrufs von A, statt ihn nicht zu finden");
  const protokoll = (await zeileVon(callId)).lookup_log;
  assert.deepEqual(ohneFragezeit(protokoll), [offeneSuche(ERSTE_LAUFNUMMER, SUCHE_VON_B)], "die Suche von B ohne Kopie steht auf der Zeile");
  assert.ok(protokoll[0].askedAt, "die Zeit der Suche steht auf der Zeile");
});

test("6759 K1: B hat den Anruf vorher gelesen, A vermerkt danach eine Suche, und die Suche von B zaehlt auf dem Stand der Zeile weiter", async () => {
  const { a, callId } = await mitAnruf();
  const b = await neueInstanz();
  await b.attachActiveCall(callId);
  assert.equal(await a.recordCallLookup(callId, SUCHE_VON_A), ERSTE_LAUFNUMMER);

  const laufnummer = await b.recordCallLookup(callId, SUCHE_VON_B);

  assert.equal(laufnummer, ZWEITE_LAUFNUMMER, "B vergibt die zweite Laufnummer auf der Suche von A, nicht auf seiner alten Kopie");
  assert.deepEqual(
    ohneFragezeit((await zeileVon(callId)).lookup_log),
    [offeneSuche(ERSTE_LAUFNUMMER, SUCHE_VON_A), offeneSuche(ZWEITE_LAUFNUMMER, SUCHE_VON_B)],
    "auf der Zeile stehen die Suche von A und danach die von B",
  );
});

test("10843: hat ein Anruf zwei Suchen und endet die zweite, bekommt nur sie ihr Ergebnis, auch von einer Instanz ohne Kopie des Anrufs", async () => {
  const { a, callId } = await mitAnruf();
  await a.recordCallLookup(callId, SUCHE_VON_A);
  await a.recordCallLookup(callId, SUCHE_VON_B);
  const b = await neueInstanz();

  const abgeschlossen = await b.finishCallLookup(callId, ZWEITE_LAUFNUMMER, AUSGANG);

  assert.equal(abgeschlossen, true, "B ohne Kopie findet die zweite Suche auf der Zeile und schliesst sie ab");
  assert.deepEqual(
    ohneFragezeit((await zeileVon(callId)).lookup_log),
    [offeneSuche(ERSTE_LAUFNUMMER, SUCHE_VON_A), { ...offeneSuche(ZWEITE_LAUFNUMMER, SUCHE_VON_B), ...AUSGANG }],
    "die zweite Suche traegt Ausgang, Fakten und Dauer, die erste ist weiter offen",
  );
});

test("6759 K1: eine unbekannte Laufnummer schliesst keine Suche ab und schreibt die Zeile nicht", async (t) => {
  const { a, callId } = await mitAnruf();
  await a.recordCallLookup(callId, SUCHE_VON_A);
  await sperren(t, { sql: JEDES_SCHREIBEN_GESPERRT_SQL, funktion: "zeile_gesperrt" });

  const abgeschlossen = await a.finishCallLookup(callId, UNBEKANNTE_LAUFNUMMER, AUSGANG);

  assert.equal(abgeschlossen, false, "zu einer unbekannten Laufnummer gibt es keine Suche, die enden koennte");
});

const ABGELEHNTE_SCHREIBER = [
  {
    name: "recordCallLookup",
    vorbereiten: async () => {},
    schreibe: (store, callId) => store.recordCallLookup(callId, SUCHE_VON_A),
  },
  {
    name: "finishCallLookup",
    vorbereiten: (store, callId) => store.recordCallLookup(callId, SUCHE_VON_A),
    schreibe: (store, callId) => store.finishCallLookup(callId, ERSTE_LAUFNUMMER, AUSGANG),
  },
];

for (const { name, vorbereiten, schreibe } of ABGELEHNTE_SCHREIBER) {
  test(`6759 K6: ${name}: lehnt die Datenbank das Schreiben ab, bekommt der Aufrufer den Fehler, die Zeile bleibt, und der Anruf endet trotzdem`, async (t) => {
    const { a, callId } = await mitAnruf();
    await vorbereiten(a, callId);
    const vorher = (await zeileVon(callId)).lookup_log;
    await sperren(t, { sql: RECHERCHE_GESPERRT_SQL, funktion: "recherche_gesperrt" });

    const fehler = await fehlerVon(() => schreibe(a, callId));

    assert.match(String(fehler?.message), new RegExp(FEHLERTEXT_DER_DATENBANK), `${name} meldet die Ablehnung der Datenbank an den Aufrufer`);
    assert.deepEqual((await zeileVon(callId)).lookup_log, vorher, `nach dem abgelehnten ${name} ist das Suchprotokoll auf der Zeile unveraendert`);
    await a.setCallEndedAt(callId, "completed", ENDE);
    assert.equal((await zeileVon(callId)).status, "completed", `nach dem abgelehnten ${name} endet der Anruf trotzdem`);
  });
}

test("6759 K12: traegt die Zeile ein defektes Suchprotokoll, bekommt der Aufrufer einen Fehler und der Wert wird nicht durch eine Liste ersetzt", async () => {
  const { a, callId } = await mitAnruf();
  const DEFEKT = {};
  await protokollAufZeileSetzen(callId, DEFEKT);

  const fehler = await fehlerVon(() => a.recordCallLookup(callId, SUCHE_VON_A));

  assert.ok(fehler instanceof Error, "die Suche auf einem defekten Protokoll der Zeile scheitert mit einem Fehler an den Aufrufer");
  assert.deepEqual((await zeileVon(callId)).lookup_log, DEFEKT, "das defekte Protokoll bleibt auf der Zeile und wird nicht still repariert");
});

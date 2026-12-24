import { test, mock } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { makePgTestStore, makePgStore } from "../pg-helpers.js";
import { echteDatenbank } from "../gemeinsam/echtes-postgres.js";

const ZEITGRENZE_MS = 120_000;
const SUMME_SQL = "SELECT kostenstelle_zeichen FROM platform_tts_usage";
const BUCHUNGEN_JE_INSTANZ = 20;
const ZEICHEN_JE_BUCHUNG = 10;
const ZEICHEN_BEIDER_INSTANZEN = 400;

const summen = async (db) => (await db.query(SUMME_SQL)).rows.map((zeile) => Number(zeile.kostenstelle_zeichen));

async function zweiInstanzen() {
  const { store: a, runner, db } = await makePgTestStore();
  const b = makePgStore(runner);
  await b.init();
  return { a, b, db, runner };
}

test("Zeichen von Instanz A und Instanz B addieren sich in der Kostenstelle", async () => {
  const { a, b, db } = await zweiInstanzen();
  await a.recordTtsCharacters(100);
  await b.recordTtsCharacters(50);
  await a.recordTtsCharacters(25);
  assert.deepEqual(await summen(db), [175]);
});

test("Das Speichern anderer Daten durch Instanz A setzt die Zeichen von Instanz B nicht zurueck", async () => {
  const { a, b, db } = await zweiInstanzen();
  await b.recordTtsCharacters(77);
  await a.save();
  await a.drainFlushes();
  assert.deepEqual(await summen(db), [77]);
});

async function instanzMitEigenemPool(t, adresse) {
  const pool = new pg.Pool({ connectionString: adresse });
  pool.on("error", () => {});
  t.after(() => pool.end());
  const store = makePgStore({
    withClient: async (arbeit) => {
      const client = await pool.connect();
      try {
        return await arbeit({ query: (text, werte) => client.query(text, werte), exec: (text) => client.query(text) });
      } finally {
        client.release();
      }
    },
  });
  await store.init();
  await store.drainFlushes();
  return store;
}

const vielfachBuchen = (store) =>
  Array.from({ length: BUCHUNGEN_JE_INSTANZ }, () => store.recordTtsCharacters(ZEICHEN_JE_BUCHUNG));

for (const { lage, vorher } of [
  { lage: "ohne vorhandene Zeile", vorher: 0 },
  { lage: "auf einem Bestand von 1.000 Zeichen", vorher: 1_000 },
]) {
  test(`Buchen zwei Instanzen gleichzeitig je 20-mal 10 Zeichen ${lage}, steigt die Kostenstelle um genau 400`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const datenbank = await echteDatenbank(t);
    if (!datenbank) return;
    const a = await instanzMitEigenemPool(t, datenbank.adresse);
    const b = await instanzMitEigenemPool(t, datenbank.adresse);
    const db = await datenbank.verbinden();
    db.on("error", () => {});
    if (vorher) await db.query("INSERT INTO platform_tts_usage (id, kostenstelle_zeichen) VALUES (1, $1)", [vorher]);

    await Promise.all([...vielfachBuchen(a), ...vielfachBuchen(b)]);

    assert.deepEqual(await summen(db), [vorher + ZEICHEN_BEIDER_INSTANZEN], "kein gesprochenes Zeichen geht verloren oder zaehlt doppelt");
  });
}

test("Ein Fehler beim Buchen wird gemeldet und an den Aufrufer weitergegeben", async () => {
  const { runner } = await zweiInstanzen();
  const store = makePgStore({
    withClient: (arbeit) =>
      runner.withClient((client) =>
        arbeit({
          ...client,
          query: (text, parameter) =>
            text.includes("platform_tts_usage")
              ? Promise.reject(new Error("Tabelle weg"))
              : client.query(text, parameter),
        }),
      ),
  });
  await store.init();
  const meldungen = [];
  mock.method(console, "error", (...teile) => meldungen.push(teile.join(" ")));
  await assert.rejects(store.recordTtsCharacters(10), /Tabelle weg/);
  assert.ok(meldungen.includes("[pg] tts-zaehler fehlgeschlagen: Tabelle weg"));
});

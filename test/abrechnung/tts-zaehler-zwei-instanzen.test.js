import { test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { ladeSprachdienste } from "../../src/elevenlabs/registry.ts";
import { makePgTestStore, makePgStore } from "../pg-helpers.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { echteDatenbank } from "../gemeinsam/postgres-datenbank.js";

const { macheZeichenzaehler } = await ladeSprachdienste();

const ZEITGRENZE_MS = 120_000;
const SUMME_SQL = "SELECT kostenstelle_zeichen FROM platform_tts_usage";
const BUCHUNGEN_JE_INSTANZ = 20;
const ZEICHEN_JE_BUCHUNG = 10;
const ZEICHEN_BEIDER_INSTANZEN = 400;

const zaehlerVon = (store) => macheZeichenzaehler({ schreibend: store.schreibVerbindung });

const summen = async (db) => (await db.query(SUMME_SQL)).rows.map((zeile) => Number(zeile.kostenstelle_zeichen));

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
  return zaehlerVon(store);
}

const vielfachBuchen = (zaehler) =>
  Array.from({ length: BUCHUNGEN_JE_INSTANZ }, () => zaehler.buchen(ZEICHEN_JE_BUCHUNG));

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

test("Lassen sich gesprochene Zeichen nicht buchen, bekommt der Aufrufer den Fehler", async (t) => {
  t.mock.method(console, "error", () => {});
  const { store, db } = await makePgTestStore();
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "platform_tts_usage", bei: "INSERT" });

  await assert.rejects(zaehlerVon(store).buchen(10), { message: stoerung.meldung });
  await stoerung.beheben();
});

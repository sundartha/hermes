import { test } from "node:test";
import assert from "node:assert/strict";

import { echteDatenbank } from "../gemeinsam/postgres-datenbank.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { warteBis } from "../pg-helpers.js";
import { gleichzeitigZugestellt } from "./gleichzeitig-zugestellt.js";

const ZEITGRENZE = { timeout: 30_000 };
const ABFRAGEN_VOR_DEM_SCHREIBEN = 50;
const EIGENE_SPERREN_SQL = "LOCK TABLE eigene IN EXCLUSIVE MODE";
const IN_EIGENE_SCHREIBEN_SQL = "INSERT INTO eigene VALUES (1)";
const WARTET_SQL = "SELECT cardinality(pg_blocking_pids($1)) > 0 AS wartet";

async function eineFremdeSitzungWartet(t, db) {
  const [halter, wartender] = [await db.verbinden(), await db.verbinden()];
  await halter.query("BEGIN");
  await halter.query("LOCK TABLE fremde IN EXCLUSIVE MODE");
  const wartet = wartender.query("INSERT INTO fremde VALUES (1)");
  const sperren = await sperrAenderungen(t, db.adresse);
  await warteBis(t, { quellen: [sperren] }, async () => (await sperren.wartendeHinter(halter.processID)).length === 1);
  return async () => {
    await halter.query("COMMIT");
    await wartet;
  };
}

test("Wartet eine fremde Sitzung auf eine andere Sperre, startet die zweite Anfrage trotzdem erst, wenn die erste hinter der eigenen Sperre wartet", ZEITGRENZE, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const [erste, zweite] = [await db.verbinden(), await db.verbinden()];
  await erste.query("CREATE TABLE eigene (wert int); CREATE TABLE fremde (wert int)");
  const fremdeFreigeben = await eineFremdeSitzungWartet(t, db);

  const [, ersteWartete] = await gleichzeitigZugestellt(t, { adresse: db.adresse, sperre: EIGENE_SPERREN_SQL }, [
    async () => {
      for (let nr = 0; nr < ABFRAGEN_VOR_DEM_SCHREIBEN; nr += 1) await erste.query("SELECT 1");
      await erste.query(IN_EIGENE_SCHREIBEN_SQL);
    },
    async () => {
      const { rows } = await zweite.query(WARTET_SQL, [erste.processID]);
      return rows[0].wartet;
    },
  ]);
  await fremdeFreigeben();

  assert.equal(ersteWartete, true, "die erste Anfrage wartet hinter der eigenen Sperre, wenn die zweite startet");
});

test("Wartet die zweite Anfrage auf die erste und die erste auf die eigene Sperre, startet die dritte, bevor die Sperre fällt", ZEITGRENZE, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const [erste, zweite] = [await db.verbinden(), await db.verbinden()];
  await erste.query("CREATE TABLE eigene (wert int); CREATE TABLE andere (wert int)");
  const beantwortet = [];

  await gleichzeitigZugestellt(t, { adresse: db.adresse, sperre: EIGENE_SPERREN_SQL }, [
    async () => {
      await erste.query("BEGIN");
      await erste.query("LOCK TABLE andere IN ACCESS EXCLUSIVE MODE");
      await erste.query(IN_EIGENE_SCHREIBEN_SQL);
      await erste.query("COMMIT");
      beantwortet.push("erste");
    },
    async () => {
      await zweite.query("SELECT wert FROM andere");
      beantwortet.push("zweite");
    },
    async () => {
      beantwortet.push("dritte");
    },
  ]);

  assert.equal(beantwortet[0], "dritte", `Reihenfolge der Antworten: ${beantwortet.join(", ")}`);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";
import { PRICES, tokensOf } from "../_prices.js";

const EINGABE_GROSS = 650_000;
const EINGABE_KLEIN = 1_000;
const TOKENS = tokensOf(EINGABE_GROSS, 0);
const KLEIN = tokensOf(EINGABE_KLEIN, 0);
const NUTZUNG_ZEILE = "SELECT input_tokens FROM usage WHERE tenant_id = $1";

async function zweiteInstanz(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function zeile(db) {
  return (await db.query(NUTZUNG_ZEILE, [BOOTSTRAP_TENANT_ID])).rows[0];
}

test("Nutzung direkt: ein neuer Mandant bekommt seine Nutzungszeile erst mit der ersten Buchung, und zwar genau eine", async () => {
  const { db, runner } = await makePgTestStore();
  await legeMandantAn(db, "t_nutzung_neu");
  const a = await zweiteInstanz(runner);
  const zeilenVon = async () => (await db.query("SELECT input_tokens FROM usage WHERE tenant_id = $1", ["t_nutzung_neu"])).rows;

  assert.deepEqual(await zeilenVon(), [], "der Start legt keine Nutzungszeile an");
  assert.equal((await a.usageOf("t_nutzung_neu")).inputTokens, 0, "ohne Zeile liest der Mandant eine leere Nutzung");

  await a.trackUsage("t_nutzung_neu", TOKENS, PRICES);
  await a.trackUsage("t_nutzung_neu", KLEIN, PRICES);

  const zeilen = await zeilenVon();
  assert.equal(zeilen.length, 1, "zwei Buchungen nacheinander ergeben genau eine Zeile");
  assert.equal(Number(zeilen[0].input_tokens), EINGABE_GROSS + EINGABE_KLEIN);
});

test("Nutzung direkt: ist die Datenbank fuer das Schreiben nicht erreichbar, lehnt der Speicher die Buchung ab, und die naechste zaehlt", async () => {
  const { db, runner } = await makePgTestStore();
  let verbleibend = 0;
  const a = await zweiteInstanz({
    withClient: (fn) => {
      if (verbleibend > 0) {
        verbleibend -= 1;
        return Promise.reject(new Error("Leitung weg"));
      }
      return runner.withClient(fn);
    },
  });

  verbleibend = 1;
  await assert.rejects(a.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS, PRICES), /Leitung weg/);

  await a.trackUsage(BOOTSTRAP_TENANT_ID, KLEIN, PRICES);
  assert.equal(Number((await zeile(db)).input_tokens), EINGABE_KLEIN);
});

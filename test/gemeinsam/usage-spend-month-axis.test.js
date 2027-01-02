import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { applySchema } from "../../src/db/migrate.ts";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { jetztDatum, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { PRICES, tokensOf } from "../_prices.js";

const TENANT_A = "tenant_a";
const VORMONAT = "2020-01";
const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";

const TOKENS_60_CENT = tokensOf(650_000, 0);

const TOKENS_SUBCENT = tokensOf(1_000, 0);

const laufenderMonat = () => jetztDatum().toISOString().slice(0, "YYYY-MM".length);

async function speicherMitKunde() {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, TENANT_A);
  return { store, db };
}

async function setzeMonat(db, monat) {
  await db.query(MANDANT_SETZEN, [TENANT_A]);
  await db.query(`UPDATE usage SET spend_month_key = $2 WHERE tenant_id = $1`, [TENANT_A, monat]);
}

test("200 KI-Turns zu 0,093 Cent, der Monat wechselt nach der Hälfte: kein Cent geht verloren, der Monatszähler beginnt neu und zählt im laufenden Monat 9 Cent", async () => {
  steuereTestUhr({ art: "anhalten" });
  const { store, db } = await speicherMitKunde();
  for (let i = 0; i < 100; i += 1) await store.trackUsage(TENANT_A, TOKENS_SUBCENT, PRICES);
  await setzeMonat(db, VORMONAT);
  for (let i = 0; i < 100; i += 1) await store.trackUsage(TENANT_A, TOKENS_SUBCENT, PRICES);

  const { costCents, costMicroCentsRem, spendMonthKey, spendMonthCostCents } = await store.usageOf(TENANT_A);

  assert.deepEqual(
    { costCents, costMicroCentsRem, spendMonthKey, spendMonthCostCents },
    { costCents: 18, costMicroCentsRem: 600_000, spendMonthKey: laufenderMonat(), spendMonthCostCents: 9 },
    "zusammen 18,6 Cent",
  );
});

test("Ein Kunde ohne gebuchten Verbrauch hat überall 0 und noch keinen Monat", async () => {
  const { store } = await makePgTestStore();
  assert.deepEqual(await store.usageOf("tenant_ohne_verbrauch"), {
    inputTokens: 0,
    outputTokens: 0,
    costCents: 0,
    costMicroCentsRem: 0,
    ttsCharacters: 0,
    calls: 0,
    spendMonthKey: null,
    spendMonthCostCents: 0,
  });
});

test("(o) Migrations-Idempotenz: zweiter applySchema()-Lauf wirft nicht, Spaltenzahl+Bestand unveraendert", async () => {
  const { store, db } = await makePgTestStore();
  await store.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS_60_CENT, PRICES);

  const CUSTOM_VALUE = 4242;
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
  await db.query(`UPDATE usage SET spend_month_cost_cents = $1 WHERE tenant_id = $2`, [
    CUSTOM_VALUE,
    BOOTSTRAP_TENANT_ID,
  ]);

  const columnCount = async () =>
    (
      await db.query(
        `SELECT count(*)::int AS n FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'usage'`,
      )
    ).rows[0].n;
  const before = await columnCount();

  await applySchema(db);

  const after = await columnCount();
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
  const row = (
    await db.query(`SELECT spend_month_cost_cents FROM usage WHERE tenant_id = $1`, [BOOTSTRAP_TENANT_ID])
  ).rows[0];

  assert.equal(after, before, "Spaltenanzahl bleibt nach dem zweiten Schema-Lauf unveraendert");
  assert.equal(Number(row.spend_month_cost_cents), CUSTOM_VALUE, "DEFAULT 0 ueberschreibt den Bestand nicht");
});

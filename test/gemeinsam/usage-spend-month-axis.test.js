import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyUsage } from "../../src/store/eingang.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { MICRO_CENTS_PER_CENT } from "../../src/begriffe/abrechnung.ts";
import { makePgStore } from "../../src/store/pg.js";
import { applySchema } from "../../src/db/migrate.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { jetztDatum } from "../../src/utils/zeitquelle.ts";
import { PRICES, tokensOf } from "../_prices.js";

const TENANT_A = "tenant_a";
const VORMONAT = "2020-01";
const ZUKUNFTSMONAT = "2999-12";
const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";

const TOKENS_60_CENT = tokensOf(650_000, 0);
const CENT_TRANSFER = 60;
const REMAINDER_AFTER_TRANSFER = 450_000;

const TOKENS_SUBCENT = tokensOf(1_000, 0);
const MICRO_PER_SUBCENT_TURN = 93_000;

const laufenderMonat = () => jetztDatum().toISOString().slice(0, "YYYY-MM".length);

async function speicherMitKunde(bestand = null) {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, TENANT_A);
  if (bestand) {
    await db.query(
      `INSERT INTO usage (tenant_id, cost_eur, spend_month_key, spend_month_cost_cents) VALUES ($1, $2, $3, $4)`,
      [TENANT_A, bestand.costCents / 100, bestand.spendMonthKey, bestand.spendMonthCostCents],
    );
  }
  return { store, db };
}

async function setzeMonat(db, monat) {
  await db.query(MANDANT_SETZEN, [TENANT_A]);
  await db.query(`UPDATE usage SET spend_month_key = $2 WHERE tenant_id = $1`, [TENANT_A, monat]);
}

async function reopen(db) {
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return store;
}

test("(a) trackUsage: Monatswechsel verwirft den alten Monats-Zaehler, costCents bleibt additive Lebenszeit-Summe", async () => {
  const { store } = await speicherMitKunde({ costCents: 1000, spendMonthKey: VORMONAT, spendMonthCostCents: 500 });
  await store.trackUsage(TENANT_A, TOKENS_60_CENT, PRICES);
  const usage = await store.usageOf(TENANT_A);
  assert.equal(usage.costCents, 1000 + CENT_TRANSFER, "Lebenszeit-Zaehler bleibt additiv (1000+60)");
  assert.equal(usage.spendMonthCostCents, CENT_TRANSFER, "neuer Monat startet frisch - der alte Wert (500) zaehlt NICHT mit");
  assert.equal(usage.spendMonthKey, laufenderMonat());
});

test("(c/d) MONOTONIE: ein gespeicherter spaeterer Monat wird nicht auf den laufenden zurueckgestempelt", async () => {
  const { store } = await speicherMitKunde({ costCents: 700, spendMonthKey: ZUKUNFTSMONAT, spendMonthCostCents: 700 });
  await store.addResearchFeeCostCents(TENANT_A, 50);
  const usage = await store.usageOf(TENANT_A);
  assert.equal(usage.spendMonthCostCents, 750, "akkumuliert weiter auf dem autoritativen (spaeteren) Schluessel");
  assert.equal(usage.spendMonthKey, ZUKUNFTSMONAT, "kein Rueckwaerts-Stempel auf den laufenden Monat");
});

test("(e1) kein Cent geht ueber die Monatsgrenze verloren (200 Sub-Cent-Turns, Monatswechsel mittendrin)", async () => {
  const { store, db } = await speicherMitKunde();
  const TURNS_PER_MONTH = 100;
  for (let i = 0; i < TURNS_PER_MONTH; i++) await store.trackUsage(TENANT_A, TOKENS_SUBCENT, PRICES);
  await setzeMonat(db, VORMONAT);
  for (let i = 0; i < TURNS_PER_MONTH; i++) await store.trackUsage(TENANT_A, TOKENS_SUBCENT, PRICES);
  const usage = await store.usageOf(TENANT_A);
  const expectedTotalMicro = MICRO_PER_SUBCENT_TURN * TURNS_PER_MONTH * 2;
  const actualTotalMicro = usage.costCents * MICRO_CENTS_PER_CENT + usage.costMicroCentsRem;
  assert.equal(actualTotalMicro, expectedTotalMicro, "Summe in Mikro-Cents ist EXAKT - kein verlorener Cent am Monatswechsel");
});

test("(e2) costMicroCentsRem ueberlebt den Monatswechsel unveraendert (kein Reset beim Uebertritt)", async () => {
  const { store, db } = await speicherMitKunde();
  await store.trackUsage(TENANT_A, TOKENS_SUBCENT, PRICES);
  const remBefore = (await store.usageOf(TENANT_A)).costMicroCentsRem;
  assert.equal(remBefore, MICRO_PER_SUBCENT_TURN);

  await setzeMonat(db, VORMONAT);
  await store.trackUsage(TENANT_A, TOKENS_SUBCENT, PRICES);
  const remAfter = (await store.usageOf(TENANT_A)).costMicroCentsRem;
  assert.equal(
    remAfter,
    (remBefore + MICRO_PER_SUBCENT_TURN) % MICRO_CENTS_PER_CENT,
    "reine Modulo-Arithmetik - kein Sonderfall/Reset beim Monatswechsel",
  );
  assert.notEqual(remAfter, 0, "beweist: der Monatswechsel setzt den Sub-Cent-Rest NICHT auf 0 zurueck");
});

test("(f) emptyUsage() traegt die neuen Felder mit dem inerten Default (null/0)", () => {
  const bucket = emptyUsage();
  assert.equal(bucket.spendMonthKey, null);
  assert.equal(bucket.spendMonthCostCents, 0);
});

test("(g) Rundlauf: spendMonthKey/spendMonthCostCents und der Sub-Cent-Rest stehen in der Datenbank und ueberleben Reload", async () => {
  const { store, db } = await makePgTestStore();
  await store.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS_60_CENT, PRICES);
  const before = await store.usageOf(BOOTSTRAP_TENANT_ID);
  assert.match(before.spendMonthKey, /^\d{4}-\d{2}$/, "erste Buchung stempelt den laufenden Kalendermonat");
  assert.equal(before.spendMonthCostCents, CENT_TRANSFER);
  assert.equal(before.costMicroCentsRem, REMAINDER_AFTER_TRANSFER, "der Bucket traegt den Sub-Cent-Rest");

  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
  const [rawBucket] = (await db.query("SELECT * FROM usage WHERE tenant_id = $1", [BOOTSTRAP_TENANT_ID])).rows;
  assert.equal(Number(rawBucket.cost_micro_cents_rem), REMAINDER_AFTER_TRANSFER, "der Sub-Cent-Rest steht in der Datenbank, damit jede Instanz mit ihm weiterrechnet");
  assert.equal(Number(rawBucket.spend_month_cost_cents), CENT_TRANSFER, "die Monatsachse steht in der Datenbank");

  const reloaded = await (await reopen(db)).usageOf(BOOTSTRAP_TENANT_ID);
  assert.equal(reloaded.spendMonthKey, before.spendMonthKey);
  assert.equal(reloaded.spendMonthCostCents, CENT_TRANSFER);
  assert.equal(reloaded.costMicroCentsRem, REMAINDER_AFTER_TRANSFER, "der Sub-Cent-Rest ueberlebt den Reload");
});

test("(i) pg-Rundlauf (Testdatenbank): trackUsage -> save -> reopen -> Schluessel+Cents hydriert", async () => {
  const { store, db } = await makePgTestStore();
  await store.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS_60_CENT, PRICES);
  const reopened = await reopen(db);
  const usage = await reopened.usageOf(BOOTSTRAP_TENANT_ID);
  assert.match(usage.spendMonthKey, /^\d{4}-\d{2}$/);
  assert.equal(usage.costCents, CENT_TRANSFER);
  assert.equal(usage.spendMonthCostCents, CENT_TRANSFER, "erste Buchung im frischen Monat: Zaehler == Lebenszeit-Betrag");
});

test("(j) pg-Bestandszeile (Seed-Insert nur tenant_id, s. db/migrate.js seedDefaults) hydriert null/0", async () => {
  const { store } = await makePgTestStore();
  const usage = await store.usageOf(BOOTSTRAP_TENANT_ID);
  assert.equal(usage.spendMonthKey, null);
  assert.equal(usage.spendMonthCostCents, 0);
});

test("(l) Suchgebuehr plus Turn: die Bestands-Felder bleiben bit-identisch zum Bestand", async () => {
  const { store } = await speicherMitKunde();
  await store.addResearchFeeCostCents(TENANT_A, 100);
  await store.trackUsage(TENANT_A, TOKENS_60_CENT, PRICES);
  const usage = await store.usageOf(TENANT_A);
  assert.equal(usage.costCents, 100 + CENT_TRANSFER, "100 (Suchgebuehr) + 60 (Cent-Uebertrag) - Preisformel bit-identisch zum Bestand");
  assert.equal(usage.costMicroCentsRem, REMAINDER_AFTER_TRANSFER, "Sub-Cent-Rest bit-identisch zum Bestand");
  assert.equal(usage.inputTokens, 650_000);
  assert.equal(usage.spendMonthKey, laufenderMonat());
  assert.equal(usage.spendMonthCostCents, 100 + CENT_TRANSFER, "beide Buchungen zaehlen im laufenden Monat");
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

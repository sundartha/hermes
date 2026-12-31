import assert from "node:assert/strict";
import { test } from "node:test";

import { bisDatenbankRuhig, legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";
import { PRICES, tokensOf } from "../_prices.js";

const KI_PREISE = Object.freeze({ ...PRICES, usdToEur: 1 });
const TOKENS_JE_CENT = 10_000;
const SPAETER_MONAT = "2099-12";
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";
const ZEILE_SQL = `SELECT cost_eur::text AS kosten, calls, spend_month_key AS monat, spend_month_cost_cents::text AS monat_cent
  FROM usage WHERE tenant_id = $1`;

const { db, runner, store } = await makePgTestStore();

async function sql({ tenantId, text, parameter }) {
  await db.query(MANDANT_SETZEN_SQL, [tenantId]);
  return db.query(text, parameter);
}

const nutzung = (speicher, tenantId) => speicher.usageOf(tenantId);

let anrufe = 0;

async function neuerAnruf(speicher, tenantId) {
  anrufe += 1;
  const call = speicher.createCall({ direction: "outbound", from: "+4930555000001", to: `+49151123000${String(anrufe).padStart(2, "0")}`, goal: "Termin", tenantId, provider: "telnyx" });
  await speicher.persistCall(call.id);
  await bisDatenbankRuhig(runner);
}

const zeile = async (tenantId) => (await sql({ tenantId, text: ZEILE_SQL, parameter: [tenantId] })).rows[0];

const setzeZeile = (tenantId, felder) => {
  const namen = Object.keys(felder);
  const zuweisungen = namen.map((name, i) => `${name} = $${i + 2}`).join(", ");
  return sql({ tenantId, text: `UPDATE usage SET ${zuweisungen} WHERE tenant_id = $1`, parameter: [tenantId, ...Object.values(felder)] });
};

async function neuerMandant(name, felder = {}) {
  const tenantId = `tenant_${name}`;
  await legeMandantAn(store, tenantId);
  await sql({ tenantId, text: "INSERT INTO usage (tenant_id) VALUES ($1)", parameter: [tenantId] });
  if (Object.keys(felder).length) await setzeZeile(tenantId, felder);
  return tenantId;
}

async function neueInstanz() {
  const speicher = makePgStore(runner);
  await speicher.init();
  return speicher;
}

const protokollStumm = (t) => t.mock.method(console, "error", () => {});

async function assertGesperrt(speicher, tenantId, was) {
  const cent = (await nutzung(speicher, tenantId)).costCents;
  assert.ok(!(Number.isInteger(cent) && cent >= 0), `${was}: der Verbrauch muss unlesbar sein, ist ${cent}`);
}

async function geladen(t, name, felder) {
  const tenantId = await neuerMandant(name, felder);
  protokollStumm(t);
  const speicher = await neueInstanz();
  return { tenantId, speicher };
}

for (const { roh, cent } of [
  { roh: "-5", cent: NaN },
  { roh: "-0.005", cent: NaN },
  { roh: "-0.004", cent: NaN },
  { roh: "-0.001", cent: NaN },
  { roh: "NaN", cent: NaN },
  { roh: "Infinity", cent: NaN },
  { roh: "-Infinity", cent: NaN },
  { roh: "0", cent: 0 },
  { roh: "0.004", cent: 0 },
  { roh: "0.006", cent: 1 },
]) {
  test(`Steht als Verbrauch ${roh} € in der Datenbank, rechnet Hermes mit ${cent} Cent (NaN: unlesbar, der Kunde ist gesperrt)`, async (t) => {
    protokollStumm(t);
    const tenantId = await neuerMandant(`gespeichert_${roh}`, { cost_eur: roh });
    assert.equal((await nutzung(store, tenantId)).costCents, cent);
  });
}

test("Ohne Neustart: wird der Verbrauch nach dem Start auf -0,01 gesetzt, sperrt die laufende Instanz und eine zweite, die die Zeile nie geschrieben hat", async (t) => {
  const tenantId = await neuerMandant("ohne_neustart");
  await store.addResearchFeeCostCents(tenantId, 40);
  const zweite = await neueInstanz();
  assert.equal((await nutzung(zweite, tenantId)).costCents, 40);
  await setzeZeile(tenantId, { cost_eur: "-0.01" });
  protokollStumm(t);
  for (const [name, speicher] of [["schreibende Instanz", store], ["zweite Instanz", zweite]]) {
    await assertGesperrt(speicher, tenantId, name);
  }
});

test("Gesperrt geladen: KI-Kosten von 6 Euro und eine Suchgebühr machen den Verbrauch nicht wieder lesbar", async (t) => {
  const { tenantId, speicher } = await geladen(t, "bleibt_gesperrt", { cost_eur: "-0.004" });
  await speicher.trackUsage(tenantId, tokensOf(600 * TOKENS_JE_CENT), KI_PREISE);
  await assertGesperrt(speicher, tenantId, "nach KI-Kosten");
  await speicher.addResearchFeeCostCents(tenantId, 25);
  await assertGesperrt(speicher, tenantId, "nach der Suchgebühr");
});

test("Buchen fuer zwei Mandanten: B wird gebucht und normal geprüft, bei A bleibt cost_eur -5 und calls ist gezaehlt", async (t) => {
  const kaputt = await neuerMandant("zwei_kaputt", { cost_eur: "-5" });
  const gueltig = await neuerMandant("zwei_gueltig");
  protokollStumm(t);
  const speicher = await neueInstanz();
  await neuerAnruf(speicher, kaputt);
  await speicher.addResearchFeeCostCents(gueltig, 30);
  await neuerAnruf(speicher, gueltig);
  await neuerAnruf(speicher, gueltig);
  const a = await zeile(kaputt);
  const b = await zeile(gueltig);
  assert.deepEqual([Number(a.kosten), a.calls], [-5, 1], "A: cost_eur unverändert, calls gespeichert");
  assert.deepEqual([Number(b.kosten), b.calls], [0.3, 2], "B wird gespeichert");
  assert.equal((await nutzung(speicher, gueltig)).costCents, 30, "B wird normal geprüft");
});

for (const roh of ["-5", "NaN"]) {
  test(`Wird ein unlesbarer Verbrauch (${roh}) auf 0,40 € repariert, zählt Hermes ab dort weiter, und die 30 Cent aus der Sperre bleiben im Monat`, async (t) => {
    const { tenantId, speicher } = await geladen(t, `reparatur_${roh}`, { cost_eur: "0.20", spend_month_key: SPAETER_MONAT, spend_month_cost_cents: 20 });
    await setzeZeile(tenantId, { cost_eur: roh });
    await assertGesperrt(speicher, tenantId, "nach dem Setzen in der Datenbank");
    await speicher.trackUsage(tenantId, tokensOf(30 * TOKENS_JE_CENT), KI_PREISE);
    assert.equal((await zeile(tenantId)).kosten, roh, "während der Sperre bleibt cost_eur stehen");

    await setzeZeile(tenantId, { cost_eur: "0.40" });

    assert.equal((await nutzung(speicher, tenantId)).costCents, 40, "Gesamtstand ist genau der reparierte Wert");
    const repariert = await zeile(tenantId);
    assert.deepEqual([repariert.monat, Number(repariert.monat_cent)], [SPAETER_MONAT, 50], "die 30 Cent der Sperre zählen im Monat weiter");
    await speicher.addResearchFeeCostCents(tenantId, 5);
    assert.equal(Number((await zeile(tenantId)).kosten), 0.45, "nur neue Kosten kommen hinzu");
  });
}

import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, bisDatenbankRuhig, legeMandantAn, makePgStore, makePgTestStore, nutzungAuffrischenVon } from "../pg-helpers.js";
import { PRICES, tokensOf } from "../_prices.js";

const MANDANT = BOOTSTRAP_TENANT_ID;
const ANDERER_MANDANT = "tenant_gueltig";
const KI_PREISE = Object.freeze({ ...PRICES, usdToEur: 1 });
const TOKENS_JE_CENT = 10_000;
const SPAETER_MONAT = "2099-12";
const ZEITRAUM_ALT = "2026-06-01T00:00:00.000Z";
const KAPUTTE_WERTE = ["-5", "-0.004", "-0.001", "-0.005", "NaN", "Infinity", "-Infinity"];
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";
const ZEILE_SQL = `SELECT cost_eur::text AS kosten, calls, spend_month_key AS monat, spend_month_cost_cents::text AS monat_cent,
  budget_period_key AS zeitraum, budget_period_baseline_cents::text AS anker FROM usage WHERE tenant_id = $1`;

async function sql(db, { tenantId, text, parameter }) {
  await db.query(MANDANT_SETZEN_SQL, [tenantId]);
  return db.query(text, parameter);
}

const nutzung = (speicher, tenantId = MANDANT) => speicher.usageOf(tenantId);

async function neuerAnruf(speicher, runner, tenantId = MANDANT) {
  const call = speicher.createCall({ direction: "outbound", from: "+4930555000001", to: "+4915112300001", goal: "Termin", tenantId, provider: "telnyx" });
  await speicher.persistCall(call.id);
  await bisDatenbankRuhig(runner);
}

const zeile = async (db, tenantId = MANDANT) => (await sql(db, { tenantId, text: ZEILE_SQL, parameter: [tenantId] })).rows[0];

const setzeZeile = (db, felder, tenantId = MANDANT) => {
  const namen = Object.keys(felder);
  const zuweisungen = namen.map((name, i) => `${name} = $${i + 2}`).join(", ");
  return sql(db, { tenantId, text: `UPDATE usage SET ${zuweisungen} WHERE tenant_id = $1`, parameter: [tenantId, ...Object.values(felder)] });
};

async function neueInstanz(runner) {
  const speicher = makePgStore(runner);
  await speicher.init();
  return speicher;
}

function protokoll(t) {
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile.map(String).join(" ")));
  return { zeilen, text: () => zeilen.join("\n"), leeren: () => zeilen.splice(0) };
}

const korruptZeilen = (zeilen, tenantId, roh) =>
  zeilen.filter((z) => z.includes("grund=usage_korrupt") && z.includes(tenantId) && (roh === undefined || z.includes(roh)));

const korruptZeile = (zeilen, tenantId, roh) => korruptZeilen(zeilen, tenantId, roh)[0];

const ankerMeldung = (zeilen, tenantId) => zeilen.find((z) => z.includes("grund=usage_anker_ueber_stand") && z.includes(tenantId));

async function assertGesperrt(speicher, was, tenantId = MANDANT) {
  const cent = (await nutzung(speicher, tenantId)).costCents;
  assert.ok(!(Number.isInteger(cent) && cent >= 0), `${was}: der Verbrauch muss unlesbar sein, ist ${cent}`);
}

async function gesperrtGeladen(t, roh, zusatz = {}) {
  const { db, runner } = await makePgTestStore();
  await setzeZeile(db, { cost_eur: roh, ...zusatz });
  const log = protokoll(t);
  const speicher = await neueInstanz(runner);
  return { db, runner, speicher, log };
}

for (const roh of KAPUTTE_WERTE) {
  test(`Laden: gespeicherter Verbrauch ${roh} sperrt den Mandanten und steht mit Mandant und Rohwert im Log`, async (t) => {
    const { speicher, log } = await gesperrtGeladen(t, roh);
    await assertGesperrt(speicher, `cost_eur=${roh}`);
    assert.ok(korruptZeile(log.zeilen, MANDANT, roh), `Logzeile mit grund=usage_korrupt, Mandant und Rohwert ${roh} fehlt:\n${log.text()}`);
  });
}

for (const [roh, cent] of [["0", 0], ["0.004", 0], ["0.006", 1]]) {
  test(`Laden: gültiger Verbrauch ${roh} bleibt buchbar und rundet auf ${cent} Cent, ohne Logzeile usage_korrupt`, async (t) => {
    const { speicher, log } = await gesperrtGeladen(t, roh);
    assert.equal((await nutzung(speicher)).costCents, cent, `cost_eur=${roh} bleibt lesbar`);
    assert.equal(korruptZeile(log.zeilen, MANDANT), undefined, log.text());
  });
}

test("Auffrischen: wird der Verbrauch nach dem Start auf -0,01 gesetzt, sperrt die laufende Instanz und eine zweite, die die Zeile nie geschrieben hat", async (t) => {
  const { db, runner, store } = await makePgTestStore();
  await store.addResearchFeeCostCents(MANDANT, 40);
  const zweite = await neueInstanz(runner);
  assert.equal((await nutzung(zweite)).costCents, 40);
  await setzeZeile(db, { cost_eur: "-0.01" });
  const log = protokoll(t);
  for (const [name, speicher] of [["schreibende Instanz", store], ["zweite Instanz", zweite]]) {
    assert.equal(await nutzungAuffrischenVon(speicher.load(), MANDANT), true, `${name}: die Auffrischung scheitert nicht`);
    await assertGesperrt(speicher, name);
  }
  assert.ok(korruptZeile(log.zeilen, MANDANT, "-0.01"), `Logzeile beim Auffrischen fehlt:\n${log.text()}`);
});

test("Gesperrt geladen: KI-Kosten von 6 Euro und eine Suchgebühr machen den Verbrauch nicht wieder lesbar", async (t) => {
  const { speicher } = await gesperrtGeladen(t, "-5");
  await speicher.trackUsage(MANDANT, tokensOf(600 * TOKENS_JE_CENT), KI_PREISE);
  await assertGesperrt(speicher, "nach KI-Kosten");
  await speicher.addResearchFeeCostCents(MANDANT, 25);
  await assertGesperrt(speicher, "nach der Suchgebühr");
});

test("Halber Cent: nach einem neuen Anruf steht cost_eur weiter auf -0.004, calls ist gespeichert", async (t) => {
  const { db, runner, speicher } = await gesperrtGeladen(t, "-0.004");
  await neuerAnruf(speicher, runner);
  const gespeichert = await zeile(db);
  assert.equal(Number(gespeichert.kosten), -0.004, "der kaputte Wert bleibt in der Datenbank stehen");
  assert.equal(gespeichert.calls, 1, "calls wird trotzdem gespeichert");
});

test("Buchen fuer zwei Mandanten: B wird gebucht und normal geprüft, bei A bleibt cost_eur -5 und calls ist gezaehlt", async (t) => {
  const { db, runner, store } = await makePgTestStore();
  await legeMandantAn(store, ANDERER_MANDANT);
  await setzeZeile(db, { cost_eur: "-5" });
  const log = protokoll(t);
  const speicher = await neueInstanz(runner);
  await speicher.ensureTenant(ANDERER_MANDANT);
  await neuerAnruf(speicher, runner);
  await speicher.addResearchFeeCostCents(ANDERER_MANDANT, 30);
  await neuerAnruf(speicher, runner, ANDERER_MANDANT);
  await neuerAnruf(speicher, runner, ANDERER_MANDANT);
  const a = await zeile(db, MANDANT);
  const b = await zeile(db, ANDERER_MANDANT);
  assert.deepEqual([Number(a.kosten), a.calls], [-5, 1], "A: cost_eur unverändert, calls gespeichert");
  assert.deepEqual([Number(b.kosten), b.calls], [0.3, 2], "B wird gespeichert");
  assert.equal((await nutzung(speicher, ANDERER_MANDANT)).costCents, 30, "B wird normal geprüft");
  assert.ok(!log.text().includes("Nutzung speichern fehlgeschlagen"), log.text());
});

test("Anker -5 und cost_eur -5 in der Datenbank: ein neuer Anruf zaehlt calls, Anker und cost_eur bleiben, kein Fehler", async (t) => {
  const { db, runner, speicher, log } = await gesperrtGeladen(t, "-5", { budget_period_key: ZEITRAUM_ALT, budget_period_baseline_cents: -5 });
  await neuerAnruf(speicher, runner);
  const gespeichert = await zeile(db);
  assert.deepEqual([Number(gespeichert.kosten), gespeichert.calls, Number(gespeichert.anker), gespeichert.zeitraum], [-5, 1, -5, ZEITRAUM_ALT]);
  assert.ok(!log.text().includes("Nutzung speichern fehlgeschlagen"), log.text());
});

test("Monatszähler -5 und cost_eur -5 in der Datenbank: ein neuer Anruf zaehlt calls, cost_eur bleibt, kein Fehler", async (t) => {
  const { db, runner, speicher, log } = await gesperrtGeladen(t, "-5", { spend_month_key: SPAETER_MONAT, spend_month_cost_cents: -5 });
  await neuerAnruf(speicher, runner);
  const gespeichert = await zeile(db);
  assert.deepEqual([Number(gespeichert.kosten), gespeichert.calls], [-5, 1], "cost_eur bleibt -5, calls gespeichert");
  assert.ok(Number.isFinite(Number(gespeichert.monat_cent)), `der Monatszähler bleibt endlich: ${gespeichert.monat_cent}`);
  assert.ok(!log.text().includes("Nutzung speichern fehlgeschlagen"), log.text());
});

for (const roh of ["-5", "NaN"]) {
  test(`Reparatur ab ${roh} ohne Neustart: Gesamtstand genau 40 Cent, Monatsbuchungen der Sperre bleiben, neue Kosten kommen auf 0.40`, async (t) => {
    const { db, runner } = await makePgTestStore();
    await setzeZeile(db, { cost_eur: "0.20", spend_month_key: SPAETER_MONAT, spend_month_cost_cents: 20 });
    const speicher = await neueInstanz(runner);
    const log = protokoll(t);
    await setzeZeile(db, { cost_eur: roh });
    await assertGesperrt(speicher, "nach dem Setzen in der Datenbank");
    log.leeren();
    await speicher.trackUsage(MANDANT, tokensOf(30 * TOKENS_JE_CENT), KI_PREISE);
    assert.equal((await zeile(db)).kosten, roh === "NaN" ? "NaN" : "-5", "während der Sperre bleibt cost_eur stehen");
    assert.ok(korruptZeile(log.zeilen, MANDANT), `Logzeile grund=usage_korrupt mit Mandant für die verworfenen Lebenszeit-Kosten der Sperre fehlt:\n${log.text()}`);
    await setzeZeile(db, { cost_eur: "0.40" });
    log.leeren();
    assert.equal((await nutzung(speicher)).costCents, 40, "Gesamtstand ist genau der reparierte Wert");
    assert.equal(ankerMeldung(log.zeilen, MANDANT), undefined, `ohne Anker über dem Stand keine Zeile usage_anker_ueber_stand:\n${log.text()}`);
    const repariert = await zeile(db);
    assert.equal(Number(repariert.kosten), 0.4, "der reparierte Wert bleibt stehen");
    assert.deepEqual([repariert.monat, Number(repariert.monat_cent)], [SPAETER_MONAT, 50], "die 30 Cent der Sperre zählen im Monat weiter");
    await speicher.addResearchFeeCostCents(MANDANT, 5);
    assert.equal(Number((await zeile(db)).kosten), 0.45, "nur neue Kosten kommen hinzu");
  });
}

test("Reparatur unter den Anker: Anker 500, Reparatur auf 0.40, Logzeile usage_anker_ueber_stand und der Anker bleibt", async (t) => {
  const { db, runner, speicher } = await gesperrtGeladen(t, "-5", { budget_period_key: ZEITRAUM_ALT, budget_period_baseline_cents: 500 });
  const log = protokoll(t);
  await setzeZeile(db, { cost_eur: "0.40" });
  assert.equal(await nutzungAuffrischenVon(speicher.load(), MANDANT), true);
  const meldung = log.zeilen.find((z) => z.includes("grund=usage_anker_ueber_stand") && z.includes(MANDANT));
  assert.ok(meldung, `Logzeile grund=usage_anker_ueber_stand fehlt:\n${log.text()}`);
  assert.match(meldung, /anker=500/);
  assert.match(meldung, /stand=40/);
  await neuerAnruf(speicher, runner);
  assert.equal(Number((await zeile(db)).anker), 500, "der Anker wird nicht verändert");
});

test("Reparatur genau auf den Anker: Anker 40, Reparatur auf 0.40, keine Zeile usage_anker_ueber_stand, der Verbrauch ist wieder lesbar", async (t) => {
  const { db, speicher } = await gesperrtGeladen(t, "-5", { budget_period_key: ZEITRAUM_ALT, budget_period_baseline_cents: 40 });
  await assertGesperrt(speicher, "vor der Reparatur");
  const log = protokoll(t);
  await setzeZeile(db, { cost_eur: "0.40" });
  assert.equal(await nutzungAuffrischenVon(speicher.load(), MANDANT), true);
  assert.equal(ankerMeldung(log.zeilen, MANDANT), undefined, `der Anker liegt nicht über dem Stand:\n${log.text()}`);
  assert.equal((await nutzung(speicher)).costCents, 40, "der reparierte Verbrauch ist wieder lesbar");
});

test("Ohne Sperre: Anker 500 über gültigem Verbrauch 0.40, Auffrischen schreibt keine Zeile usage_anker_ueber_stand", async (t) => {
  const { db, runner } = await makePgTestStore();
  await setzeZeile(db, { cost_eur: "0.40", budget_period_key: ZEITRAUM_ALT, budget_period_baseline_cents: 500 });
  const speicher = await neueInstanz(runner);
  const log = protokoll(t);
  await setzeZeile(db, { cost_eur: "0.45" });
  assert.equal(await nutzungAuffrischenVon(speicher.load(), MANDANT), true);
  assert.equal(ankerMeldung(log.zeilen, MANDANT), undefined, `ohne Sperre keine Zeile usage_anker_ueber_stand:\n${log.text()}`);
  assert.equal(korruptZeile(log.zeilen, MANDANT), undefined, log.text());
});

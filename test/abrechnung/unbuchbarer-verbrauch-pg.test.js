import assert from "node:assert/strict";
import { test } from "node:test";

import { makePostgresBudgetReserve } from "../../src/store.js";
import { BOOTSTRAP_TENANT_ID, legeMandantAn, makePgStore, makePgTestStore, nutzungAuffrischenVon, pflichtSchreibwegeVon } from "../pg-helpers.js";
import { PRICES, tokensOf } from "../_prices.js";

const MANDANT = BOOTSTRAP_TENANT_ID;
const ANDERER_MANDANT = "tenant_gueltig";
const DECKE_CENT = 1000;
const CFG = Object.freeze({ budgetMonthEnabled: false });
const KI_PREISE = Object.freeze({ ...PRICES, usdToEur: 1 });
const TOKENS_JE_CENT = 10_000;
const NEUTRALER_KURS = 1_000_000;
const MIKRO_JE_CENT = 1_000_000;
const KORREKTUR_SCHAETZUNG_CENT = 15;
const SPAETER_MONAT = "2099-12";
const WARN_ZEITPUNKT = "2026-12-07T10:00:00.000Z";
const ZEITRAUM_ALT = "2026-06-01T00:00:00.000Z";
const ZEITRAUM_NEU = "2099-07-01T00:00:00.000Z";
const KAPUTTE_WERTE = ["-5", "-0.004", "-0.001", "-0.005", "NaN", "Infinity", "-Infinity"];
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";
const ZEILE_SQL = `SELECT cost_eur::text AS kosten, calls, spend_month_key AS monat, spend_month_cost_cents::text AS monat_cent,
  budget_period_key AS zeitraum, budget_period_baseline_cents::text AS anker FROM usage WHERE tenant_id = $1`;
const RESERVEN_SQL = "SELECT call_id FROM budget_reservierung WHERE tenant_id = $1";

async function sql(db, { tenantId, text, parameter }) {
  await db.query(MANDANT_SETZEN_SQL, [tenantId]);
  return db.query(text, parameter);
}

const nutzung = (speicher, tenantId = MANDANT) => speicher.usageOf(tenantId);

const zeile = async (db, tenantId = MANDANT) => (await sql(db, { tenantId, text: ZEILE_SQL, parameter: [tenantId] })).rows[0];

const setzeZeile = (db, felder, tenantId = MANDANT) => {
  const namen = Object.keys(felder);
  const zuweisungen = namen.map((name, i) => `${name} = $${i + 2}`).join(", ");
  return sql(db, { tenantId, text: `UPDATE usage SET ${zuweisungen} WHERE tenant_id = $1`, parameter: [tenantId, ...Object.values(felder)] });
};

async function neueInstanz(runner) {
  const speicher = makePgStore(runner);
  await speicher.init();
  speicher.setTenantBudget(MANDANT, { budgetCents: DECKE_CENT, hardCapCents: DECKE_CENT });
  return speicher;
}

function protokoll(t) {
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile.map(String).join(" ")));
  return { zeilen, text: () => zeilen.join("\n"), leeren: () => zeilen.splice(0) };
}

const korruptZeile = (zeilen, tenantId, roh) =>
  zeilen.find((z) => z.includes("grund=usage_korrupt") && z.includes(tenantId) && (roh === undefined || z.includes(roh)));

function assertGesperrt(speicher, was, tenantId = MANDANT) {
  assert.equal(speicher.budgetExceeded(tenantId, CFG), true, `${was}: die Kostendecke muss gesperrt sein`);
  assert.equal(speicher.tenantBudgetSnapshot(tenantId, CFG).spentCents, null, `${was}: der Verbrauch muss unlesbar sein`);
  assert.equal(speicher.tryReserveOutboundBudget(tenantId, 1, CFG), false, `${was}: es darf keine Reserve geben`);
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
    assertGesperrt(speicher, `cost_eur=${roh}`);
    assert.ok(korruptZeile(log.zeilen, MANDANT, roh), `Logzeile mit grund=usage_korrupt, Mandant und Rohwert ${roh} fehlt:\n${log.text()}`);
  });
}

test("Auffrischen: wird der Verbrauch nach dem Start auf -0,01 gesetzt, sperrt die laufende Instanz und eine zweite, die die Zeile nie geschrieben hat", async (t) => {
  const { db, runner, store } = await makePgTestStore();
  store.setTenantBudget(MANDANT, { budgetCents: DECKE_CENT, hardCapCents: DECKE_CENT });
  store.addVoiceUsageCostCents(MANDANT, 40);
  await store.save();
  const zweite = await neueInstanz(runner);
  assert.equal(zweite.budgetExceeded(MANDANT, CFG), false);
  await setzeZeile(db, { cost_eur: "-0.01" });
  const log = protokoll(t);
  for (const [name, speicher] of [["schreibende Instanz", store], ["zweite Instanz", zweite]]) {
    assert.equal(await nutzungAuffrischenVon(speicher.load(), MANDANT), true, `${name}: die Auffrischung scheitert nicht`);
    assertGesperrt(speicher, name);
  }
  assert.ok(korruptZeile(log.zeilen, MANDANT, "-0.01"), `Logzeile beim Auffrischen fehlt:\n${log.text()}`);
});

for (const roh of ["-0.004", "NaN"]) {
  test(`Datenbank-Reserve: bei Verbrauch ${roh} keine Reserve, Grund db und eigene Logzeile statt „Datenbank nicht erreichbar“`, async (t) => {
    const { db, runner } = await makePgTestStore();
    await setzeZeile(db, { cost_eur: roh });
    const reserve = await makePostgresBudgetReserve(runner);
    const log = protokoll(t);
    const ergebnis = await reserve.reservieren({ callId: "call_gesperrt", tenantId: MANDANT, cents: 1, capCents: DECKE_CENT, ablaufS: 60, cfg: CFG });
    assert.deepEqual(ergebnis, { reserviert: false, grund: "db" }, "ein unbuchbarer Verbrauch gewährt keine Reserve");
    const reserven = await sql(db, { tenantId: MANDANT, text: RESERVEN_SQL, parameter: [MANDANT] });
    assert.deepEqual(reserven.rows, []);
    assert.ok(korruptZeile(log.zeilen, MANDANT), `Logzeile grund=usage_korrupt mit Mandant fehlt:\n${log.text()}`);
    assert.ok(!log.text().includes("Datenbank nicht erreichbar"), "kein Datenbankfehler gemeldet");
  });
}

test("Gesperrt geladen: KI-Kosten von 6 Euro, Anrufkosten, Kostenkorrektur nach oben und eine Gutschrift machen den Verbrauch nicht wieder lesbar", async (t) => {
  const { speicher } = await gesperrtGeladen(t, "-5");
  speicher.trackUsage(MANDANT, tokensOf(600 * TOKENS_JE_CENT), KI_PREISE);
  assertGesperrt(speicher, "nach KI-Kosten");
  speicher.addVoiceUsageCostCents(MANDANT, 25);
  assertGesperrt(speicher, "nach Anrufkosten");
  speicher.applyCostCorrectionCents(MANDANT, { actualCostMicroCents: 40 * MIKRO_JE_CENT, estimatedCostCents: KORREKTUR_SCHAETZUNG_CENT, providerToBucketRateMicro: NEUTRALER_KURS, dataComplete: true });
  assertGesperrt(speicher, "nach Kostenkorrektur nach oben");
  speicher.applyCostCorrectionCents(MANDANT, { actualCostMicroCents: 0, estimatedCostCents: KORREKTUR_SCHAETZUNG_CENT, providerToBucketRateMicro: NEUTRALER_KURS, dataComplete: true });
  assertGesperrt(speicher, "nach Gutschrift");
});

test("Halber Cent: nach save() mit calls + 1 steht cost_eur weiter auf -0.004, calls ist gespeichert", async (t) => {
  const { db, speicher } = await gesperrtGeladen(t, "-0.004");
  nutzung(speicher).calls += 1;
  await speicher.save();
  const gespeichert = await zeile(db);
  assert.equal(Number(gespeichert.kosten), -0.004, "der kaputte Wert bleibt in der Datenbank stehen");
  assert.equal(gespeichert.calls, 1, "calls wird trotzdem gespeichert");
});

test("Speichern zweier Mandanten: B wird gespeichert und normal geprüft, bei A bleibt cost_eur -5 und calls ist gespeichert", async (t) => {
  const { db, runner, store } = await makePgTestStore();
  await legeMandantAn(store, ANDERER_MANDANT);
  await setzeZeile(db, { cost_eur: "-5" });
  const log = protokoll(t);
  const speicher = await neueInstanz(runner);
  await speicher.ensureTenant(ANDERER_MANDANT);
  speicher.setTenantBudget(ANDERER_MANDANT, { budgetCents: DECKE_CENT, hardCapCents: DECKE_CENT });
  nutzung(speicher).calls += 1;
  speicher.addVoiceUsageCostCents(ANDERER_MANDANT, 30);
  nutzung(speicher, ANDERER_MANDANT).calls += 2;
  await speicher.save();
  const a = await zeile(db, MANDANT);
  const b = await zeile(db, ANDERER_MANDANT);
  assert.deepEqual([Number(a.kosten), a.calls], [-5, 1], "A: cost_eur unverändert, calls gespeichert");
  assert.deepEqual([Number(b.kosten), b.calls], [0.3, 2], "B wird gespeichert");
  assert.equal(speicher.budgetExceeded(ANDERER_MANDANT, CFG), false, "B wird normal geprüft");
  assert.equal(speicher.tryReserveOutboundBudget(ANDERER_MANDANT, 10, CFG), true, "B bekommt eine Reserve");
  assert.ok(!log.text().includes("Nutzung speichern fehlgeschlagen"), log.text());
});

test("Anker -5 und cost_eur -5 in der Datenbank: save() mit calls + 1 speichert calls, Anker und cost_eur bleiben, kein Fehler", async (t) => {
  const { db, speicher, log } = await gesperrtGeladen(t, "-5", { budget_period_key: ZEITRAUM_ALT, budget_period_baseline_cents: -5 });
  nutzung(speicher).calls += 1;
  await speicher.save();
  const gespeichert = await zeile(db);
  assert.deepEqual([Number(gespeichert.kosten), gespeichert.calls, Number(gespeichert.anker), gespeichert.zeitraum], [-5, 1, -5, ZEITRAUM_ALT]);
  assert.ok(!log.text().includes("Nutzung speichern fehlgeschlagen"), log.text());
});

test("Gesperrt geladen: eine Abo-Aktivierung für einen neuen Zeitraum setzt keinen Anker, das Speichern behält den Anker der Datenbank", async (t) => {
  const { db, speicher, log } = await gesperrtGeladen(t, "-5", { budget_period_key: ZEITRAUM_ALT, budget_period_baseline_cents: 120 });
  assert.equal(speicher.stampBudgetPeriod(MANDANT, ZEITRAUM_NEU), false, "der Zeitraum wird nicht gestempelt");
  await speicher.save();
  const gespeichert = await zeile(db);
  assert.deepEqual([gespeichert.zeitraum, Number(gespeichert.anker), Number(gespeichert.kosten)], [ZEITRAUM_ALT, 120, -5]);
  assert.ok(!log.text().includes("Nutzung speichern fehlgeschlagen"), log.text());
  assertGesperrt(speicher, "nach der Abo-Aktivierung");
});

test("Anrufkosten eines gesperrten Mandanten: cost_eur bleibt -5, die Logzeile nennt Mandant, Anruf und Cent, die Buchung wirft nicht", async (t) => {
  const { db, runner, store } = await makePgTestStore();
  const call = store.createCall({ direction: "outbound", from: "+4915112345678", to: "+4915199999999", goal: "Test", tenantId: MANDANT, provider: "telnyx" });
  await store.persistCall(call.id);
  await store.drainFlushes();
  await setzeZeile(db, { cost_eur: "-5" });
  const log = protokoll(t);
  const speicher = await neueInstanz(runner);
  log.leeren();
  await pflichtSchreibwegeVon(speicher).bucheAnrufKosten({ callId: call.id, tenantId: MANDANT, costCents: 77 });
  assert.equal(Number((await zeile(db)).kosten), -5, "cost_eur bleibt stehen");
  const meldung = log.zeilen.find((z) => z.includes(MANDANT) && z.includes(call.id) && z.includes("77"));
  assert.ok(meldung, `Logzeile mit Mandant, Anruf und Cent fehlt:\n${log.text()}`);
  assertGesperrt(speicher, "nach den Anrufkosten");
});

test("Plattform-Warnung: A gesperrt, B über der Schwelle, die Warnung meldet B und A steht im Log", async (t) => {
  const { db, runner, store } = await makePgTestStore();
  await legeMandantAn(store, ANDERER_MANDANT);
  await setzeZeile(db, { cost_eur: "-5" });
  await sql(db, { tenantId: ANDERER_MANDANT, text: "INSERT INTO usage (tenant_id, cost_eur) VALUES ($1, 9) ON CONFLICT (tenant_id) DO UPDATE SET cost_eur = 9", parameter: [ANDERER_MANDANT] });
  const speicher = await neueInstanz(runner);
  await speicher.ensureTenant(ANDERER_MANDANT);
  const log = protokoll(t);
  const warnung = speicher.claimPlatformSpendWarning({ platformSpendCapCents: DECKE_CENT, platformSpendWarnPercent: 80, budgetMonthEnabled: false }, WARN_ZEITPUNKT);
  assert.equal(warnung?.totalCents, 900, "die Warnung summiert B ohne A");
  assert.ok(korruptZeile(log.zeilen, MANDANT), `Logzeile für A beim Summieren fehlt:\n${log.text()}`);
});

for (const roh of ["-5", "NaN"]) {
  test(`Reparatur ab ${roh} ohne Neustart: Gesamtstand genau 40 Cent, Monatsbuchungen der Sperre bleiben, das Speichern behält 0.40`, async (t) => {
    const { db, runner } = await makePgTestStore();
    await setzeZeile(db, { cost_eur: "0.20", spend_month_key: SPAETER_MONAT, spend_month_cost_cents: 20 });
    const speicher = await neueInstanz(runner);
    protokoll(t);
    await setzeZeile(db, { cost_eur: roh });
    assert.equal(await nutzungAuffrischenVon(speicher.load(), MANDANT), true);
    assertGesperrt(speicher, "nach dem Auffrischen");
    speicher.trackUsage(MANDANT, tokensOf(30 * TOKENS_JE_CENT), KI_PREISE);
    await speicher.save();
    assert.equal((await zeile(db)).kosten, roh === "NaN" ? "NaN" : "-5", "während der Sperre bleibt cost_eur stehen");
    await setzeZeile(db, { cost_eur: "0.40" });
    assert.equal(await nutzungAuffrischenVon(speicher.load(), MANDANT), true);
    assert.equal(speicher.tenantBudgetSnapshot(MANDANT, CFG).spentCents, 40, "Gesamtstand ist genau der reparierte Wert");
    assert.equal(speicher.budgetExceeded(MANDANT, CFG), false);
    await speicher.save();
    const repariert = await zeile(db);
    assert.equal(Number(repariert.kosten), 0.4, "das Speichern schreibt den reparierten Wert nicht um");
    assert.deepEqual([repariert.monat, Number(repariert.monat_cent)], [SPAETER_MONAT, 50], "die 30 Cent der Sperre zählen im Monat weiter");
    speicher.addVoiceUsageCostCents(MANDANT, 5);
    await speicher.save();
    assert.equal(Number((await zeile(db)).kosten), 0.45, "nur neue Kosten kommen hinzu");
  });
}

test("Reparatur unter den Anker: Anker 500, Reparatur auf 0.40, Logzeile usage_anker_ueber_stand und der Anker bleibt", async (t) => {
  const { db, speicher } = await gesperrtGeladen(t, "-5", { budget_period_key: ZEITRAUM_ALT, budget_period_baseline_cents: 500 });
  const log = protokoll(t);
  await setzeZeile(db, { cost_eur: "0.40" });
  assert.equal(await nutzungAuffrischenVon(speicher.load(), MANDANT), true);
  const meldung = log.zeilen.find((z) => z.includes("grund=usage_anker_ueber_stand") && z.includes(MANDANT));
  assert.ok(meldung, `Logzeile grund=usage_anker_ueber_stand fehlt:\n${log.text()}`);
  assert.match(meldung, /anker=500/);
  assert.match(meldung, /stand=40/);
  nutzung(speicher).calls += 1;
  await speicher.save();
  assert.equal(Number((await zeile(db)).anker), 500, "der Anker wird nicht verändert");
});

const MONATSACHSE = Object.freeze({ budgetMonthEnabled: true });
const MONAT_CENT_VOR_SPERRE = 20;
const GUTSCHRIFT_SCHAETZUNG_CENT = 15;
const ANKER_CENT = 120;

test("Datenbank-Reserve auf der Monatsachse: Monatszähler lesbar, Verbrauch -0,004, trotzdem keine Reserve und Grund db", async (t) => {
  const { db, runner } = await makePgTestStore();
  await setzeZeile(db, { cost_eur: "-0.004", spend_month_key: SPAETER_MONAT, spend_month_cost_cents: MONAT_CENT_VOR_SPERRE });
  const reserve = await makePostgresBudgetReserve(runner);
  const log = protokoll(t);
  const ergebnis = await reserve.reservieren({ callId: "call_monat", tenantId: MANDANT, cents: 1, capCents: DECKE_CENT, ablaufS: 60, cfg: MONATSACHSE });
  assert.deepEqual(ergebnis, { reserviert: false, grund: "db" }, "auch mit lesbarem Monatszähler gewährt ein unbuchbarer Gesamtverbrauch keine Reserve");
  const reserven = await sql(db, { tenantId: MANDANT, text: RESERVEN_SQL, parameter: [MANDANT] });
  assert.deepEqual(reserven.rows, []);
  assert.ok(korruptZeile(log.zeilen, MANDANT), `Logzeile grund=usage_korrupt mit Mandant fehlt:\n${log.text()}`);
});

test("Gesperrt geladen: eine Gutschrift mit Monats- und Zeitraum-Anker ändert weder Monatszähler noch Anker, das Speichern scheitert nicht", async (t) => {
  const { db, speicher, log } = await gesperrtGeladen(t, "-5", {
    spend_month_key: SPAETER_MONAT,
    spend_month_cost_cents: MONAT_CENT_VOR_SPERRE,
    budget_period_key: ZEITRAUM_ALT,
    budget_period_baseline_cents: ANKER_CENT,
  });
  speicher.applyCostCorrectionCents(MANDANT, {
    actualCostMicroCents: 0,
    estimatedCostCents: GUTSCHRIFT_SCHAETZUNG_CENT,
    providerToBucketRateMicro: NEUTRALER_KURS,
    dataComplete: true,
    chargeAnchors: { spendMonthKey: SPAETER_MONAT, periodKey: null },
  });
  assertGesperrt(speicher, "nach der Gutschrift");
  nutzung(speicher).calls += 1;
  await speicher.save();
  const gespeichert = await zeile(db);
  assert.deepEqual(
    [Number(gespeichert.kosten), gespeichert.calls, gespeichert.monat, Number(gespeichert.monat_cent), gespeichert.zeitraum, Number(gespeichert.anker)],
    [-5, 1, SPAETER_MONAT, MONAT_CENT_VOR_SPERRE, ZEITRAUM_ALT, ANKER_CENT],
    "die Gutschrift eines gesperrten Mandanten bucht nichts in cost_eur, Monatszähler oder Anker",
  );
  assert.ok(!log.text().includes("Nutzung speichern fehlgeschlagen"), log.text());
});

test("Gesperrt geladen: die abgelehnte Abo-Aktivierung steht mit grund=usage_korrupt und Mandant im Log", async (t) => {
  const { speicher, log } = await gesperrtGeladen(t, "NaN", { budget_period_key: ZEITRAUM_ALT, budget_period_baseline_cents: ANKER_CENT });
  assertGesperrt(speicher, "vor der Abo-Aktivierung");
  log.leeren();
  assert.equal(speicher.stampBudgetPeriod(MANDANT, ZEITRAUM_NEU), false, "der Zeitraum wird nicht gestempelt");
  assert.ok(korruptZeile(log.zeilen, MANDANT), `Logzeile zur abgelehnten Abo-Aktivierung fehlt:\n${log.text()}`);
});

test("Reparatur ohne Neustart: das Verwerfen der während der Sperre gebuchten Lebenszeit-Kosten steht mit Mandant im Log", async (t) => {
  const { db, runner } = await makePgTestStore();
  await setzeZeile(db, { cost_eur: "0.20" });
  const speicher = await neueInstanz(runner);
  const log = protokoll(t);
  await setzeZeile(db, { cost_eur: "-5" });
  assert.equal(await nutzungAuffrischenVon(speicher.load(), MANDANT), true);
  assertGesperrt(speicher, "nach dem Auffrischen");
  speicher.trackUsage(MANDANT, tokensOf(30 * TOKENS_JE_CENT), KI_PREISE);
  await setzeZeile(db, { cost_eur: "0.40" });
  log.leeren();
  assert.equal(await nutzungAuffrischenVon(speicher.load(), MANDANT), true);
  assert.equal(speicher.tenantBudgetSnapshot(MANDANT, CFG).spentCents, 40, "Gesamtstand ist genau der reparierte Wert");
  assert.ok(
    log.zeilen.some((z) => z.includes(MANDANT)),
    `Logzeile mit Mandant, dass die Lebenszeit-Kosten der Sperre nicht hinzugerechnet werden, fehlt:\n${log.text()}`,
  );
});

test("Reparatur genau auf den Anker: Anker 40, Reparatur auf 0.40, keine Logzeile usage_anker_ueber_stand", async (t) => {
  const { db, speicher, log } = await gesperrtGeladen(t, "-5", { budget_period_key: ZEITRAUM_ALT, budget_period_baseline_cents: 40 });
  assertGesperrt(speicher, "vor der Reparatur");
  await setzeZeile(db, { cost_eur: "0.40" });
  log.leeren();
  assert.equal(await nutzungAuffrischenVon(speicher.load(), MANDANT), true);
  assert.ok(!log.text().includes("usage_anker_ueber_stand"), `ein Anker gleich dem reparierten Stand liegt nicht darüber:\n${log.text()}`);
  assert.equal(speicher.budgetExceeded(MANDANT, CFG), false, "nach der Reparatur prüft die Decke nach dem reparierten Stand");
});

test("A gesperrt, B gültig mit Anker über dem Stand: Auffrischen von B meldet keinen Anker über dem Stand, B bleibt lesbar", async (t) => {
  const { db, runner, store } = await makePgTestStore();
  await legeMandantAn(store, ANDERER_MANDANT);
  await setzeZeile(db, { cost_eur: "-5" });
  await sql(db, {
    tenantId: ANDERER_MANDANT,
    text: `INSERT INTO usage (tenant_id, cost_eur, budget_period_key, budget_period_baseline_cents) VALUES ($1, 0.40, $2, 500)
      ON CONFLICT (tenant_id) DO UPDATE SET cost_eur = 0.40, budget_period_key = $2, budget_period_baseline_cents = 500`,
    parameter: [ANDERER_MANDANT, ZEITRAUM_ALT],
  });
  const log = protokoll(t);
  const speicher = await neueInstanz(runner);
  await speicher.ensureTenant(ANDERER_MANDANT);
  assertGesperrt(speicher, "A");
  log.leeren();
  assert.equal(await nutzungAuffrischenVon(speicher.load(), ANDERER_MANDANT), true);
  assert.ok(!log.text().includes("usage_anker_ueber_stand"), `ein gültiger Stand meldet keinen Anker über dem Stand:\n${log.text()}`);
  assert.equal(speicher.usageOf(ANDERER_MANDANT).costCents, 40, "B ist lesbar");
});

test("Anrufkosten: bei gesperrtem A bleibt cost_eur stehen, bei gültigem B wird gebucht und keine Logzeile usage_korrupt für B geschrieben", async (t) => {
  const { db, runner, store } = await makePgTestStore();
  await legeMandantAn(store, ANDERER_MANDANT);
  const anrufA = store.createCall({ direction: "outbound", from: "+4915112345678", to: "+4915199999999", goal: "Test", tenantId: MANDANT, provider: "telnyx" });
  const anrufB = store.createCall({ direction: "outbound", from: "+4915112345678", to: "+4915199999998", goal: "Test", tenantId: ANDERER_MANDANT, provider: "telnyx" });
  await store.persistCall(anrufA.id);
  await store.persistCall(anrufB.id);
  await store.drainFlushes();
  await setzeZeile(db, { cost_eur: "-5" });
  const log = protokoll(t);
  const speicher = await neueInstanz(runner);
  await speicher.ensureTenant(ANDERER_MANDANT);
  log.leeren();
  await pflichtSchreibwegeVon(speicher).bucheAnrufKosten({ callId: anrufA.id, tenantId: MANDANT, costCents: 77 });
  await pflichtSchreibwegeVon(speicher).bucheAnrufKosten({ callId: anrufB.id, tenantId: ANDERER_MANDANT, costCents: 33 });
  assert.equal(Number((await zeile(db, MANDANT)).kosten), -5, "A: cost_eur bleibt stehen");
  assert.equal(Number((await zeile(db, ANDERER_MANDANT)).kosten), 0.33, "B: die Anrufkosten werden gebucht");
  assert.ok(!korruptZeile(log.zeilen, ANDERER_MANDANT), `für den gültigen Mandanten B darf keine Logzeile usage_korrupt stehen:\n${log.text()}`);
});

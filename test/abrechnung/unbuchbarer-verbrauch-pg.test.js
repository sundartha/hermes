import assert from "node:assert/strict";
import { test } from "node:test";

import { bisDatenbankRuhig, legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";
import { PRICES, tokensOf } from "../_prices.js";

const KI_PREISE = Object.freeze({ ...PRICES, usdToEur: 1 });
const TOKENS_JE_CENT = 10_000;
const SPAETER_MONAT = "2099-12";
const KAPUTTE_WERTE = ["-5", "-0.004", "-0.001", "-0.005", "NaN", "Infinity", "-Infinity"];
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

function protokoll(t) {
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile.map(String).join(" ")));
  return { zeilen, text: () => zeilen.join("\n"), leeren: () => zeilen.splice(0) };
}

const korruptZeilen = (zeilen, tenantId, roh) =>
  zeilen.filter((z) => z.includes("grund=usage_korrupt") && z.includes(tenantId) && (roh === undefined || z.includes(roh)));

const korruptZeile = (zeilen, tenantId, roh) => korruptZeilen(zeilen, tenantId, roh)[0];

const ankerMeldung = (zeilen, tenantId) => zeilen.find((z) => z.includes("grund=usage_anker_ueber_stand") && z.includes(tenantId));

async function assertGesperrt(speicher, tenantId, was) {
  const cent = (await nutzung(speicher, tenantId)).costCents;
  assert.ok(!(Number.isInteger(cent) && cent >= 0), `${was}: der Verbrauch muss unlesbar sein, ist ${cent}`);
}

async function geladen(t, name, felder) {
  const tenantId = await neuerMandant(name, felder);
  const log = protokoll(t);
  const speicher = await neueInstanz();
  return { tenantId, speicher, log };
}

for (const [nummer, roh] of KAPUTTE_WERTE.entries()) {
  test(`Laden: gespeicherter Verbrauch ${roh} sperrt den Mandanten und steht mit Mandant und Rohwert im Log`, async (t) => {
    const { tenantId, speicher, log } = await geladen(t, `kaputt_${nummer}`, { cost_eur: roh });
    await assertGesperrt(speicher, tenantId, `cost_eur=${roh}`);
    assert.ok(korruptZeile(log.zeilen, tenantId, roh), `Logzeile mit grund=usage_korrupt, Mandant und Rohwert ${roh} fehlt:\n${log.text()}`);
  });
}

for (const [nummer, [roh, cent]] of [["0", 0], ["0.004", 0], ["0.006", 1]].entries()) {
  test(`Laden: gültiger Verbrauch ${roh} bleibt buchbar und rundet auf ${cent} Cent, ohne Logzeile usage_korrupt`, async (t) => {
    const { tenantId, speicher, log } = await geladen(t, `gueltig_${nummer}`, { cost_eur: roh });
    assert.equal((await nutzung(speicher, tenantId)).costCents, cent, `cost_eur=${roh} bleibt lesbar`);
    assert.equal(korruptZeile(log.zeilen, tenantId), undefined, log.text());
  });
}

test("Ohne Neustart: wird der Verbrauch nach dem Start auf -0,01 gesetzt, sperrt die laufende Instanz und eine zweite, die die Zeile nie geschrieben hat", async (t) => {
  const tenantId = await neuerMandant("ohne_neustart");
  await store.addResearchFeeCostCents(tenantId, 40);
  const zweite = await neueInstanz();
  assert.equal((await nutzung(zweite, tenantId)).costCents, 40);
  await setzeZeile(tenantId, { cost_eur: "-0.01" });
  const log = protokoll(t);
  for (const [name, speicher] of [["schreibende Instanz", store], ["zweite Instanz", zweite]]) {
    await assertGesperrt(speicher, tenantId, name);
  }
  assert.ok(korruptZeile(log.zeilen, tenantId, "-0.01"), `Logzeile beim Lesen fehlt:\n${log.text()}`);
});

test("Gesperrt geladen: KI-Kosten von 6 Euro und eine Suchgebühr machen den Verbrauch nicht wieder lesbar", async (t) => {
  const { tenantId, speicher } = await geladen(t, "bleibt_gesperrt", { cost_eur: "-5" });
  await speicher.trackUsage(tenantId, tokensOf(600 * TOKENS_JE_CENT), KI_PREISE);
  await assertGesperrt(speicher, tenantId, "nach KI-Kosten");
  await speicher.addResearchFeeCostCents(tenantId, 25);
  await assertGesperrt(speicher, tenantId, "nach der Suchgebühr");
});

test("Halber Cent: nach einem neuen Anruf steht cost_eur weiter auf -0.004, calls ist gespeichert", async (t) => {
  const { tenantId, speicher } = await geladen(t, "halber_cent", { cost_eur: "-0.004" });
  await neuerAnruf(speicher, tenantId);
  const gespeichert = await zeile(tenantId);
  assert.equal(Number(gespeichert.kosten), -0.004, "der kaputte Wert bleibt in der Datenbank stehen");
  assert.equal(gespeichert.calls, 1, "calls wird trotzdem gespeichert");
});

test("Buchen fuer zwei Mandanten: B wird gebucht und normal geprüft, bei A bleibt cost_eur -5 und calls ist gezaehlt", async (t) => {
  const kaputt = await neuerMandant("zwei_kaputt", { cost_eur: "-5" });
  const gueltig = await neuerMandant("zwei_gueltig");
  const log = protokoll(t);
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
  assert.ok(!log.text().includes("Nutzung speichern fehlgeschlagen"), log.text());
});

test("Monatszähler -5 und cost_eur -5 in der Datenbank: ein neuer Anruf zaehlt calls, cost_eur bleibt, kein Fehler", async (t) => {
  const { tenantId, speicher, log } = await geladen(t, "monat_kaputt", { cost_eur: "-5", spend_month_key: SPAETER_MONAT, spend_month_cost_cents: -5 });
  await neuerAnruf(speicher, tenantId);
  const gespeichert = await zeile(tenantId);
  assert.deepEqual([Number(gespeichert.kosten), gespeichert.calls], [-5, 1], "cost_eur bleibt -5, calls gespeichert");
  assert.ok(Number.isFinite(Number(gespeichert.monat_cent)), `der Monatszähler bleibt endlich: ${gespeichert.monat_cent}`);
  assert.ok(!log.text().includes("Nutzung speichern fehlgeschlagen"), log.text());
});

for (const [nummer, roh] of ["-5", "NaN"].entries()) {
  test(`Reparatur ab ${roh} ohne Neustart: Gesamtstand genau 40 Cent, Monatsbuchungen der Sperre bleiben, neue Kosten kommen auf 0.40`, async (t) => {
    const { tenantId, speicher, log } = await geladen(t, `reparatur_${nummer}`, { cost_eur: "0.20", spend_month_key: SPAETER_MONAT, spend_month_cost_cents: 20 });
    await setzeZeile(tenantId, { cost_eur: roh });
    await assertGesperrt(speicher, tenantId, "nach dem Setzen in der Datenbank");
    log.leeren();
    await speicher.trackUsage(tenantId, tokensOf(30 * TOKENS_JE_CENT), KI_PREISE);
    assert.equal((await zeile(tenantId)).kosten, roh === "NaN" ? "NaN" : "-5", "während der Sperre bleibt cost_eur stehen");
    assert.ok(korruptZeile(log.zeilen, tenantId), `Logzeile grund=usage_korrupt mit Mandant für die verworfenen Lebenszeit-Kosten der Sperre fehlt:\n${log.text()}`);
    await setzeZeile(tenantId, { cost_eur: "0.40" });
    log.leeren();
    assert.equal((await nutzung(speicher, tenantId)).costCents, 40, "Gesamtstand ist genau der reparierte Wert");
    assert.equal(ankerMeldung(log.zeilen, tenantId), undefined, `ohne Anker über dem Stand keine Zeile usage_anker_ueber_stand:\n${log.text()}`);
    const repariert = await zeile(tenantId);
    assert.equal(Number(repariert.kosten), 0.4, "der reparierte Wert bleibt stehen");
    assert.deepEqual([repariert.monat, Number(repariert.monat_cent)], [SPAETER_MONAT, 50], "die 30 Cent der Sperre zählen im Monat weiter");
    await speicher.addResearchFeeCostCents(tenantId, 5);
    assert.equal(Number((await zeile(tenantId)).kosten), 0.45, "nur neue Kosten kommen hinzu");
  });
}

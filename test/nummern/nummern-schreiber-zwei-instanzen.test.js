import assert from "node:assert/strict";
import { test } from "node:test";

import { activateNumber, attachNumberPaymentIntent, attachNumberRegistration, beginProvisioning } from "../../src/store/zustand/nummern.ts";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "tenant_nr_a";
const ANDERER = "tenant_nr_b";
const NUMMER = "num_nr_a";
const FREMDE = "num_nr_b";
const SPALTEN = `SELECT id, tenant_id, e164, provider, status, provider_number_id, payment_intent_id, country,
  monthly_cost_cents, provider_agent_phone_number_id, el_inbound_trunk_belegt_at, el_inbound_trunk_zugang_fp
  FROM number WHERE id = $1`;
const ANLEGEN = `INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, 'telnyx', 'requested', 'US')`;

async function zweiInstanzen() {
  const { store: a, runner, db } = await makePgTestStore();
  await legeMandantAn(a, MANDANT);
  await legeMandantAn(a, ANDERER);
  await a.ensureTenant(MANDANT);
  await a.ensureTenant(ANDERER);
  await db.query(ANLEGEN, [NUMMER, MANDANT]);
  await db.query(ANLEGEN, [FREMDE, ANDERER]);
  await a.init();
  const b = makePgStore(runner);
  await b.init();
  const zeile = async (id = NUMMER) => (await db.query(SPALTEN, [id])).rows[0];
  const eigene = (store, id = NUMMER) => store.load().numbers.find((nummer) => nummer.id === id);
  return { a, b, db, zeile, eigene };
}

async function aktivieren(store) {
  const state = store.load();
  beginProvisioning(state, NUMMER);
  activateNumber(state, NUMMER, { e164: "+12025550101", providerNumberId: "pnum_1", monthlyCostCents: 125 });
  attachNumberPaymentIntent(state, NUMMER, "pi_1");
  await store.save();
}

test("Aktivierung: Status, Rufnummer, Anbieterkennung, Zahlungskennung und Miete stehen nach dem Speichern in der Zeile", async () => {
  const { a, zeile } = await zweiInstanzen();
  await aktivieren(a);
  const stand = await zeile();
  assert.equal(stand.status, "active");
  assert.equal(stand.e164, "+12025550101");
  assert.equal(stand.provider_number_id, "pnum_1");
  assert.equal(stand.payment_intent_id, "pi_1");
  assert.equal(stand.monthly_cost_cents, 125);
  assert.equal(stand.provider, "telnyx");
  assert.equal(stand.country, "US");
});

test("Registrierungskennung und Trunk-Beleg einer Instanz stehen nach dem Speichern in der Zeile", async () => {
  const { a, zeile } = await zweiInstanzen();
  await aktivieren(a);
  attachNumberRegistration(a.load(), NUMMER, "phnum_1");
  a.markNumberElInboundTrunkBelegt(NUMMER, { nowIso: "2026-11-01T10:00:00.000Z", zugangFp: "fp_1" });
  await a.save();
  const stand = await zeile();
  assert.equal(stand.provider_agent_phone_number_id, "phnum_1");
  assert.equal(stand.el_inbound_trunk_zugang_fp, "fp_1");
  assert.equal(new Date(stand.el_inbound_trunk_belegt_at).toISOString(), "2026-11-01T10:00:00.000Z");
});

test("Der Trunk-Beleg wird beim Loeschen in der Zeile geleert", async () => {
  const { a, zeile } = await zweiInstanzen();
  await aktivieren(a);
  a.markNumberElInboundTrunkBelegt(NUMMER, { nowIso: "2026-11-01T10:00:00.000Z", zugangFp: "fp_1" });
  await a.save();
  a.clearNumberElInboundTrunkBeleg(NUMMER);
  await a.save();
  const stand = await zeile();
  assert.equal(stand.el_inbound_trunk_belegt_at, null);
  assert.equal(stand.el_inbound_trunk_zugang_fp, null);
});

test("Eine Instanz mit veralteter Kopie setzt den Status der anderen Instanz beim Speichern nicht zurueck", async () => {
  const { a, b, zeile } = await zweiInstanzen();
  await aktivieren(a);
  b.save();
  await b.drainFlushes();
  assert.equal((await zeile()).status, "active");
  assert.equal((await zeile()).e164, "+12025550101");
});

test("Eine Instanz mit veralteter Kopie schreibt nur das, was sie selbst geaendert hat", async () => {
  const { a, b, zeile, eigene } = await zweiInstanzen();
  await aktivieren(a);
  attachNumberRegistration(b.load(), NUMMER, "phnum_b");
  await b.save();
  const stand = await zeile();
  assert.equal(stand.provider_agent_phone_number_id, "phnum_b");
  assert.equal(stand.status, "active");
  assert.equal(stand.payment_intent_id, "pi_1");
  assert.equal(eigene(b).status, "requested");
});

test("Eine neue Nummer im Speicher wird beim Speichern mit allen Spalten angelegt", async () => {
  const { a, db } = await zweiInstanzen();
  a.load().numbers.push({
    id: "num_nr_neu",
    tenantId: MANDANT,
    e164: null,
    provider: "telnyx",
    country: "DE",
    status: "requested",
    providerNumberId: null,
    paymentIntentId: null,
  });
  await a.save();
  const { rows } = await db.query(SPALTEN, ["num_nr_neu"]);
  assert.equal(rows[0].tenant_id, MANDANT);
  assert.equal(rows[0].status, "requested");
  assert.equal(rows[0].country, "DE");
});

test("Eine Nummer ohne Anbieter wird mit dem Standardanbieter angelegt", async () => {
  const { a, db } = await zweiInstanzen();
  a.load().numbers.push({ id: "num_nr_ohne", tenantId: MANDANT, e164: null, status: "requested" });
  await a.save();
  const { rows } = await db.query(SPALTEN, ["num_nr_ohne"]);
  assert.equal(rows[0].provider, "telnyx");
});

test("Die Aenderung der Nummer eines Mandanten beruehrt die Zeile eines anderen Mandanten nicht", async () => {
  const { a, zeile } = await zweiInstanzen();
  await aktivieren(a);
  const fremd = await zeile(FREMDE);
  assert.equal(fremd.status, "requested");
  assert.equal(fremd.tenant_id, ANDERER);
  assert.equal(fremd.e164, null);
  assert.equal((await zeile()).tenant_id, MANDANT);
});

test("Die Aenderung einer Nummer mit der Kennung eines fremden Mandanten ueberschreibt dessen Zeile nicht", async () => {
  const { a, zeile, eigene } = await zweiInstanzen();
  eigene(a, FREMDE).status = "failed";
  eigene(a, FREMDE).tenantId = MANDANT;
  await a.save();
  const fremd = await zeile(FREMDE);
  assert.equal(fremd.status, "requested");
  assert.equal(fremd.tenant_id, ANDERER);
});

test("Ein Schreibfehler laesst die Aenderung beim naechsten Speichern erneut versuchen", async () => {
  const { a, db, zeile } = await zweiInstanzen();
  await db.exec("ALTER TABLE number RENAME TO number_weg");
  const state = a.load();
  beginProvisioning(state, NUMMER);
  a.save();
  await assert.rejects(a.drainFlushes());
  await db.exec("ALTER TABLE number_weg RENAME TO number");
  await a.save();
  assert.equal((await zeile()).status, "provisioning");
});

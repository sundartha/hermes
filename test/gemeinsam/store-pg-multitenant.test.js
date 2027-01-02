import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultSettings } from "../../src/store/eingang.ts";
import { PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { NUMBER_STATUS, PROVISIONING_JOB_STATUS } from "../../src/begriffe/nummern.ts";
import { KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { BOOTSTRAP_TENANT_ID, demoCalendar, legeMandantAn, legeNummernAn, legeTerminAn, makePgStore, makePgTestStore } from "../pg-helpers.js";
import { PRICES, tokensOf } from "../_prices.js";
import { mandantZuAnmeldungIn } from "../helpers/mandant-zu-anmeldung.js";

const TENANT_B = "tenant_b";
const KUNDE_MIT_NUMMER = "kunde_mit_nummer";
const KUNDE_MIT_AUFTRAG = "kunde_mit_auftrag";
const ANDERER_KUNDE_MIT_AUFTRAG = "anderer_kunde_mit_auftrag";
const NUMMER_VON_B = "+49999000111";

async function reopen(db) {
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return store;
}

function makeNumberRow(overrides) {
  return {
    id: "num",
    e164: "+49900000000",
    tenantId: TENANT_B,
    provider: PROVIDER.TELNYX,
    status: NUMBER_STATUS.ACTIVE,
    providerNumberId: null,
    country: null,
    providerAgentPhoneNumberId: null,
    ...overrides,
  };
}

const VOLLE_NUMMER = makeNumberRow({
  id: "num_b_full",
  e164: "+49999000222",
  tenantId: KUNDE_MIT_NUMMER,
  providerNumberId: "prov-xyz",
  country: "FR",
  monthlyCostCents: 92,
});

const auftrag = (felder) => ({
  kind: "provision_number",
  status: PROVISIONING_JOB_STATUS.QUEUED,
  attempts: 0,
  lastError: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...felder,
});
const FREMDER_AUFTRAG = auftrag({ id: "job_anderer", numberId: "num_anderer", tenantId: ANDERER_KUNDE_MIT_AUFTRAG, idempotencyKey: "idem-o" });
const GESCHEITERTER_AUFTRAG = auftrag({
  id: "job_b",
  numberId: "num_b",
  tenantId: KUNDE_MIT_AUFTRAG,
  idempotencyKey: "idem-b",
  status: PROVISIONING_JOB_STATUS.FAILED,
  attempts: 1,
  lastError: "boom",
});

async function legeKundeBAn({ store, db }) {
  await legeMandantAn(store, TENANT_B, { firstName: "Maria", ownerName: "Maria", idpSubject: "sub-maria" });
  await store.setKycLevel(TENANT_B, KYC_LEVEL.CARD);
  await store.setTenantStripe(TENANT_B, { customerId: "cus_b", paymentMethodId: "pm_b", paymentMethodType: "card" });
  await legeNummernAn(db, { numbers: [makeNumberRow({ id: "num_von_b", e164: NUMMER_VON_B })] });
  await store.trackUsage(TENANT_B, tokensOf(1_000_000, 0), PRICES);
  await legeTerminAn(db, { tenantId: TENANT_B, title: "B-Termin", start: "2030-02-01T10:00:00.000Z", end: "2030-02-01T11:00:00.000Z" });
  await store.updateSettings(TENANT_B, { agentName: "B-Agent" });
}

async function legeAnrufeAn({ store }) {
  const anrufVonB = store.createCall({ direction: "inbound", from: "+49", to: NUMMER_VON_B, tenantId: TENANT_B });
  const anrufDesBetreibers = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(anrufVonB.id);
  await store.persistCall(anrufDesBetreibers.id);
  await store.addActionItem(anrufVonB.id, "B-Item");
  await store.addNotification("B-Notif", "x", anrufVonB.id);
  await store.addActionItem(anrufDesBetreibers.id, "Owner-Item");
  return { anrufVonB, anrufDesBetreibers };
}

const datenbank = await makePgTestStore();
await legeKundeBAn(datenbank);
const { anrufVonB, anrufDesBetreibers } = await legeAnrufeAn(datenbank);
await legeNummernAn(datenbank.db, { numbers: [VOLLE_NUMMER] });
await legeNummernAn(datenbank.db, {
  numbers: [
    makeNumberRow({ id: "num_anderer", e164: "+49999000333", tenantId: ANDERER_KUNDE_MIT_AUFTRAG }),
    makeNumberRow({ id: "num_b", e164: "+49999000444", tenantId: KUNDE_MIT_AUFTRAG }),
  ],
  provisioningJobs: [FREMDER_AUFTRAG, GESCHEITERTER_AUFTRAG],
});
const nachNeustart = await reopen(datenbank.db);

test("Nach einem Neustart hat jeder Kunde seine eigenen Einstellungen und seinen eigenen Kalender", async () => {
  assert.equal((await nachNeustart.kunde(TENANT_B)).settings.agentName, "B-Agent");
  assert.equal((await nachNeustart.kunde(BOOTSTRAP_TENANT_ID)).settings.agentName, defaultSettings().agentName);
  assert.deepEqual(
    (await nachNeustart.getCalendar(TENANT_B)).map((e) => e.title),
    ["B-Termin"],
  );
  assert.deepEqual(await nachNeustart.getCalendar(BOOTSTRAP_TENANT_ID), demoCalendar());
  assert.deepEqual((await nachNeustart.kunde("undefined")).settings, defaultSettings(), "keine Einstellungszeile unter dem Kunden undefined");
});

test("Nach einem Neustart steht der Verbrauch nur bei dem Kunden, der ihn verursacht hat", async () => {
  assert.equal((await nachNeustart.usageOf(TENANT_B)).inputTokens, 1_000_000);
  assert.equal((await nachNeustart.usageOf(BOOTSTRAP_TENANT_ID)).inputTokens, 0);
  assert.equal((await nachNeustart.usageOf("undefined")).inputTokens, 0, "kein Verbrauch unter dem Kunden undefined");
});

test("Nach einem Neustart findet Hermes den Kunden über seinen Namen, seine Anmeldung und seine Nummer", async () => {
  assert.equal((await nachNeustart.numberRecordByE164(NUMMER_VON_B))?.tenantId ?? null, TENANT_B);
  assert.equal((await nachNeustart.kunde(TENANT_B)).ownerName, "Maria");
  assert.equal(await mandantZuAnmeldungIn(nachNeustart)("sub-maria"), TENANT_B);
});

test("Nach einem Neustart hat jeder Kunde seine eigene KYC-Stufe und seine eigenen Zahlungsdaten", async () => {
  assert.equal((await nachNeustart.aboGelesen(TENANT_B)).felder.kycLevel, KYC_LEVEL.CARD);
  assert.equal(
    (await nachNeustart.aboGelesen(BOOTSTRAP_TENANT_ID)).felder.kycLevel,
    KYC_LEVEL.ID_VERIFIED,
    "den Betreiber stuft der Start auf id_verified ein",
  );
  assert.deepEqual((await nachNeustart.aboGelesen(TENANT_B)).stripe, { customerId: "cus_b", paymentMethodId: "pm_b", paymentMethodType: "card" });
  assert.equal((await nachNeustart.aboGelesen(BOOTSTRAP_TENANT_ID)).stripe.customerId ?? null, null);
});

test("Nach einem Neustart gehören Anrufe, Aufgaben und Meldungen dem Kunden, bei dem sie entstanden sind", async () => {
  assert.equal((await nachNeustart.leseCall(anrufVonB.id)).tenantId, TENANT_B);
  assert.equal((await nachNeustart.leseCall(anrufDesBetreibers.id)).tenantId, BOOTSTRAP_TENANT_ID);
  assert.deepEqual((await nachNeustart.exportTenantDataGelesen(BOOTSTRAP_TENANT_ID)).actionItems.map((a) => a.text), ["Owner-Item"]);
  assert.deepEqual((await nachNeustart.exportTenantDataGelesen(TENANT_B)).actionItems.map((a) => a.text), ["B-Item"]);
  assert.ok((await nachNeustart.exportTenantDataGelesen(TENANT_B)).notifications.some((n) => n.callId === anrufVonB.id && n.title === "B-Notif"));
});

test("Eine Nummer behält über einen Neustart alle Angaben, auch Land, Kennung beim Anbieter und Monatspreis", async () => {
  assert.deepEqual((await nachNeustart.nummernbildVon(KUNDE_MIT_NUMMER)).numbers, [VOLLE_NUMMER]);
});

test("Ein gescheiterter Nummernauftrag behält über einen Neustart alle Angaben und erscheint nur bei seinem Kunden", async () => {
  const auftraege = (await nachNeustart.nummernbildVon(KUNDE_MIT_AUFTRAG)).provisioningJobs;
  const fremde = (await nachNeustart.nummernbildVon(ANDERER_KUNDE_MIT_AUFTRAG)).provisioningJobs;

  assert.deepEqual(auftraege.map((j) => j.id), [GESCHEITERTER_AUFTRAG.id]);
  assert.deepEqual(fremde.map((j) => j.id), [FREMDER_AUFTRAG.id]);
  const [gelesen] = auftraege;
  assert.equal(gelesen.status, PROVISIONING_JOB_STATUS.FAILED);
  assert.equal(gelesen.attempts, 1);
  assert.equal(gelesen.lastError, "boom");
  assert.equal(gelesen.createdAt, GESCHEITERTER_AUFTRAG.createdAt);
  assert.equal(gelesen.numberId, "num_b");
  assert.equal(gelesen.idempotencyKey, "idem-b");
});

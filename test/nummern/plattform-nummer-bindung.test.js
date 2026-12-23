import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  registerTenant,
  platformNumberBindings,
  numberBusyReason,
  bindPlatformNumber,
  syncPlatformBindings,
  releaseNumber,
  tenantNumbersForErase,
  findNumber,
  eraseTenantData,
  unbindOwnPlatformBindings,
  unbindPlatformNumber,
  openPlatformBindingByPurpose,
} from "../../src/store/state-ops.js";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { PLATFORM_NUMBER_PURPOSE, NUMBER_HOLD_REASON, PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { releaseTenantNumbersOnErase, nummernFreigabe } from "../../src/nummern/eingang.ts";
import { runContractEndCleanupSweep } from "../../src/billing/eingang.ts";
import { derivePlatformNumberBindings } from "../../src/boot.js";
import { fakeProvisioner } from "../helpers.js";
import { makePgTestStore } from "../pg-helpers.js";
import { speicherMitNummern } from "../helpers/nummern-in-datenbank.js";

const ANI = "+15005550006";
const ALERT_SENDER = "+15005550007";
const CUSTOMER_DID = "+4915112345678";

const TWO_DERIVED_BINDINGS = 2;
const TWO_OPEN_BINDINGS_ON_ONE_NUMBER = 2;

const fakeAudit = () => ({
  records: [],
  record(entry) {
    this.records.push(entry);
    return Promise.resolve();
  },
});
const fakeLogger = () => ({ log: () => {}, warn: () => {} });

function seedTenantWithNumber({
  tenantId = "t1",
  e164 = CUSTOMER_DID,
  numberId = "n1",
  bound = false,
  bindingTenantId = null,
} = {}) {
  const state = makeDefaultState();
  registerTenant(state, tenantId);
  state.numbers.push({
    id: numberId,
    tenantId,
    e164,
    provider: PROVIDER.TELNYX,
    status: NUMBER_STATUS.ACTIVE,
    providerNumberId: `ext_${numberId}`,
  });
  state.numberAssignments.push({ id: `a_${numberId}`, numberId, tenantId, assignedAt: "x", releasedAt: null });
  if (bound)
    bindPlatformNumber(state, {
      e164,
      purpose: "outbound_ani",
      provider: PROVIDER.TELNYX,
      tenantId: bindingTenantId,
    });
  return state;
}

test("T1: releaseNumber auf gebundene Nummer wirft, Status+e164 bleiben unangetastet", () => {
  const state = seedTenantWithNumber({ bound: true });
  assert.throws(() => releaseNumber(state, "n1"), /platform_number_in_use/);
  assert.equal(findNumber(state, "n1").status, NUMBER_STATUS.ACTIVE);
  assert.equal(findNumber(state, "n1").e164, CUSTOMER_DID);
});

test("T3 (POSITIV-KONTROLLE, Pflicht): eine NICHT gebundene Nummer wird weiterhin normal freigegeben", () => {
  const state = seedTenantWithNumber({ bound: false });
  const number = releaseNumber(state, "n1");
  assert.equal(number.status, NUMBER_STATUS.RELEASED);
  assert.equal(number.e164, null);
  assert.notEqual(state.numberAssignments[0].releasedAt, null);
});

test("T5: tenantNumbersForErase liefert Koerbe - die gebundene Nummer fehlt nicht, sie steht in hold", () => {
  const state = seedTenantWithNumber({ bound: true, numberId: "n1", e164: ANI });
  state.numbers.push({
    id: "n2",
    tenantId: "t1",
    e164: CUSTOMER_DID,
    provider: PROVIDER.TELNYX,
    status: NUMBER_STATUS.ACTIVE,
    providerNumberId: "ext_n2",
  });
  const buckets = tenantNumbersForErase(state, "t1");
  assert.equal(buckets.hold.length, 1);
  const [held] = buckets.hold;
  assert.equal(held.number.id, "n1");
  assert.equal(held.reason, NUMBER_HOLD_REASON.PLATFORM_IN_USE);
  assert.deepEqual(buckets.release.map((number) => number.id), ["n2"]);
});

async function datenbankMitNummer({ bound = false, bindingTenantId = null } = {}) {
  return speicherMitNummern({
    nummern: [{ id: "n1", tenantId: "t1", e164: CUSTOMER_DID, provider: PROVIDER.TELNYX, providerNumberId: "ext_n1" }],
    bindungen: bound ? [{ id: "pnu_n1", e164: CUSTOMER_DID, purpose: "outbound_ani", tenantId: bindingTenantId }] : [],
  });
}

const nummernStatus = async (welt) => (await welt.nummernzeile("n1")).status;

const loescheFuer = (welt, { provisioner = fakeProvisioner(), audit = fakeAudit() } = {}) =>
  releaseTenantNumbersOnErase({ store: welt.store, provisioner, audit, logger: fakeLogger(), tenantId: "t1" });

test("T6: Orchestrator zaehlt HOLD als aborted, KEIN Provider-DELETE, GENAU EINE Audit-Zeile - keine E.164 im Detail", async () => {
  const welt = await datenbankMitNummer({ bound: true });
  const provisioner = fakeProvisioner();
  const audit = fakeAudit();
  const result = await loescheFuer(welt, { provisioner, audit });
  assert.deepEqual(result, { released: 0, aborted: 1 });
  assert.deepEqual(provisioner.log, []);
  const abortedRecords = audit.records.filter((record) => record.action === "did_release_aborted");
  assert.equal(abortedRecords.length, 1);
  assert.match(abortedRecords[0].detail, /grund=platform_number_in_use/);
  assert.doesNotMatch(abortedRecords[0].detail, /\+\d/, "keine E.164 im Audit-Detail");
  assert.equal(await nummernStatus(welt), NUMBER_STATUS.ACTIVE);
});

test("T7 (Orchestrator-Positiv-Kontrolle): ungebundene DID wird ganz normal freigegeben", async () => {
  const welt = await datenbankMitNummer();
  const provisioner = fakeProvisioner();
  const audit = fakeAudit();
  const result = await loescheFuer(welt, { provisioner, audit });
  assert.deepEqual(result, { released: 1, aborted: 0 });
  assert.deepEqual(provisioner.log, ["release:ext_n1"]);
  assert.ok(audit.records.some((record) => record.action === "did_released"));
  assert.equal(await nummernStatus(welt), NUMBER_STATUS.RELEASED);
});

test("T8: Kuendigung bleibt offen (numberReleasePending=true) bei gebundener DID; ungebunden schliesst", async () => {
  async function vertragsende(welt) {
    await welt.store.setTenantSubscription("t1", { dauerhaft: true, zustand: "beendet" });
    await welt.store.setContractEndCleanupPending("t1", { numberReleasePending: true });
    await runContractEndCleanupSweep({
      store: welt.store,
      numberProvisioner: fakeProvisioner(),
      nummernFreigabe,
      auditStore: fakeAudit(),
      logger: fakeLogger(),
    });
    return (await welt.store.tenantsPendingContractEndCleanup()).some((tenant) => tenant.id === "t1");
  }
  assert.equal(await vertragsende(await datenbankMitNummer({ bound: true })), true);
  assert.equal(await vertragsende(await datenbankMitNummer({ bound: false })), false);
});

test("T9 (DSGVO): Loeschung entfernt ALLE personenbezogenen Daten, die Nummer wird trotzdem gehalten (Bindung bleibt offen)", () => {
  const state = seedTenantWithNumber({ bound: true });
  state.calls.push({ id: "c1", tenantId: "t1", status: "completed", transcript: [] });
  state.tenants.find((tenant) => tenant.id === "t1").privateNumber = CUSTOMER_DID;

  eraseTenantData(state, "t1");

  assert.equal(state.calls.filter((call) => call.tenantId === "t1").length, 0);
  assert.ok(!state.tenants.find((tenant) => tenant.id === "t1")?.privateNumber, "privateNumber ist weg");
  assert.equal(findNumber(state, "n1").status, NUMBER_STATUS.ACTIVE);
  assert.equal(platformNumberBindings(state, ANI).length, 0);
  assert.equal(platformNumberBindings(state, findNumber(state, "n1").e164).length, 1, "Bindung bleibt offen");
});

test("T10: Unbind - eine Bindung, die dem freigebenden Tenant selbst gehoert, darf mit ihm gehen; die geteilte Plattform-ANI nicht", async () => {
  const own = seedTenantWithNumber({ bound: true, bindingTenantId: "t1" });
  assert.equal(numberBusyReason(own, findNumber(own, "n1"), { forTenantId: "t1" }), null);
  const provisioner = fakeProvisioner();
  const result = await loescheFuer(await datenbankMitNummer({ bound: true, bindingTenantId: "t1" }), { provisioner });
  assert.deepEqual(result, { released: 1, aborted: 0 });
  assert.deepEqual(provisioner.log, ["release:ext_n1"]);

  const sharedResult = await loescheFuer(await datenbankMitNummer({ bound: true, bindingTenantId: null }));
  assert.deepEqual(sharedResult, { released: 0, aborted: 1 });
});

test("T11: laufender Anruf auf der Nummer haelt (HOLD active_call_on_number); nach Call-Ende Freigabe laeuft durch", async () => {
  const welt = await datenbankMitNummer();
  const call = welt.store.createCall({ direction: "outbound", from: CUSTOMER_DID, to: "+491700000000", goal: "Test", tenantId: "t1", provider: "telnyx" });
  await welt.store.persistCall(call.id);
  const busyResult = await loescheFuer(welt);
  assert.deepEqual(busyResult, { released: 0, aborted: 1 });
  assert.equal(await nummernStatus(welt), NUMBER_STATUS.ACTIVE);

  await welt.store.endCallRecord(call.id, "completed");
  const freeResult = await loescheFuer(welt);
  assert.deepEqual(freeResult, { released: 1, aborted: 0 });
});

test("T12: Boot leitet ZWEI Bindungen ab (Alarm-Absender, Bootstrap-Halt), idempotent - zweimal ableiten liefert dieselben zwei offenen Bindungen", () => {
  const state = makeDefaultState();
  const alertSender = {
    id: "owner_n",
    tenantId: BOOTSTRAP_TENANT_ID,
    e164: ALERT_SENDER,
    provider: PROVIDER.TELNYX,
    status: NUMBER_STATUS.ACTIVE,
    providerNumberId: "ext_owner",
  };
  const store = { load: () => state, save: () => {} };
  const first = derivePlatformNumberBindings({ store, alertSender });
  assert.equal(first.length, TWO_DERIVED_BINDINGS);
  const second = derivePlatformNumberBindings({ store, alertSender });
  assert.equal(second.length, TWO_DERIVED_BINDINGS);
  assert.deepEqual(
    first.map((binding) => binding.id).sort(),
    second.map((binding) => binding.id).sort(),
  );
  assert.ok(
    state.platformNumberUse.some(
      (binding) =>
        binding.purpose === PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER &&
        binding.e164 === ALERT_SENDER &&
        binding.releasedAt === null,
    ),
  );
});

test("T13: ANI-Wechsel schliesst die alte Bindung - der Rueckbau-Hebel funktioniert wirklich", () => {
  const state = makeDefaultState();
  syncPlatformBindings(state, [{ purpose: "outbound_ani", e164: ANI, provider: PROVIDER.TELNYX }]);
  const firstOpen = state.platformNumberUse.find(
    (binding) => binding.purpose === "outbound_ani" && binding.releasedAt === null,
  );
  assert.equal(firstOpen.e164, ANI);

  syncPlatformBindings(state, [
    { purpose: "outbound_ani", e164: CUSTOMER_DID, provider: PROVIDER.TELNYX },
  ]);
  const oldBinding = state.platformNumberUse.find((binding) => binding.id === firstOpen.id);
  assert.notEqual(oldBinding.releasedAt, null, "alte Bindung ist geschlossen");
  const openOnes = state.platformNumberUse.filter(
    (binding) => binding.purpose === "outbound_ani" && binding.releasedAt === null,
  );
  assert.equal(openOnes.length, 1);
  assert.equal(openOnes[0].e164, CUSTOMER_DID);
});

test("T14: Freigabe setzt e164=NULL - dieselbe Nummer ist danach erneut beschaffbar (kein UNIQUE-Konflikt)", () => {
  const state = seedTenantWithNumber({ bound: false });
  releaseNumber(state, "n1");
  assert.equal(findNumber(state, "n1").e164, null);
  state.numbers.push({
    id: "n1_rebuy",
    tenantId: "t1",
    e164: CUSTOMER_DID,
    provider: PROVIDER.TELNYX,
    status: NUMBER_STATUS.ACTIVE,
    providerNumberId: "ext_rebuy",
  });
  assert.equal(state.numbers.filter((number) => number.e164 === CUSTOMER_DID).length, 1);
});

test("T16 (E1-01, Regression): eine Nummer mit ZWEI gleichzeitig offenen Bindungen (eigene + geteilte Plattform-ANI) haelt - die eigene reicht NICHT, um die geteilte zu entschaerfen", () => {
  const state = seedTenantWithNumber({ bound: true, bindingTenantId: "t1" });
  const e164 = findNumber(state, "n1").e164;
  bindPlatformNumber(state, {
    e164,
    purpose: PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER,
    provider: PROVIDER.TELNYX,
    tenantId: null,
  });
  assert.equal(platformNumberBindings(state, e164).length, TWO_OPEN_BINDINGS_ON_ONE_NUMBER, "beide Bindungen sind offen");
  assert.equal(
    numberBusyReason(state, findNumber(state, "n1"), { forTenantId: "t1" }),
    NUMBER_HOLD_REASON.PLATFORM_IN_USE,
    "die geteilte Bindung haelt trotz eigener Bindung auf derselben Nummer",
  );
});

const BINDUNGEN_SQL = "SELECT id, released_at IS NULL AS offen FROM platform_number_use ORDER BY id";

test("T17 (E1-02/E1-03, Regression): scheitert das Schreiben der Freigabe NACH dem Provider-DELETE (fremde Bindung waehrend des Netz-Aufrufs), bricht performNumberRelease sauber ab - die Nummer bleibt aktiv, die eigene Bindung bleibt geschlossen, GENAU EINE ABORTED-Audit-Zeile, kein unhandled throw", async () => {
  const welt = await datenbankMitNummer({ bound: true, bindingTenantId: "t1" });
  const provisioner = fakeProvisioner({
    async releaseNumber() {
      await welt.db.query("INSERT INTO platform_number_use (id, e164, purpose, provider, tenant_id) VALUES ('pnu_rennen', $1, 'ani_override', 'telnyx', NULL)", [CUSTOMER_DID]);
    },
  });
  const audit = fakeAudit();
  const result = await loescheFuer(welt, { provisioner, audit });
  assert.deepEqual(result, { released: 0, aborted: 1 }, "kein unhandled throw beendet den Lauf");
  assert.equal(await nummernStatus(welt), NUMBER_STATUS.ACTIVE);
  assert.deepEqual(
    (await welt.db.query(BINDUNGEN_SQL)).rows,
    [{ id: "pnu_n1", offen: false }, { id: "pnu_rennen", offen: true }],
    "die eigene Bindung bleibt geschlossen, denn die Nummer ist beim Anbieter schon geloescht; die fremde bleibt offen",
  );
  const abortedRecords = audit.records.filter((record) => record.action === "did_release_aborted");
  assert.equal(abortedRecords.length, 1, "GENAU EINE Audit-Zeile, keine Doppelbuchung");
  assert.match(abortedRecords[0].detail, /grund=store_mutation_nach_delete/);
  assert.doesNotMatch(abortedRecords[0].detail, /\+\d/, "keine E.164 im Audit-Detail");
});

test("T21 (E1-S2-3, Regression): das Eigentums-Praedikat kommt fuer numberBusyReason UND unbindOwnPlatformBindings aus DERSELBEN Quelle - fuer eine echte tenantId stimmen beide ueberein, statt kopiert auseinanderzulaufen", () => {
  const own = seedTenantWithNumber({ bound: true, bindingTenantId: "t1" });
  const ownNumber = findNumber(own, "n1");
  assert.equal(numberBusyReason(own, ownNumber, { forTenantId: "t1" }), null, "eigene Bindung blockiert nicht");
  const closedOwn = unbindOwnPlatformBindings(own, ownNumber);
  assert.equal(closedOwn.length, 1, "unbindOwnPlatformBindings schliesst dieselbe Bindung als eigene");

  const state = makeDefaultState();
  bindPlatformNumber(state, { e164: ANI, purpose: "outbound_ani", provider: PROVIDER.TELNYX, tenantId: null });
  const hypotheticalNumber = { e164: ANI, tenantId: null };
  assert.equal(
    numberBusyReason(state, hypotheticalNumber, { forTenantId: null }),
    NUMBER_HOLD_REASON.PLATFORM_IN_USE,
    "forTenantId=null: dokumentierte Sonderregel des Aufrufers, jede Bindung ist fremd",
  );
  const closedShared = unbindOwnPlatformBindings(state, hypotheticalNumber);
  assert.equal(
    closedShared.length,
    1,
    "bindingBelongsTo(binding{tenantId:null}, null) ist wahr - EINE Quelle statt zwei Kopien",
  );
});

const SECOND_DID = "+4915198765432";
const UNRELATED_DID = "+4915155500000";
const OUTBOUND_ANI_BINDING = {
  purpose: "outbound_ani",
  provider: PROVIDER.TELNYX,
};
const ALERT_SENDER_BINDING = {
  purpose: PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER,
  provider: PROVIDER.TELNYX,
};

test("bindPlatformNumber gibt die neue Bindung mit Kennung pnu_ zurueck und legt sie im Zustand ab", () => {
  const state = makeDefaultState();
  const binding = bindPlatformNumber(state, { e164: ANI, ...OUTBOUND_ANI_BINDING });
  assert.ok(binding.id.startsWith("pnu_"));
  assert.equal(binding, state.platformNumberUse[0]);
  assert.equal(binding.e164, ANI);
  assert.equal(binding.purpose, "outbound_ani");
  assert.equal(binding.releasedAt, null);
});

test("bindPlatformNumber legt fuer denselben Zweck auf einer anderen Nummer eine eigene Bindung an", () => {
  const state = makeDefaultState();
  const first = bindPlatformNumber(state, { e164: ANI, ...OUTBOUND_ANI_BINDING });
  const second = bindPlatformNumber(state, { e164: SECOND_DID, ...OUTBOUND_ANI_BINDING });
  assert.notEqual(second, first);
  assert.equal(second.e164, SECOND_DID);
  assert.equal(state.platformNumberUse.length, 2);
  assert.equal(bindPlatformNumber(state, { e164: ANI, ...OUTBOUND_ANI_BINDING }), first);
});

test("unbindPlatformNumber schliesst nur die Bindung der genannten Nummer und gibt sie zurueck", () => {
  const state = makeDefaultState();
  const bound = bindPlatformNumber(state, { e164: ANI, ...OUTBOUND_ANI_BINDING });
  assert.equal(unbindPlatformNumber(state, { e164: SECOND_DID, purpose: bound.purpose }), null);
  assert.equal(bound.releasedAt, null);
  const closed = unbindPlatformNumber(state, { e164: ANI, purpose: bound.purpose });
  assert.equal(closed, bound);
  assert.equal(typeof closed.releasedAt, "string");
  assert.equal(unbindPlatformNumber(state, { e164: ANI, purpose: bound.purpose }), null);
});

test("openPlatformBindingByPurpose findet nur die offene Bindung genau dieses Zwecks", () => {
  const state = makeDefaultState();
  bindPlatformNumber(state, { e164: ANI, ...OUTBOUND_ANI_BINDING });
  unbindPlatformNumber(state, { e164: ANI, purpose: "outbound_ani" });
  const alertBinding = bindPlatformNumber(state, { e164: ALERT_SENDER, ...ALERT_SENDER_BINDING });
  assert.equal(openPlatformBindingByPurpose(state, "outbound_ani"), undefined);
  assert.equal(openPlatformBindingByPurpose(state, PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER), alertBinding);
});

test("numberBusyReason meldet einen aktiven Anruf nur, wenn die Nummer Anrufer oder Angerufene ist", () => {
  const number = { e164: CUSTOMER_DID, tenantId: "t1" };
  const reasonWith = (call) => {
    const state = makeDefaultState();
    state.calls.push({ id: "c1", tenantId: "t1", ...call });
    return numberBusyReason(state, number, { forTenantId: "t1" });
  };
  assert.equal(reasonWith({ status: "active", from: UNRELATED_DID, to: SECOND_DID }), null);
  assert.equal(reasonWith({ status: "completed", from: CUSTOMER_DID, to: SECOND_DID }), null);
  assert.equal(reasonWith({ status: "completed", from: SECOND_DID, to: CUSTOMER_DID }), null);
  assert.equal(
    reasonWith({ status: "active", from: CUSTOMER_DID, to: SECOND_DID }),
    NUMBER_HOLD_REASON.ACTIVE_CALL,
  );
  assert.equal(
    reasonWith({ status: "active", from: SECOND_DID, to: CUSTOMER_DID }),
    NUMBER_HOLD_REASON.ACTIVE_CALL,
  );
});

test("unbindOwnPlatformBindings schliesst nur Bindungen des eigenen Mandanten und nichts ohne Nummer", () => {
  const state = makeDefaultState();
  const own = bindPlatformNumber(state, { e164: CUSTOMER_DID, tenantId: "t1", ...OUTBOUND_ANI_BINDING });
  const foreign = bindPlatformNumber(state, { e164: CUSTOMER_DID, tenantId: "t2", ...ALERT_SENDER_BINDING });
  assert.deepEqual(unbindOwnPlatformBindings(state, { e164: null, tenantId: "t1" }), []);
  assert.equal(own.releasedAt, null);
  assert.deepEqual(unbindOwnPlatformBindings(state, { e164: CUSTOMER_DID, tenantId: "t1" }), [own]);
  assert.equal(typeof own.releasedAt, "string");
  assert.equal(foreign.releasedAt, null);
});

test("syncPlatformBindings gibt nur die offenen Bindungen zurueck", () => {
  const state = makeDefaultState();
  syncPlatformBindings(state, [{ e164: ANI, ...OUTBOUND_ANI_BINDING }]);
  const open = syncPlatformBindings(state, [{ e164: SECOND_DID, ...OUTBOUND_ANI_BINDING }]);
  assert.equal(state.platformNumberUse.length, 2);
  assert.deepEqual(open.map((binding) => binding.e164), [SECOND_DID]);
});

test("T21: Bootstrap-Nummer ohne Anbieter - die Halt-Bindung nimmt den Standardanbieter und der Postgres-Flush bleibt grün", async () => {
  const { store } = await makePgTestStore();
  const zustand = store.load();
  const alertSender = {
    id: "num_ohne_anbieter",
    e164: ALERT_SENDER,
    tenantId: BOOTSTRAP_TENANT_ID,
    status: NUMBER_STATUS.ACTIVE,
    providerNumberId: "ext_ohne_anbieter",
  };
  derivePlatformNumberBindings({ store, alertSender });
  await store.drainFlushes();
  const halt = zustand.platformNumberUse.find(
    (binding) => binding.purpose === "bootstrap_number_hold" && binding.releasedAt === null,
  );
  assert.equal(halt.provider, PROVIDER.TELNYX);
});

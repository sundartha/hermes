import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  registerTenant,
  platformNumberBindings,
  numberBusyReason,
  releaseNumber,
  tenantNumbersForErase,
  findNumber,
  eraseTenantData,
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

let bindungsNummer = 0;
function bindung({ e164, purpose = "outbound_ani", tenantId = null, releasedAt = null }) {
  bindungsNummer += 1;
  return {
    id: `pnu_bild_${bindungsNummer}`, e164, purpose, provider: PROVIDER.TELNYX, tenantId,
    providerNumberId: null, boundAt: "2026-01-01T00:00:00.000Z", releasedAt, note: null,
  };
}

const BINDUNGEN_JE_ZWECK_SQL = "SELECT e164, purpose, provider, tenant_id, released_at IS NULL AS offen FROM platform_number_use ORDER BY purpose, e164";

async function bindungenIn(db) {
  return (await db.query(BINDUNGEN_JE_ZWECK_SQL)).rows.map((zeile) => ({ ...zeile }));
}

function seedTenantWithNumber({
  tenantId = "t1",
  e164 = CUSTOMER_DID,
  numberId = "n1",
  bound = false,
  bindingTenantId = null,
} = {}) {
  const state = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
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
  state.platformNumberUse = bound ? [bindung({ e164, tenantId: bindingTenantId })] : [];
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

test("T9 (DSGVO): Loeschung entfernt die Anrufe des Kunden, die Nummer wird trotzdem gehalten (Bindung bleibt offen)", () => {
  const state = seedTenantWithNumber({ bound: true });
  state.calls.push({ id: "c1", tenantId: "t1", status: "completed", transcript: [] });

  eraseTenantData(state, "t1");

  assert.equal(state.calls.filter((call) => call.tenantId === "t1").length, 0);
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

test("T12: Boot leitet ZWEI Bindungen ab (Alarm-Absender, Bootstrap-Halt), idempotent - zweimal ableiten liefert dieselben zwei offenen Bindungen", async () => {
  const { store, db } = await makePgTestStore();
  const alertSender = {
    id: "owner_n",
    tenantId: BOOTSTRAP_TENANT_ID,
    e164: ALERT_SENDER,
    provider: PROVIDER.TELNYX,
    status: NUMBER_STATUS.ACTIVE,
    providerNumberId: "ext_owner",
  };
  const first = await derivePlatformNumberBindings({ store, alertSender });
  assert.equal(first.length, TWO_DERIVED_BINDINGS);
  const second = await derivePlatformNumberBindings({ store, alertSender });
  assert.equal(second.length, TWO_DERIVED_BINDINGS);
  assert.deepEqual(
    first.map((binding) => binding.id).sort(),
    second.map((binding) => binding.id).sort(),
  );
  const zeilen = await bindungenIn(db);
  assert.equal(zeilen.length, TWO_DERIVED_BINDINGS, "zweimal ableiten legt keine zweiten Zeilen an");
  assert.ok(
    zeilen.some((zeile) => zeile.purpose === PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER && zeile.e164 === ALERT_SENDER && zeile.offen),
  );
});

test("T13: ANI-Wechsel schliesst die alte Bindung - der Rueckbau-Hebel funktioniert wirklich", async () => {
  const { store, db } = await makePgTestStore();
  const zuerst = await store.plattformBindungenAbgleichen([{ purpose: "outbound_ani", e164: ANI, provider: PROVIDER.TELNYX }]);
  assert.deepEqual(zuerst.map((binding) => binding.e164), [ANI]);

  const danach = await store.plattformBindungenAbgleichen([{ purpose: "outbound_ani", e164: CUSTOMER_DID, provider: PROVIDER.TELNYX }]);
  assert.deepEqual(danach.map((binding) => binding.e164), [CUSTOMER_DID], "nur die neue Bindung ist offen");
  assert.deepEqual(
    (await bindungenIn(db)).map(({ e164, offen }) => [e164, offen]),
    [[ANI, false], [CUSTOMER_DID, true]],
    "alte Bindung ist geschlossen",
  );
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
  state.platformNumberUse.push(bindung({ e164, purpose: PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER }));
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

test("T21 (E1-S2-3, Regression): das Eigentums-Praedikat kommt fuer numberBusyReason UND das Schliessen der eigenen Bindungen aus DERSELBEN Quelle - fuer eine echte tenantId stimmen beide ueberein, statt kopiert auseinanderzulaufen", async () => {
  const own = seedTenantWithNumber({ bound: true, bindingTenantId: "t1" });
  const ownNumber = findNumber(own, "n1");
  assert.equal(numberBusyReason(own, ownNumber, { forTenantId: "t1" }), null, "eigene Bindung blockiert nicht");
  const eigene = await speicherMitNummern({ bindungen: [{ id: "pnu_eigen", e164: CUSTOMER_DID, tenantId: "t1" }] });
  const closedOwn = await eigene.store.eigenePlattformBindungenSchliessen(ownNumber);
  assert.equal(closedOwn.length, 1, "das Schliessen der eigenen Bindungen nimmt dieselbe Bindung als eigene");

  const state = { calls: [], platformNumberUse: [bindung({ e164: ANI })] };
  const hypotheticalNumber = { e164: ANI, tenantId: null };
  assert.equal(
    numberBusyReason(state, hypotheticalNumber, { forTenantId: null }),
    NUMBER_HOLD_REASON.PLATFORM_IN_USE,
    "forTenantId=null: dokumentierte Sonderregel des Aufrufers, jede Bindung ist fremd",
  );
  const geteilt = await speicherMitNummern({ bindungen: [{ id: "pnu_geteilt", e164: ANI, tenantId: null }] });
  const closedShared = await geteilt.store.eigenePlattformBindungenSchliessen(hypotheticalNumber);
  assert.equal(
    closedShared.length,
    1,
    "eine Bindung ohne Mandant gehoert einer Nummer ohne Mandant - EINE Quelle statt zwei Kopien",
  );
});

const SECOND_DID = "+4915198765432";
const UNRELATED_DID = "+4915155500000";
const OUTBOUND_ANI_BINDING = {
  purpose: "outbound_ani",
  provider: PROVIDER.TELNYX,
};
test("Abgleich gibt eine neue Bindung mit Kennung pnu_ zurueck und legt sie in der Tabelle an", async () => {
  const { store, db } = await makePgTestStore();
  const [binding] = await store.plattformBindungenAbgleichen([{ e164: ANI, ...OUTBOUND_ANI_BINDING }]);
  assert.ok(binding.id.startsWith("pnu_"));
  assert.equal(binding.e164, ANI);
  assert.equal(binding.purpose, "outbound_ani");
  assert.equal(binding.releasedAt, null);
  assert.deepEqual((await bindungenIn(db)).map(({ e164, offen }) => [e164, offen]), [[ANI, true]]);
});

test("openPlatformBindingByPurpose findet nur die offene Bindung genau dieses Zwecks", () => {
  const alertBinding = bindung({ e164: ALERT_SENDER, purpose: PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER });
  const state = {
    platformNumberUse: [bindung({ e164: ANI, releasedAt: "2026-01-02T00:00:00.000Z" }), alertBinding],
  };
  assert.equal(openPlatformBindingByPurpose(state, "outbound_ani"), undefined);
  assert.equal(openPlatformBindingByPurpose(state, PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER), alertBinding);
});

test("numberBusyReason meldet einen aktiven Anruf nur, wenn die Nummer Anrufer oder Angerufene ist", () => {
  const number = { e164: CUSTOMER_DID, tenantId: "t1" };
  const reasonWith = (call) => {
    const state = { calls: [{ id: "c1", tenantId: "t1", ...call }], platformNumberUse: [] };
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

test("Schliessen der eigenen Bindungen nimmt nur Bindungen des eigenen Mandanten und nichts ohne Nummer", async () => {
  const { store, db } = await speicherMitNummern({
    bindungen: [
      { id: "pnu_eigen", e164: CUSTOMER_DID, tenantId: "t1" },
      { id: "pnu_fremd", e164: CUSTOMER_DID, purpose: PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER, tenantId: "t2" },
    ],
  });
  assert.deepEqual(await store.eigenePlattformBindungenSchliessen({ e164: null, tenantId: "t1" }), []);
  const geschlossen = await store.eigenePlattformBindungenSchliessen({ e164: CUSTOMER_DID, tenantId: "t1" });
  assert.deepEqual(geschlossen.map((binding) => binding.id), ["pnu_eigen"]);
  assert.equal(typeof geschlossen[0].releasedAt, "string");
  assert.deepEqual(
    (await bindungenIn(db)).map(({ tenant_id: tenantId, offen }) => [tenantId, offen]),
    [["t2", true], ["t1", false]],
  );
});

test("Abgleich gibt nur die offenen Bindungen zurueck", async () => {
  const { store, db } = await makePgTestStore();
  await store.plattformBindungenAbgleichen([{ e164: ANI, ...OUTBOUND_ANI_BINDING }]);
  const open = await store.plattformBindungenAbgleichen([{ e164: SECOND_DID, ...OUTBOUND_ANI_BINDING }]);
  assert.equal((await bindungenIn(db)).length, 2);
  assert.deepEqual(open.map((binding) => binding.e164), [SECOND_DID]);
});

test("T21: Bootstrap-Nummer ohne Anbieter - die Halt-Bindung nimmt den Standardanbieter und steht so in der Tabelle", async () => {
  const { store, db } = await makePgTestStore();
  const alertSender = {
    id: "num_ohne_anbieter",
    e164: ALERT_SENDER,
    tenantId: BOOTSTRAP_TENANT_ID,
    status: NUMBER_STATUS.ACTIVE,
    providerNumberId: "ext_ohne_anbieter",
  };
  await derivePlatformNumberBindings({ store, alertSender });
  const halt = (await bindungenIn(db)).find((zeile) => zeile.purpose === "bootstrap_number_hold" && zeile.offen);
  assert.equal(halt.provider, PROVIDER.TELNYX);
});

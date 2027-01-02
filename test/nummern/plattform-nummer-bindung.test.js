import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDefaultState } from "../gemeinsam/anrufzustand.js";
import { numberBusyReason, tenantNumbersForErase } from "../../src/nummern/nummern-regeln.ts";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { PLATFORM_NUMBER_PURPOSE, NUMBER_HOLD_REASON, PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { BOOTSTRAP_TENANT_ID, TENANT_STATUS } from "../../src/begriffe/mandant.ts";
import { releaseTenantNumbersOnErase, nummernFreigabe } from "../../src/nummern/eingang.ts";
import { runContractEndCleanupSweep } from "../../src/billing/eingang.ts";
import { derivePlatformNumberBindings } from "../../src/boot.ts";
import { fakeProvisioner, fakeSipRegistrar } from "../helpers.js";
import { makePgTestStore } from "../pg-helpers.js";
import { speicherMitNummern } from "../helpers/nummern-in-datenbank.js";

const ANI = "+15005550006";
const ALERT_SENDER = "+15005550007";
const CUSTOMER_DID = "+4915112345678";

const TWO_DERIVED_BINDINGS = 2;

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
  const state = { ...makeDefaultState(), numbers: [], provisioningJobs: [] };
  state.tenants.push({ id: tenantId, status: TENANT_STATUS.ACTIVE });
  state.numbers.push({
    id: numberId,
    tenantId,
    e164,
    provider: PROVIDER.TELNYX,
    status: NUMBER_STATUS.ACTIVE,
    providerNumberId: `ext_${numberId}`,
  });
  state.platformNumberUse = bound ? [bindung({ e164, tenantId: bindingTenantId })] : [];
  return state;
}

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
    nummern: [{ id: "n1", tenantId: "t1", e164: CUSTOMER_DID, provider: PROVIDER.TELNYX, providerNumberId: "ext_n1", providerAgentPhoneNumberId: "phnum_n1" }],
    bindungen: bound ? [{ id: "pnu_n1", e164: CUSTOMER_DID, purpose: "outbound_ani", tenantId: bindingTenantId }] : [],
  });
}

const nummernStatus = async (welt) => (await welt.nummernzeile("n1")).status;

const loescheFuer = (welt, { provisioner = fakeProvisioner(), audit = fakeAudit(), sipRegistrar } = {}) =>
  releaseTenantNumbersOnErase({ store: welt.store, provisioner, audit, logger: fakeLogger(), sipRegistrar, tenantId: "t1" });

test("T6: Orchestrator zaehlt HOLD als aborted, KEIN Provider-DELETE, KEIN Loeschversuch der Registrierung, GENAU EINE Audit-Zeile - keine E.164 im Detail", async () => {
  const welt = await datenbankMitNummer({ bound: true });
  const provisioner = fakeProvisioner();
  const audit = fakeAudit();
  const sipRegistrar = fakeSipRegistrar();
  const result = await loescheFuer(welt, { provisioner, audit, sipRegistrar });
  assert.deepEqual(result, { released: 0, aborted: 1 });
  assert.deepEqual(provisioner.log, []);
  assert.deepEqual(sipRegistrar.removeCalls, [], "die Registrierung bei ElevenLabs bleibt bestehen");
  const abortedRecords = audit.records.filter((record) => record.action === "did_release_aborted");
  assert.equal(abortedRecords.length, 1);
  assert.match(abortedRecords[0].detail, /grund=platform_number_in_use/);
  assert.doesNotMatch(abortedRecords[0].detail, /\+\d/, "keine E.164 im Audit-Detail");
  assert.equal(await nummernStatus(welt), NUMBER_STATUS.ACTIVE);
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

test("T9 (DSGVO): Loeschung entfernt die Anrufe des Kunden, die Nummer wird trotzdem gehalten (Bindung bleibt offen)", async () => {
  const welt = await datenbankMitNummer({ bound: true });
  await welt.db.query("SELECT set_config('app.current_tenant', 't1', false)");
  await welt.db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at) VALUES ('c1', 't1', 'tok_c1', 'outbound', 'completed', now()::text)`,
  );

  const removed = await welt.store.anrufeDesKundenLoeschen("t1");

  assert.equal(removed.calls, 1, "der Anruf des Kunden ist geloescht");
  assert.deepEqual((await welt.db.query("SELECT id FROM call WHERE tenant_id = 't1'")).rows, []);
  assert.equal(await nummernStatus(welt), NUMBER_STATUS.ACTIVE, "die Nummer bleibt aktiv");
  assert.deepEqual(
    (await bindungenIn(welt.db)).map((zeile) => [zeile.e164, zeile.offen]),
    [[CUSTOMER_DID, true]],
    "Bindung bleibt offen",
  );
});

test("T10: gehoert die Bindung dem Kunden selbst, wird seine Nummer mit ihm freigegeben", async () => {
  const provisioner = fakeProvisioner();
  const result = await loescheFuer(await datenbankMitNummer({ bound: true, bindingTenantId: "t1" }), { provisioner });
  assert.deepEqual(result, { released: 1, aborted: 0 });
  assert.deepEqual(provisioner.log, ["release:ext_n1"]);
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

const SECOND_DID = "+4915198765432";
const UNRELATED_DID = "+4915155500000";
const EIGENE_BINDUNG = bindung({ e164: CUSTOMER_DID, tenantId: "t1" });
const FREMDE_BINDUNG = bindung({ e164: CUSTOMER_DID, tenantId: "t2" });
const GETEILTE_BINDUNG = bindung({ e164: CUSTOMER_DID, purpose: PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER });

for (const { fall, anrufe = [], bindungen = [], mandant = "t1", grund } of [
  { fall: "ein laufender Anruf auf einer anderen Nummer haelt sie nicht", anrufe: [{ status: "active", from: UNRELATED_DID, to: SECOND_DID }], grund: null },
  { fall: "ein beendeter Anruf von ihr haelt sie nicht", anrufe: [{ status: "completed", from: CUSTOMER_DID, to: SECOND_DID }], grund: null },
  { fall: "ein beendeter Anruf an sie haelt sie nicht", anrufe: [{ status: "completed", from: SECOND_DID, to: CUSTOMER_DID }], grund: null },
  { fall: "ein laufender Anruf von ihr haelt sie", anrufe: [{ status: "active", from: CUSTOMER_DID, to: SECOND_DID }], grund: "active_call_on_number" },
  { fall: "ein laufender Anruf an sie haelt sie", anrufe: [{ status: "active", from: SECOND_DID, to: CUSTOMER_DID }], grund: "active_call_on_number" },
  { fall: "nur die eigene Bindung des Kunden haelt sie nicht", bindungen: [EIGENE_BINDUNG], grund: null },
  { fall: "eine geteilte Bindung der Plattform haelt sie", bindungen: [GETEILTE_BINDUNG], grund: "platform_number_in_use" },
  { fall: "die Bindung eines anderen Kunden haelt sie", bindungen: [FREMDE_BINDUNG], grund: "platform_number_in_use" },
  { fall: "neben der eigenen haelt die geteilte Bindung sie trotzdem", bindungen: [EIGENE_BINDUNG, GETEILTE_BINDUNG], grund: "platform_number_in_use" },
  { fall: "ohne freigebenden Kunden haelt jede Bindung sie", bindungen: [EIGENE_BINDUNG], mandant: null, grund: "platform_number_in_use" },
]) {
  test(`Freigabe einer Kundennummer: ${fall}`, () => {
    const bild = { calls: anrufe, platformNumberUse: bindungen };
    assert.equal(numberBusyReason(bild, { e164: CUSTOMER_DID, tenantId: "t1" }, { forTenantId: mandant }), grund);
  });
}

test("Schliessen der eigenen Bindungen nimmt nur Bindungen des eigenen Mandanten und nichts ohne Nummer", async () => {
  const { store, db } = await speicherMitNummern({
    bindungen: [
      { id: "pnu_eigen", e164: CUSTOMER_DID, tenantId: "t1" },
      { id: "pnu_fremd", e164: CUSTOMER_DID, purpose: PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER, tenantId: "t2" },
      { id: "pnu_plattform", e164: CUSTOMER_DID, purpose: "outbound_ani", tenantId: null },
    ],
  });
  assert.deepEqual(await store.eigenePlattformBindungenSchliessen({ e164: null, tenantId: "t1" }), []);
  const geschlossen = await store.eigenePlattformBindungenSchliessen({ e164: CUSTOMER_DID, tenantId: "t1" });
  assert.deepEqual(geschlossen.map((binding) => binding.id), ["pnu_eigen"]);
  assert.equal(typeof geschlossen[0].releasedAt, "string");
  assert.deepEqual(
    Object.fromEntries((await bindungenIn(db)).map(({ tenant_id: tenantId, offen }) => [tenantId ?? "Plattform", offen])),
    { t1: false, t2: true, Plattform: true },
  );
});

for (const { fall, anbieter } of [
  { fall: "ohne Anbieter", anbieter: undefined },
  { fall: "mit leerem Anbieter", anbieter: "" },
]) {
  test(`T21: Bootstrap-Nummer ${fall} - die Halt-Bindung nimmt den Standardanbieter und steht so in der Tabelle`, async () => {
    const { store, db } = await makePgTestStore();
    const alertSender = {
      id: "num_ohne_anbieter",
      e164: ALERT_SENDER,
      provider: anbieter,
      tenantId: BOOTSTRAP_TENANT_ID,
      status: NUMBER_STATUS.ACTIVE,
      providerNumberId: "ext_ohne_anbieter",
    };
    await derivePlatformNumberBindings({ store, alertSender });
    const halt = (await bindungenIn(db)).find((zeile) => zeile.purpose === "bootstrap_number_hold" && zeile.offen);
    assert.equal(halt.provider, PROVIDER.TELNYX);
  });
}

test("Ohne aktive Bootstrap-Nummer legt der Start keine Plattform-Bindung an", async () => {
  const { store, db } = await makePgTestStore();
  await derivePlatformNumberBindings({ store, alertSender: null });
  assert.deepEqual(await bindungenIn(db), []);
});

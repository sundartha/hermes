import { EventEmitter } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleProvisionJob, makeMemoryQueue, makeProvisioningOrchestrator, resolveProvisionRetry } from "../../src/nummern/eingang.ts";
import { findNumber } from "../../src/begriffe/eingang.ts";
import { NUMBER_STATUS, PROVISIONING_JOB_STATUS } from "../../src/begriffe/nummern.ts";
import { PROVISION_NUMBER_JOB } from "../../src/begriffe/nummern-vergabe.ts";
import { config } from "../../src/config.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { mitAusgang } from "../gemeinsam/auftrag-ausgang.js";
import { fakeProvisioner, makeConfigOverrides } from "../helpers.js";
import { auftraegeIn, legeMandantAn, nummernIn, speicherMitNummern, warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const { withConfigOverrides } = makeConfigOverrides(config);
const aenderungen = new EventEmitter();

async function kaufeUndMelde(...auftrag) {
  const ergebnis = await handleProvisionJob(...auftrag);
  aenderungen.emit("aenderung");
  return ergebnis;
}

function makeNumber(id, tenantId) {
  return { id, tenantId, status: NUMBER_STATUS.PROVISIONING, e164: null, country: "DE" };
}

function meteringStub() {
  const belege = [];
  return {
    belege,
    recordNumberMonthMeter(number, nowIso) {
      belege.push([number, nowIso]);
    },
    recordDueNumberMonthMeters: () => ({ faellig: 0, gebucht: 0, ohnePreis: 0, fehler: 0 }),
    nachzuholendeMandanten: () => [],
  };
}

const ruhig = (t) => t.mock.method(console, "error", () => {});

function warteschlangeFaelltAus(t, queue, { methode }) {
  let ausfaelle = 0;
  t.mock.method(queue, methode, async () => {
    ausfaelle += 1;
    aenderungen.emit("aenderung");
    throw new Error("Warteschlange nicht erreichbar");
  });
  return () => warteBis(t, { quellen: [aenderungen] }, () => ausfaelle > 0);
}

const nummerInDatenbank = async (db, id) => (await nummernIn(db)).find((nummer) => nummer.id === id);
const auftragZu = async (db, numberId) => {
  const auftrag = (await auftraegeIn(db)).find(({ id }) => id === `job_${numberId}`);
  return auftrag && { status: auftrag.status, lastError: auftrag.lastError };
};
const ERLEDIGT = { status: PROVISIONING_JOB_STATUS.DONE, lastError: null };
const OFFEN = { status: PROVISIONING_JOB_STATUS.QUEUED, lastError: null };

function makeOrchestrator(
  store,
  {
    metering = meteringStub(),
    handleProvisionJob: kaufen = kaufeUndMelde,
    numberProvisioning = () => fakeProvisioner(),
    konfig = {},
    resolveProvisionRetry: wiederaufnehmen = () => ({ ok: false }),
  } = {},
) {
  const { queue, ausgang } = mitAusgang(makeMemoryQueue());
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({
      ...OHNE_EL_ZUGANG,
      paymentEnabled: true,
      ...konfig,
    }),
    queue,
    billing: {},
    metering,
    numberProvisioning,
    handleProvisionJob: kaufen,
    resolveProvisionRetry: wiederaufnehmen,
    audit: () => {},
    findNumber,
  });
  return { orchestrator, queue, ausgang };
}

test("PA-2: kein enqueue vor persistierter Job-Spur - persist-Fehler wird nicht verwaist gekauft", async (t) => {
  ruhig(t);
  const { store, db } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1"), makeNumber("num2", "t2")] });
  await db.exec(`
    CREATE FUNCTION test_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
    CREATE TRIGGER test_sperre BEFORE INSERT ON provisioning_job FOR EACH ROW WHEN (NEW.number_id = 'num1') EXECUTE FUNCTION test_sperre();`);
  const { orchestrator } = makeOrchestrator(store);

  const res1 = await orchestrator.queueProvisioning("num1", "t1");
  assert.equal(res1.ok, false, "persist-Fehler -> {ok:false}");

  const res2 = await orchestrator.queueProvisioning("num2", "t2");
  assert.equal(res2.ok, true, "zweiter Tenant persistiert -> {ok:true}");
  await orchestrator.runProvisioningDrainExclusive();
  await store.schreibvorgaengeAbwarten();

  assert.equal((await nummerInDatenbank(db, "num2")).status, NUMBER_STATUS.ACTIVE, "num2 wurde gekauft");
  assert.deepEqual(await auftragZu(db, "num2"), ERLEDIGT);
  assert.equal((await nummerInDatenbank(db, "num1")).status, NUMBER_STATUS.PROVISIONING, "verwaiste num1 NICHT gekauft (nie enqueued)");
  assert.equal(await auftragZu(db, "num1"), undefined, "verwaiste num1 hat keine Job-Spur");
});

test("Scheitert im selben Lauf der Kauf einer Nummer, wird die andere trotzdem gekauft, und nur der gescheiterte Auftrag gilt als gescheitert", async (t) => {
  ruhig(t);
  const { store, db } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1"), makeNumber("num2", "t1")] });
  const { orchestrator, queue, ausgang } = makeOrchestrator(store, {
    handleProvisionJob: async (...auftrag) => {
      const [, queuedJob] = auftrag;
      if (queuedJob.payload.numberId === "num2") throw new Error("Telnyx 500");
      return kaufeUndMelde(...auftrag);
    },
  });

  const kaputt = queue.enqueue({ kind: PROVISION_NUMBER_JOB, payload: { numberId: "num2", tenantId: "t1" }, idempotencyKey: "ohne_spur_2" });
  const ok = queue.enqueue({ kind: PROVISION_NUMBER_JOB, payload: { numberId: "num1", tenantId: "t1" }, idempotencyKey: "ohne_spur_1" });
  await orchestrator.runProvisioningDrainExclusive();
  await store.schreibvorgaengeAbwarten();

  assert.equal(ausgang(ok), PROVISIONING_JOB_STATUS.DONE);
  assert.equal((await nummerInDatenbank(db, "num1")).status, NUMBER_STATUS.ACTIVE);
  assert.equal(ausgang(kaputt), PROVISIONING_JOB_STATUS.FAILED);
});

test("Laesst sich der erste Nummernmonat nicht buchen, bleibt die gekaufte Nummer aktiv und ihr Auftrag erledigt", async (t) => {
  ruhig(t);
  const { store, db } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1")] });
  const metering = meteringStub();
  metering.recordNumberMonthMeter = () => {
    throw new Error("Ledger nicht schreibbar");
  };
  const { orchestrator } = makeOrchestrator(store, { metering });

  await orchestrator.queueProvisioning("num1", "t1");
  await orchestrator.runProvisioningDrainExclusive();
  await store.schreibvorgaengeAbwarten();

  assert.equal((await nummerInDatenbank(db, "num1")).status, NUMBER_STATUS.ACTIVE);
  assert.deepEqual(await auftragZu(db, "num1"), ERLEDIGT, "der Kauf traegt keinen Fehlergrund");
});

test("Faellt die Warteschlange beim Start aus, bleibt der verwaiste Auftrag offen, und der Abgleich nach dem naechsten Start kauft die Nummer genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  ruhig(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-24T08:15:00.000Z") });
  const verwaist = { id: "job_num1", numberId: "num1", tenantId: "t1", idempotencyKey: "provision_num1", createdAt: "2026-11-24T08:00:00.000Z", instanz: "server_alt" };
  const { store, db } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1")], provisioningJobs: [verwaist] });
  await db.query("UPDATE tenant SET kyc_level = 'card' WHERE id = 't1'");
  const provisioner = fakeProvisioner();
  const starte = (kennung) =>
    makeOrchestrator(
      { ...store, besitzLage: async () => ({ eigene: kennung, lebende: [kennung] }) },
      { konfig: { provisioningEnabled: true, provisioningRedriveMaxAgeMs: 3_600_000 }, numberProvisioning: () => provisioner },
    );
  const ersterStart = starte("server_1");
  const ausgefallen = warteschlangeFaelltAus(t, ersterStart.queue, { methode: "enqueue" });

  await ersterStart.orchestrator.reconcileOrphanedProvisioning();
  await ausgefallen();
  await ersterStart.orchestrator.runProvisioningDrainExclusive();

  assert.deepEqual(await auftragZu(db, "num1"), OFFEN);
  assert.deepEqual(provisioner.orderCalls, []);

  const zweiterStart = starte("server_2");
  await zweiterStart.orchestrator.reconcileOrphanedProvisioning();
  await warteBis(t, { quellen: [aenderungen] }, async () => (await nummerInDatenbank(db, "num1")).status === NUMBER_STATUS.ACTIVE);
  await zweiterStart.orchestrator.runProvisioningDrainExclusive();
  assert.equal(provisioner.orderCalls.length, 1);
});

test("Laesst sich ein neuer Nummernauftrag nicht einreihen, meldet Hermes persist_error, und der Auftrag bleibt fuer den Abgleich offen", async (t) => {
  ruhig(t);
  const { store, db } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1")] });
  const { orchestrator, queue } = makeOrchestrator(store);
  warteschlangeFaelltAus(t, queue, { methode: "enqueue" });

  assert.deepEqual(await orchestrator.queueProvisioning("num1", "t1"), { ok: false, fehler: "persist_error" });
  assert.deepEqual(await auftragZu(db, "num1"), OFFEN);
});

test("Eine unbekannte Nummer und die Nummer eines anderen Kunden lassen sich nicht kaufen", async (t) => {
  ruhig(t);
  const { store, db } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1"), makeNumber("num2", "t2")] });
  const provisioner = fakeProvisioner();
  const { orchestrator } = makeOrchestrator(store, { numberProvisioning: () => provisioner });

  assert.deepEqual(await orchestrator.queueProvisioning("num_unbekannt", "t1"), { ok: false, fehler: "persist_error" });
  assert.deepEqual(await orchestrator.queueProvisioning("num2", "t1"), { ok: false, fehler: "persist_error" });
  await orchestrator.runProvisioningDrainExclusive();

  assert.deepEqual(provisioner.orderCalls, []);
  assert.deepEqual(await auftraegeIn(db), []);
});

test("Faellt die Warteschlange nach dem Einreihen aus, bekommt der Kunde trotzdem die Zusage, und der Kauf bleibt offen", { timeout: ZEITGRENZE_MS }, async (t) => {
  ruhig(t);
  const { store, db } = await speicherMitNummern({});
  await legeMandantAn(store, "t1");
  const { orchestrator, queue } = makeOrchestrator(store, { konfig: { provisioningEnabled: true, maxNumbersPerTenant: 5 }, resolveProvisionRetry });
  const ausgefallen = warteschlangeFaelltAus(t, queue, { methode: "drain" });

  const antwort = await orchestrator.triggerTenantProvisioning("t1");
  await ausgefallen();

  assert.equal(antwort.ok, true);
  assert.equal(antwort.wert.reason, "queued");
  assert.deepEqual(await auftragZu(db, antwort.wert.numberId), OFFEN);
});

test("Eine neu gekaufte Nummer ist aktiv, haengt an der Telnyx-Verbindung von Hermes und kostet ab dem Kaufzeitpunkt", async (t) => {
  const zeitpunkt = "2026-11-24T08:15:00.000Z";
  const { store, db } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1")] });
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(zeitpunkt) });
  const metering = meteringStub();
  const provisioner = fakeProvisioner();
  const { orchestrator } = makeOrchestrator(store, { metering, numberProvisioning: () => provisioner });

  await withConfigOverrides({ telnyxConnectionId: "conn_kauf" }, async () => {
    await orchestrator.queueProvisioning("num1", "t1");
    await orchestrator.runProvisioningDrainExclusive();
  });

  assert.equal((await nummerInDatenbank(db, "num1")).status, NUMBER_STATUS.ACTIVE);
  assert.deepEqual(provisioner.orderCalls.map(({ connectionId }) => connectionId), ["conn_kauf"]);
  assert.deepEqual(metering.belege.map(([nummer, gebuchtAm]) => [nummer.id, gebuchtAm]), [["num1", zeitpunkt]]);
});

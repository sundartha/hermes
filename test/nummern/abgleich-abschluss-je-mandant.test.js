import assert from "node:assert/strict";
import { before, mock, test } from "node:test";

const MANDANT_GESPERRT = "t_6811_a";
const MANDANT_DANACH = "t_6811_b";
const ANGELEGT_AM = "2026-11-30T10:00:00.000Z";
const SPERRE = "test_sperre_6811";

const { starteHermesMitPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@abgleich.invalid", ohneStartanruf: true });
const { OHNE_EL_ZUGANG, withConfigNamespaces } = await import("../config-namespaces-helper.js");
const speicher = await import("../../src/store.js");
const { BOOTSTRAP_TENANT_ID } = await import("../../src/begriffe/mandant.ts");
const { PROVISION_NUMBER_JOB } = await import("../../src/begriffe/nummern-vergabe.ts");
const { makeProvisioningOrchestrator } = await import("../../src/worker/provisioning-orchestrator.ts");

const auftrag = (tenantId, numberId) => ({
  id: `job_${tenantId}`,
  tenantId,
  numberId,
  kind: PROVISION_NUMBER_JOB,
  status: "queued",
  idempotencyKey: `${PROVISION_NUMBER_JOB}_${numberId}`,
  createdAt: ANGELEGT_AM,
  attempts: 0,
});

async function erledigtenAuftragAnlegen(tenantId) {
  await laufendesHermes().db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [tenantId]);
  await speicher.ensureTenant(tenantId);
  const zustand = speicher.load();
  if (!zustand.tenants.some(({ id }) => id === tenantId)) zustand.tenants.push({ id: tenantId, status: "active" });
  const numberId = `num_${tenantId}`;
  zustand.numbers.push({ id: numberId, tenantId, provider: "telnyx", status: "active", country: "US", e164: null, providerNumberId: null, paymentIntentId: null });
  zustand.provisioningJobs.push(auftrag(tenantId, numberId));
  await speicher.nummernSichern(tenantId);
}

const auftragStatus = (tenantId) =>
  laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    const { rows } = await transaktion.query("SELECT status FROM provisioning_job WHERE tenant_id = $1", [tenantId]);
    return rows.map((zeile) => zeile.status);
  });

const abgleich = () =>
  makeProvisioningOrchestrator({
    store: speicher,
    config: withConfigNamespaces({ ...OHNE_EL_ZUGANG, provisioningEnabled: true, provisioningRedriveMaxAgeMs: 3_600_000 }),
    queue: {},
    markProvisioningJob: (zustand, jobId, status) => Object.assign(zustand.provisioningJobs.find((job) => job.id === jobId), { status }),
    classifyQueuedProvisioningJobs: (zustand) => ({ close: zustand.provisioningJobs, hold: [], redrive: [] }),
  }).reconcileOrphanedProvisioning();

const gemeldet = [];

before(async () => {
  await speicher.drainFlushes();
  speicher.load().provisioningJobs.push(auftrag(BOOTSTRAP_TENANT_ID, "num_gibt_es_nicht"));
  await erledigtenAuftragAnlegen(MANDANT_GESPERRT);
  await erledigtenAuftragAnlegen(MANDANT_DANACH);
  await laufendesHermes().db.exec(`
    CREATE FUNCTION ${SPERRE}() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
    CREATE TRIGGER ${SPERRE} BEFORE UPDATE ON provisioning_job
      FOR EACH ROW WHEN (NEW.tenant_id = '${MANDANT_GESPERRT}') EXECUTE FUNCTION ${SPERRE}();`);

  const fehler = mock.method(console, "error", () => {});
  await abgleich();
  fehler.mock.restore();
  gemeldet.push(...fehler.mock.calls.map(({ arguments: argumente }) => argumente));
});

test("Abgleich: scheitert das Schreiben beim ersten Mandanten, steht der Auftrag des zweiten trotzdem als done in der Datenbank", async () => {
  assert.deepEqual(await auftragStatus(MANDANT_GESPERRT), ["queued"]);
  assert.deepEqual(await auftragStatus(MANDANT_DANACH), ["done"]);
});

test("Abgleich: der gescheiterte Abschluss wird einmal mit der Mandanten-Kennung und nur der Fehlermeldung gemeldet", () => {
  assert.deepEqual(
    gemeldet.filter(([zeile]) => String(zeile).startsWith("[provision-reconcile]")),
    [[`[provision-reconcile] close: tenant=${MANDANT_GESPERRT}`, "Testaufbau: gesperrt"]],
  );
});

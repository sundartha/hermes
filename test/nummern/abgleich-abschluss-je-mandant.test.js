import assert from "node:assert/strict";
import { before, mock, test } from "node:test";

const MANDANT_GESPERRT = "t_6811_a";
const MANDANT_DANACH = "t_6811_b";
const SPERRE = "test_sperre_6811";

const { starteHermesMitPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@abgleich.invalid", ohneStartanruf: true });
const { OHNE_EL_ZUGANG, withConfigNamespaces } = await import("../config-namespaces-helper.js");
const speicher = await import("../../src/store.js");
const { legeNummernAn } = await import("../pg-helpers.js");
const { makeProvisioningOrchestrator } = await import("../../src/nummern/eingang.ts");

const erledigtenAuftragAnlegen = (tenantId) =>
  laufendesHermes().db.transaction((transaktion) =>
    legeNummernAn(transaktion, {
      numbers: [{ id: `num_${tenantId}`, tenantId, status: "active", country: "US" }],
      provisioningJobs: [{ id: `job_${tenantId}`, tenantId, numberId: `num_${tenantId}` }],
    }),
  );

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
    markProvisioningJob: speicher.markProvisioningJob,
    classifyQueuedProvisioningJobs: speicher.classifyQueuedProvisioningJobs,
  }).reconcileOrphanedProvisioning();

const gemeldet = [];

before(async () => {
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

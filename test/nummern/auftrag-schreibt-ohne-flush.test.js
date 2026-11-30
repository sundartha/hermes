import assert from "node:assert/strict";
import { before, test } from "node:test";

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const ANGELEGT_AM = "2026-11-30T10:00:00.000Z";
const WARTENDE_NUMMER = "num_k8_wartend";
const GESPERRTE_NUMMER = "num_k8_gesperrt";

process.env.MAX_NUMBERS = "20";

const { starteHermesMitPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@onboard.invalid", ohneStartanruf: true });
const speicher = await import("../../src/store.js");
const { BOOTSTRAP_TENANT_ID } = await import("../../src/begriffe/mandant.ts");
const { default: express } = await import("express");
const { makeOnboardRoutes } = await import("../../src/routes/api-onboard.js");
const { operatorAuthPassThrough } = await import("../operator-route-app.js");
const { OHNE_EL_ZUGANG, withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { abrufMitFrist } = await import("../gemeinsam/antwortfrist.mjs");
const { makeMemoryQueue } = await import("../../src/queue/adapters/memory/queue.ts");
const { makeProvisioningOrchestrator } = await import("../../src/worker/provisioning-orchestrator.ts");
const { handleProvisionJob } = await import("../../src/worker/provisioning.ts");
const { resolveProvisionRetry } = await import("../../src/billing/provision-trigger.ts");
const { recordProvisioningJob, markProvisioningJob, classifyQueuedProvisioningJobs, findNumber, requestNumber } =
  await import("../../src/store/state-ops.js");

const konfig = withConfigNamespaces({
  ...OHNE_EL_ZUGANG,
  paymentEnabled: false,
  provisioningEnabled: true,
  provisioningRedriveMaxAgeMs: 3_600_000,
  geoEnabled: false,
  provisioningCountry: "DE",
  forceNumberCountry: "",
  maxNumbers: 20,
  maxNumbersPerTenant: 5,
  defaultTenantBudgetCents: 0,
});

const abfrage = async (sql, werte) => (await laufendesHermes().db.query(sql, werte)).rows;

async function imMandanten(tenantId, sql) {
  return laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    return (await transaktion.query(sql, [tenantId])).rows;
  });
}

const nummerZeilen = (tenantId) =>
  imMandanten(tenantId, "SELECT id, status FROM number WHERE tenant_id = $1 ORDER BY id");

const auftragZeilen = (tenantId) =>
  imMandanten(tenantId, "SELECT id, number_id FROM provisioning_job WHERE tenant_id = $1 ORDER BY id");

const flushScheitert = () => assert.rejects(speicher.drainFlushes(), /provisioning_job/);

const flushAbwarten = () => speicher.drainFlushes().catch(() => {});

before(async () => {
  await speicher.drainFlushes();
  speicher.load().provisioningJobs.push({
    id: "job_fremd_ohne_nummer",
    tenantId: BOOTSTRAP_TENANT_ID,
    numberId: "num_gibt_es_nicht",
    kind: "provision_number",
    status: "queued",
    idempotencyKey: "job_fremd_ohne_nummer",
    createdAt: ANGELEGT_AM,
    attempts: 0,
  });
});

function baueOrchestrator(anbieterAufrufe) {
  const queue = makeMemoryQueue();
  const einreihen = queue.enqueue.bind(queue);
  queue.enqueue = (auftrag) => {
    anbieterAufrufe.push("einreihen");
    return einreihen(auftrag);
  };
  return makeProvisioningOrchestrator({
    store: speicher,
    config: konfig,
    queue,
    billing: {},
    metering: { recordDueNumberMonthMeters: async () => ({ faellig: 0, gebucht: 0, ohnePreis: 0, fehler: 0 }) },
    numberProvisioning: () => ({
      searchNumbers: async () => {
        anbieterAufrufe.push("suchen");
        return [];
      },
      orderNumber: async () => {
        anbieterAufrufe.push("bestellen");
        return {};
      },
    }),
    handleProvisionJob,
    resolveProvisionRetry,
    audit: () => {},
    recordProvisioningJob,
    markProvisioningJob,
    classifyQueuedProvisioningJobs,
    findNumber,
  });
}

async function mitRoute(anbieterAufrufe, aktion) {
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      store: speicher,
      config: konfig,
      audit: () => {},
      provisioning: baueOrchestrator(anbieterAufrufe),
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const server = await new Promise((fertig) => {
    const gestartet = app.listen(0, "127.0.0.1", () => fertig(gestartet));
  });
  const senden = (pfad, koerper) =>
    abrufMitFrist(`http://127.0.0.1:${server.address().port}${pfad}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(koerper),
    });
  try {
    return await aktion(senden);
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}

async function bezahlterMandant(tenantId) {
  await abfrage("INSERT INTO tenant (id, status, kyc_level, country) VALUES ($1, 'active', 'card', 'DE')", [tenantId]);
  assert.equal(await speicher.ensureTenant(tenantId), true);
}

function ungeschriebeneNummer(tenantId, id, status) {
  speicher.load().numbers.push({ id, tenantId, provider: "telnyx", status, country: "DE" });
}

async function nummerSchreibenSperren(numberId) {
  await laufendesHermes().db.exec(`
    CREATE OR REPLACE FUNCTION test_k8_gesperrt() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: Nummer gesperrt'; END $$;
    CREATE TRIGGER test_k8_gesperrt BEFORE INSERT ON number
      FOR EACH ROW WHEN (NEW.id = '${numberId}') EXECUTE FUNCTION test_k8_gesperrt();`);
  return () => laufendesHermes().db.exec("DROP TRIGGER test_k8_gesperrt ON number;");
}

test("K8: POST /api/onboard mit eingeschaltetem Provisioning schreibt Nummer und Auftrag, obwohl der Flush scheitert", async () => {
  const tenantId = "t_k8_onboard";
  await bezahlterMandant(tenantId);
  ungeschriebeneNummer(tenantId, WARTENDE_NUMMER, "requested");
  const anbieterAufrufe = [];

  const antwort = await mitRoute(anbieterAufrufe, (senden) => senden("/api/onboard", { tenantId, country: "DE" }));
  assert.equal(antwort.status, HTTP_OK);
  const { numberId, jobId } = await antwort.json();
  await flushScheitert();

  assert.equal(jobId, `job_${numberId}`);
  assert.deepEqual(
    (await nummerZeilen(tenantId)).map((zeile) => zeile.id),
    [numberId, WARTENDE_NUMMER].sort(),
  );
  assert.deepEqual(await auftragZeilen(tenantId), [{ id: jobId, number_id: numberId }]);
  assert.deepEqual(await auftragZeilen(BOOTSTRAP_TENANT_ID), []);
  await flushAbwarten();
});

test("K8: POST /api/onboard/retry schreibt die neue Nummer und den Auftrag, obwohl der Flush scheitert", async () => {
  const tenantId = "t_k8_retry";
  await bezahlterMandant(tenantId);
  const anbieterAufrufe = [];

  const antwort = await mitRoute(anbieterAufrufe, (senden) => senden("/api/onboard/retry", { tenantId }));
  assert.equal(antwort.status, HTTP_OK);
  const { numberId, jobId, reason } = await antwort.json();
  await flushScheitert();

  assert.equal(reason, "queued");
  assert.deepEqual(await nummerZeilen(tenantId), [{ id: numberId, status: "requested" }]);
  assert.deepEqual(await auftragZeilen(tenantId), [{ id: jobId, number_id: numberId }]);
  await flushAbwarten();
});

test("K8: scheitert das Schreiben des Auftrags, antwortet die Wiederaufnahme mit Persistenzfehler und es gibt keinen Anbieteraufruf", async () => {
  const tenantId = "t_k8_gesperrt";
  await bezahlterMandant(tenantId);
  ungeschriebeneNummer(tenantId, GESPERRTE_NUMMER, "released");
  const entsperren = await nummerSchreibenSperren(GESPERRTE_NUMMER);
  const anbieterAufrufe = [];

  const antwort = await mitRoute(anbieterAufrufe, (senden) => senden("/api/onboard/retry", { tenantId }));
  await flushAbwarten();
  await entsperren();

  assert.equal(antwort.status, HTTP_SERVICE_UNAVAILABLE);
  assert.deepEqual(anbieterAufrufe, []);
  assert.deepEqual(await auftragZeilen(tenantId), []);
});

import assert from "node:assert/strict";
import { mock, test } from "node:test";

const ANGELEGT_AM = "2026-11-30T10:00:00.000Z";
const MANDANT_BESTELLFEHLER = "t_f1_bestellfehler";
const MANDANT_AUFTRAG = "t_f1_auftrag";
const MANDANT_SICHERN_BESTELL = "t_f1_sichern_bestell";
const MANDANT_SICHERN_AUFTRAG = "t_f1_sichern_auftrag";

const { starteHermesMitPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@kauf.invalid", ohneStartanruf: true });
const { OHNE_EL_ZUGANG, withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { fakeBilling, fakeProvisioner } = await import("../helpers.js");
const { legeNummernAn } = await import("../pg-helpers.js");
const speicher = await import("../../src/store.js");
const { makeProvisioningOrchestrator } = await import("../../src/nummern/eingang.ts");
const { handleProvisionJob } = await import("../../src/nummern/eingang.ts");
const { PROVISION_NUMBER_JOB } = await import("../../src/begriffe/nummern-vergabe.ts");

const ohneGesamtFlush = { ...speicher, save: () => {} };

async function imMandanten(tenantId, sql) {
  return laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    return (await transaktion.query(sql, [tenantId])).rows;
  });
}

const nummerZeilen = (tenantId) =>
  imMandanten(tenantId, "SELECT id, status, e164 FROM number WHERE tenant_id = $1 ORDER BY id");
const auftragZeilen = (tenantId) =>
  imMandanten(tenantId, "SELECT id, status, last_error FROM provisioning_job WHERE tenant_id = $1 ORDER BY id");

const findNumber = (zustand, id) => zustand.numbers.find((nummer) => nummer.id === id) ?? null;
const meldungen = ({ mock: attrappe }) => attrappe.calls.map(({ arguments: argumente }) => argumente.join(" ")).join("\n");

function recordProvisioningJob(zustand, { numberId, tenantId, idempotencyKey }) {
  const job = { id: `job_${numberId}`, numberId, tenantId, kind: PROVISION_NUMBER_JOB, status: "queued", idempotencyKey, attempts: 0, lastError: null, createdAt: ANGELEGT_AM };
  zustand.provisioningJobs.push(job);
  return job;
}

function markProvisioningJob(zustand, id, ...ausgang) {
  const [status, lastError = null] = ausgang;
  Object.assign(zustand.provisioningJobs.find((job) => job.id === id), { status, lastError });
}

const classifyQueuedProvisioningJobs = () => ({ close: [], hold: [], redrive: [] });

async function mandantAnlegen(tenantId, { karte = true } = {}) {
  const nummernId = `num_${tenantId}`;
  const bestand = {
    numbers: [{ id: nummernId, tenantId, status: "provisioning", country: "US" }],
    provisioningJobs: [{ id: `job_${nummernId}`, tenantId, numberId: nummernId }],
  };
  await laufendesHermes().db.transaction((transaktion) => legeNummernAn(transaktion, bestand));
  await speicher.ensureTenant(tenantId);
  if (karte) await speicher.setTenantStripe(tenantId, { customerId: "cus_f1", paymentMethodId: "pm_f1", paymentMethodType: "card" });
  return { nummer: { id: nummernId }, auftrag: { id: `job_${nummernId}`, idempotencyKey: `provision_${nummernId}` }, tenantId };
}

function kaufen({ nummer, auftrag, tenantId }, { provisioner, bezahlt = false, billing = fakeBilling() }) {
  const job = { id: auftrag.id, idempotencyKey: auftrag.idempotencyKey, payload: { numberId: nummer.id, tenantId } };
  const queue = { enqueue: () => null, drain: async (handler) => handler(job), plane: async () => {}, ueberfaellig: async () => [] };
  const konfiguration = withConfigNamespaces({
    ...OHNE_EL_ZUGANG,
    paymentEnabled: bezahlt,
    numberSetupFeeCents: 500,
    paymentCurrency: "eur",
    provisioningEnabled: true,
    maxNumbers: 50,
    maxNumbersPerTenant: 1,
    provisioningRedriveMaxAgeMs: 3_600_000,
    geoEnabled: false,
    provisioningCountry: "US",
    forceNumberCountry: "",
  });
  return makeProvisioningOrchestrator({
    store: ohneGesamtFlush,
    config: konfiguration,
    queue,
    billing,
    metering: { recordNumberMonthMeter: () => {} },
    numberProvisioning: () => provisioner,
    handleProvisionJob,
    resolveProvisionRetry: () => ({ ok: false, fehler: "nicht_gebraucht" }),
    audit: () => {},
    recordProvisioningJob,
    markProvisioningJob,
    classifyQueuedProvisioningJobs,
    findNumber,
  }).runProvisioningDrainExclusive();
}

async function sperreBei(tenantId, tabelle, bedingung) {
  const name = `test_sperre_${tenantId}`;
  await laufendesHermes().db.exec(`
    CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
    CREATE TRIGGER ${name} BEFORE UPDATE ON ${tabelle}
      FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}' AND ${bedingung}) EXECUTE FUNCTION ${name}();`);
  return () => laufendesHermes().db.exec(`DROP TRIGGER ${name} ON ${tabelle};`);
}

const anbieter = (ueberschreibungen) => fakeProvisioner({ searchNumbers: async () => [{ e164: "+12025550131" }], ...ueberschreibungen });

test("F2: ein Bestellfehler steht trotz scheiterndem Gesamt-Flush als failed in der Datenbank, ohne Reservierung oder Freigabe, der Bestellfehler wird geworfen", async () => {
  await laufendesHermes().anmelden();
  const aufbau = await mandantAnlegen(MANDANT_BESTELLFEHLER, { karte: true });
  const billing = fakeBilling();
  const provisioner = anbieter({ orderNumber: async () => { throw new Error("Anbieter lehnt ab"); } });
  const fehlerzeilen = mock.method(console, "error", () => {});

  await assert.rejects(kaufen(aufbau, { provisioner, bezahlt: true, billing }), /Anbieter lehnt ab/);
  fehlerzeilen.mock.restore();

  assert.deepEqual((await nummerZeilen(MANDANT_BESTELLFEHLER)).map((zeile) => zeile.status), ["failed"]);
  assert.deepEqual(billing.log, [], "der Nummernkauf reserviert nichts, also gibt es nichts freizugeben");
});

test("F3: ein gescheiterter Auftrag steht trotz scheiterndem Gesamt-Flush als failed mit last_error in der Datenbank, der Auftragsfehler wird geworfen", async () => {
  const aufbau = await mandantAnlegen(MANDANT_AUFTRAG);
  const provisioner = anbieter({ searchNumbers: async () => { throw new Error("Anbieter nicht erreichbar"); } });
  const fehlerzeilen = mock.method(console, "error", () => {});

  await assert.rejects(kaufen(aufbau, { provisioner }), /Anbieter nicht erreichbar/);
  fehlerzeilen.mock.restore();

  assert.deepEqual(await auftragZeilen(MANDANT_AUFTRAG), [{ id: aufbau.auftrag.id, status: "failed", last_error: "Anbieter nicht erreichbar" }]);
});

test("F4: laesst sich failed an der Nummer nicht schreiben, wird der Bestellfehler geworfen, und das Log sagt, dass die Nummer provisioning bleibt", async () => {
  const aufbau = await mandantAnlegen(MANDANT_SICHERN_BESTELL);
  const provisioner = anbieter({ orderNumber: async () => { throw new Error("Anbieter lehnt ab"); } });
  const entsperren = await sperreBei(MANDANT_SICHERN_BESTELL, "number", "NEW.status = 'failed'");
  const warnungen = mock.method(console, "warn", () => {});

  await assert.rejects(kaufen(aufbau, { provisioner }), /Anbieter lehnt ab/);
  warnungen.mock.restore();
  await entsperren();

  assert.match(meldungen(warnungen), new RegExp(`number=${aufbau.nummer.id}: .*gesperrt.*provisioning`));
  assert.deepEqual((await nummerZeilen(MANDANT_SICHERN_BESTELL)).map((zeile) => zeile.status), ["provisioning"]);
});

test("F4: laesst sich failed am Auftrag nicht schreiben, steht das im Log, der Auftrag bleibt offen und der Auftragsfehler wird trotzdem geworfen", async () => {
  const aufbau = await mandantAnlegen(MANDANT_SICHERN_AUFTRAG);
  const provisioner = anbieter({ searchNumbers: async () => { throw new Error("Anbieter nicht erreichbar"); } });
  const entsperren = await sperreBei(MANDANT_SICHERN_AUFTRAG, "provisioning_job", "NEW.status = 'failed'");
  const fehlerzeilen = mock.method(console, "error", () => {});

  await assert.rejects(kaufen(aufbau, { provisioner }), /Anbieter nicht erreichbar/);
  fehlerzeilen.mock.restore();
  await entsperren();

  assert.match(meldungen(fehlerzeilen), /\[provision-worker\].*gesperrt/);
  assert.deepEqual((await auftragZeilen(MANDANT_SICHERN_AUFTRAG)).map((zeile) => zeile.status), ["queued"]);
});

import assert from "node:assert/strict";
import { mock, test } from "node:test";

const ANGELEGT_AM = "2026-11-30T10:00:00.000Z";
const MANDANT_GEKAUFT = "t_f1_gekauft";
const MANDANT_BESTELLFEHLER = "t_f1_bestellfehler";
const MANDANT_AUFTRAG = "t_f1_auftrag";
const MANDANT_SICHERN_KAUF = "t_f1_sichern_kauf";
const MANDANT_SICHERN_BESTELL = "t_f1_sichern_bestell";
const MANDANT_SICHERN_AUFTRAG = "t_f1_sichern_auftrag";

const { starteHermesMitPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@kauf.invalid", ohneStartanruf: true });
const { OHNE_EL_ZUGANG, withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { fakeBilling, fakeProvisioner } = await import("../helpers.js");
const speicher = await import("../../src/store.js");
const { makeProvisioningOrchestrator } = await import("../../src/worker/provisioning-orchestrator.ts");
const { handleProvisionJob } = await import("../../src/worker/provisioning.ts");
const { PROVISION_NUMBER_JOB, NummerGekauftIdOffen } = await import("../../src/begriffe/nummern-vergabe.ts");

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
  await laufendesHermes().db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [tenantId]);
  await speicher.ensureTenant(tenantId);
  const zustand = speicher.load();
  if (!zustand.tenants.some(({ id }) => id === tenantId)) zustand.tenants.push({ id: tenantId, status: "active" });
  if (karte) speicher.setTenantStripe(tenantId, { customerId: "cus_f1", paymentMethodId: "pm_f1", paymentMethodType: "card" });
  const nummer = { id: `num_${tenantId}`, tenantId, provider: "telnyx", status: "requested", country: "US", e164: null, providerNumberId: null, paymentIntentId: null };
  zustand.numbers.push(nummer);
  const auftrag = recordProvisioningJob(zustand, { numberId: nummer.id, tenantId, idempotencyKey: `${PROVISION_NUMBER_JOB}_${nummer.id}` });
  return { nummer, auftrag };
}

function kaufen({ nummer, auftrag }, { provisioner, bezahlt = false, billing = fakeBilling() }) {
  const job = { id: auftrag.id, idempotencyKey: auftrag.idempotencyKey, payload: { numberId: nummer.id } };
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
const gekauftIdOffen = () => new NummerGekauftIdOffen("+12025550131", new Error("Antwort ohne Kennung"));

test("F1: gekauft mit offener Kennung steht trotz scheiterndem Gesamt-Flush in der Datenbank, der Fehler bleibt NummerGekauftIdOffen", async () => {
  await laufendesHermes().anmelden();
  const aufbau = await mandantAnlegen(MANDANT_GEKAUFT);
  const provisioner = anbieter({ orderNumber: async () => { throw gekauftIdOffen(); } });
  const warnungen = mock.method(console, "warn", () => {});

  await assert.rejects(kaufen(aufbau, { provisioner }), (fehler) => fehler instanceof NummerGekauftIdOffen);
  warnungen.mock.restore();

  assert.deepEqual(await nummerZeilen(MANDANT_GEKAUFT), [{ id: aufbau.nummer.id, status: "provisioning", e164: "+12025550131" }]);
});

test("F2: ein Bestellfehler steht trotz scheiterndem Gesamt-Flush als failed in der Datenbank, ohne Reservierung oder Freigabe, der Bestellfehler wird geworfen", async () => {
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

test("F4: scheitert das Sichern nach gekauft mit offener Kennung, steht die Warnzeile im Log und NummerGekauftIdOffen wird trotzdem geworfen", async () => {
  const aufbau = await mandantAnlegen(MANDANT_SICHERN_KAUF);
  await speicher.nummernSichern(MANDANT_SICHERN_KAUF);
  const provisioner = anbieter({ orderNumber: async () => { throw gekauftIdOffen(); } });
  const entsperren = await sperreBei(MANDANT_SICHERN_KAUF, "number", "NEW.e164 IS NOT NULL");
  const warnungen = mock.method(console, "warn", () => {});

  await assert.rejects(kaufen(aufbau, { provisioner }), (fehler) => fehler instanceof NummerGekauftIdOffen);
  warnungen.mock.restore();
  await entsperren();

  assert.match(meldungen(warnungen), new RegExp(`\\[nummern-sichern\\] FEHLGESCHLAGEN number=${aufbau.nummer.id}: .*gesperrt`));
  assert.equal(findNumber(speicher.load(), aufbau.nummer.id).e164, "+12025550131");
});

test("F4: scheitert das Sichern nach einem Bestellfehler, steht die Warnzeile im Log und der Bestellfehler wird trotzdem geworfen", async () => {
  const aufbau = await mandantAnlegen(MANDANT_SICHERN_BESTELL);
  await speicher.nummernSichern(MANDANT_SICHERN_BESTELL);
  const provisioner = anbieter({ orderNumber: async () => { throw new Error("Anbieter lehnt ab"); } });
  const entsperren = await sperreBei(MANDANT_SICHERN_BESTELL, "number", "NEW.status = 'failed'");
  const warnungen = mock.method(console, "warn", () => {});

  await assert.rejects(kaufen(aufbau, { provisioner }), /Anbieter lehnt ab/);
  warnungen.mock.restore();
  await entsperren();

  assert.match(meldungen(warnungen), new RegExp(`\\[nummern-sichern\\] FEHLGESCHLAGEN number=${aufbau.nummer.id}: .*gesperrt`));
});

test("F4: scheitert das Sichern des gescheiterten Auftrags, steht die Fehlerzeile im Log und der Auftragsfehler wird trotzdem geworfen", async () => {
  const aufbau = await mandantAnlegen(MANDANT_SICHERN_AUFTRAG);
  await speicher.nummernSichern(MANDANT_SICHERN_AUFTRAG);
  const provisioner = anbieter({ searchNumbers: async () => { throw new Error("Anbieter nicht erreichbar"); } });
  const entsperren = await sperreBei(MANDANT_SICHERN_AUFTRAG, "provisioning_job", "NEW.status = 'failed'");
  const fehlerzeilen = mock.method(console, "error", () => {});

  await assert.rejects(kaufen(aufbau, { provisioner }), /Anbieter nicht erreichbar/);
  fehlerzeilen.mock.restore();
  await entsperren();

  assert.match(meldungen(fehlerzeilen), /\[provision-worker\] Sichern FEHLGESCHLAGEN: .*gesperrt/);
  assert.equal(aufbau.auftrag.status, "failed");
});

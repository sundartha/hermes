import assert from "node:assert/strict";
import { test } from "node:test";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const MANDANT_SICHERN_BESTELL = "t_f1_sichern_bestell";
const MANDANT_SICHERN_AUFTRAG = "t_f1_sichern_auftrag";

const { starteHermesImTestprozess } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "postfach@kauf.invalid", ohneStartanruf: true });
const { OHNE_EL_ZUGANG, withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { fakeBilling, fakeProvisioner } = await import("../helpers.js");
const { legeNummernAn } = await import("../pg-helpers.js");
const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);
const { makeProvisioningOrchestrator } = await import("../../src/nummern/eingang.ts");
const { handleProvisionJob } = await import("../../src/nummern/eingang.ts");

async function imMandanten(tenantId, sql) {
  return laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    return (await transaktion.query(sql, [tenantId])).rows;
  });
}

const nummerZeilen = (tenantId) =>
  imMandanten(tenantId, "SELECT id, status FROM number WHERE tenant_id = $1 ORDER BY id");
const auftragZeilen = (tenantId) =>
  imMandanten(tenantId, "SELECT id, status FROM provisioning_job WHERE tenant_id = $1 ORDER BY id");

const findNumber = (zustand, id) => zustand.numbers.find((nummer) => nummer.id === id) ?? null;

const classifyQueuedProvisioningJobs = () => ({ close: [], hold: [], redrive: [] });

async function mandantAnlegen(tenantId) {
  const nummernId = `num_${tenantId}`;
  const bestand = {
    numbers: [{ id: nummernId, tenantId, status: "provisioning", country: "US" }],
    provisioningJobs: [{ id: `job_${nummernId}`, tenantId, numberId: nummernId }],
  };
  await laufendesHermes().db.transaction((transaktion) => legeNummernAn(transaktion, bestand));
  await speicher.ensureTenant(tenantId);
  return { nummer: { id: nummernId }, auftrag: { id: `job_${nummernId}`, idempotencyKey: `provision_${nummernId}` }, tenantId };
}

function kaufen({ nummer, auftrag, tenantId }, { provisioner }) {
  const job = { id: auftrag.id, idempotencyKey: auftrag.idempotencyKey, payload: { numberId: nummer.id, tenantId } };
  const queue = { enqueue: () => null, drain: async (handler) => handler(job), plane: async () => {}, ueberfaellig: async () => [] };
  const konfiguration = withConfigNamespaces({
    ...OHNE_EL_ZUGANG,
    paymentEnabled: false,
    numberSetupFeeCents: 500,
    paymentCurrency: "eur",
    provisioningEnabled: true,
    maxNumbersPerTenant: 1,
    provisioningRedriveMaxAgeMs: 3_600_000,
    geoEnabled: false,
    provisioningCountry: "US",
    forceNumberCountry: "",
  });
  return makeProvisioningOrchestrator({
    store: speicher,
    config: konfiguration,
    queue,
    billing: fakeBilling(),
    metering: { recordNumberMonthMeter: () => {} },
    numberProvisioning: () => provisioner,
    handleProvisionJob,
    resolveProvisionRetry: () => ({ ok: false, fehler: "nicht_gebraucht" }),
    audit: () => {},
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

const stumm = (t) => ["warn", "error"].forEach((art) => t.mock.method(console, art, () => {}));

const anbieter = (ueberschreibungen) => fakeProvisioner({ searchNumbers: async () => [{ e164: "+12025550131" }], ...ueberschreibungen });

test("F4: laesst sich failed an der Nummer nicht schreiben, bekommt der Aufrufer den Bestellfehler, und die Nummer bleibt provisioning", async (t) => {
  stumm(t);
  const aufbau = await mandantAnlegen(MANDANT_SICHERN_BESTELL);
  const provisioner = anbieter({ orderNumber: async () => { throw new Error("Anbieter lehnt ab"); } });
  const entsperren = await sperreBei(MANDANT_SICHERN_BESTELL, "number", "NEW.status = 'failed'");

  await assert.rejects(kaufen(aufbau, { provisioner }), /Anbieter lehnt ab/);
  await entsperren();

  assert.deepEqual((await nummerZeilen(MANDANT_SICHERN_BESTELL)).map((zeile) => zeile.status), ["provisioning"]);
});

test("F4: laesst sich failed am Auftrag nicht schreiben, bekommt der Aufrufer den Auftragsfehler, und der Auftrag bleibt offen", async (t) => {
  stumm(t);
  const aufbau = await mandantAnlegen(MANDANT_SICHERN_AUFTRAG);
  const provisioner = anbieter({ searchNumbers: async () => { throw new Error("Anbieter nicht erreichbar"); } });
  const entsperren = await sperreBei(MANDANT_SICHERN_AUFTRAG, "provisioning_job", "NEW.status = 'failed'");

  await assert.rejects(kaufen(aufbau, { provisioner }), /Anbieter nicht erreichbar/);
  await entsperren();

  assert.deepEqual((await auftragZeilen(MANDANT_SICHERN_AUFTRAG)).map((zeile) => zeile.status), ["queued"]);
});

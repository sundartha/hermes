import assert from "node:assert/strict";
import { before, test } from "node:test";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const MANDANT_SPERRE = "t_k9_sperre";
const MANDANT_NACH_KAUF = "t_k10_nach_kauf";
const SETUP_GEBUEHR_CENT = 500;

const { starteHermesImTestprozess } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "postfach@kauf.invalid", ohneStartanruf: true });
const { OHNE_EL_ZUGANG, withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { fakeBilling, fakeProvisioner } = await import("../helpers.js");
const { BESTELLSTATUS } = await import("../helpers/telnyx-bestellungen.js");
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
  imMandanten(tenantId, "SELECT id, status, e164, provider_number_id FROM number WHERE tenant_id = $1 ORDER BY id");
const auftragZeilen = (tenantId) =>
  imMandanten(tenantId, "SELECT id, number_id, status FROM provisioning_job WHERE tenant_id = $1 ORDER BY id");

const findNumber = (zustand, id) => zustand.numbers.find((nummer) => nummer.id === id) ?? null;

const classifyQueuedProvisioningJobs = (zustand) => ({
  close: zustand.provisioningJobs.filter((job) => job.status === "queued" && findNumber(zustand, job.numberId)?.status !== "provisioning"),
  hold: [],
  redrive: [],
});

before(async () => {
  await laufendesHermes().anmelden();
  await speicher.schreibvorgaengeAbwarten();
});

async function mandantAnlegen(tenantId) {
  const nummernId = `num_${tenantId}`;
  const bestand = {
    numbers: [{ id: nummernId, tenantId, status: "provisioning", country: "US" }],
    provisioningJobs: [{ id: `job_${nummernId}`, tenantId, numberId: nummernId }],
  };
  await laufendesHermes().db.transaction((transaktion) => legeNummernAn(transaktion, bestand));
  await speicher.ensureTenant(tenantId);
  await speicher.setTenantStripe(tenantId, { customerId: "cus_k9", paymentMethodId: "pm_k9", paymentMethodType: "card" });
  const bild = await speicher.nummernbildVon(tenantId);
  return { nummer: findNumber(bild, nummernId), auftrag: bild.provisioningJobs.find((job) => job.id === `job_${nummernId}`) };
}

const anbieter = (e164, providerNumberId, ueberschreibungen = {}) => {
  const bestellt = [];
  const attrappe = fakeProvisioner({
    searchNumbers: async () => [{ e164 }],
    bestellungenZurReferenz: async () => [],
    orderNumber: async ({ e164: gewaehlt }) => {
      bestellt.push(gewaehlt);
      return { e164: gewaehlt, providerNumberId };
    },
    ...ueberschreibungen,
  });
  return Object.assign(attrappe, { bestellt });
};

function orchestrator({ fassade = speicher, bezahlt = false, provisioner, billing = fakeBilling(), metering = { recordNumberMonthMeter: () => {} } }) {
  const wiederholbar = { job: null };
  const queue = {
    enqueue: () => null,
    drain: async (handler) => handler(wiederholbar.job),
    plane: async () => {},
    ueberfaellig: async () => [],
  };
  const konfiguration = withConfigNamespaces({
    ...OHNE_EL_ZUGANG,
    paymentEnabled: bezahlt,
    numberSetupFeeCents: SETUP_GEBUEHR_CENT,
    paymentCurrency: "eur",
    provisioningEnabled: true,
    maxNumbersPerTenant: 1,
    provisioningRedriveMaxAgeMs: 3_600_000,
    geoEnabled: false,
    provisioningCountry: "US",
    forceNumberCountry: "",
  });
  const instanz = makeProvisioningOrchestrator({
    store: fassade,
    config: konfiguration,
    queue,
    billing,
    metering,
    numberProvisioning: () => provisioner,
    handleProvisionJob,
    resolveProvisionRetry: () => ({ ok: false, fehler: "nicht_gebraucht" }),
    audit: () => {},
    classifyQueuedProvisioningJobs,
    findNumber,
  });
  return {
    instanz,
    kaufen: (nummer, auftrag) => {
      wiederholbar.job = { id: auftrag.id, idempotencyKey: auftrag.idempotencyKey, payload: { numberId: nummer.id, tenantId: nummer.tenantId } };
      return instanz.runProvisioningDrainExclusive();
    },
  };
}

async function sperreBei(tenantId, vorgang, bedingung) {
  const name = `test_sperre_${tenantId}`;
  await laufendesHermes().db.exec(`
    CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
    CREATE TRIGGER ${name} BEFORE ${vorgang} ON number
      FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}' AND ${bedingung}) EXECUTE FUNCTION ${name}();`);
  return () => laufendesHermes().db.exec(`DROP TRIGGER ${name} ON number;`);
}

test("K9: scheitert das Schreiben vor Hold und Bestellung, gibt es keinen Anbieteraufruf", async () => {
  const { nummer, auftrag } = await mandantAnlegen(MANDANT_SPERRE);
  const entsperren = await sperreBei(MANDANT_SPERRE, "UPDATE", "TRUE");
  const billing = fakeBilling();
  const provisioner = fakeProvisioner();

  await assert.rejects(orchestrator({ bezahlt: true, provisioner, billing }).kaufen(nummer, auftrag), /gesperrt/);
  await entsperren();

  assert.deepEqual(provisioner.log, []);
  assert.deepEqual(billing.log, []);
  assert.deepEqual((await nummerZeilen(MANDANT_SPERRE)).map((zeile) => zeile.status), ["provisioning"]);
});

test("K10: laesst sich die gekaufte Nummer nicht schreiben, bleibt der Auftrag offen und ungebucht, und die Wiederholung uebernimmt die Bestellung, schreibt done und bucht einen Monatsbeleg", async (t) => {
  t.mock.method(console, "error", () => {});
  const { nummer, auftrag } = await mandantAnlegen(MANDANT_NACH_KAUF);
  const beiTelnyx = [];
  const provisioner = anbieter("+12025550114", "pn_k10", {
    bestellungenZurReferenz: async () => beiTelnyx,
    orderNumber: async ({ e164 }) => {
      beiTelnyx.push({ status: BESTELLSTATUS.ERFOLG, e164, providerNumberId: "pn_k10" });
      return { e164, providerNumberId: "pn_k10" };
    },
  });
  const belege = [];
  const lauf = orchestrator({
    bezahlt: true,
    provisioner,
    metering: { recordNumberMonthMeter: (n) => belege.push(n.id) },
  });
  const entsperren = await sperreBei(MANDANT_NACH_KAUF, "UPDATE", "NEW.status = 'active'");

  await assert.rejects(lauf.kaufen(nummer, auftrag), /gesperrt/);

  assert.deepEqual(belege, [], "gebucht wird erst fuer eine Nummer, die in der Datenbank aktiv ist");
  assert.notEqual((await auftragZeilen(MANDANT_NACH_KAUF))[0].status, "done");
  assert.deepEqual((await nummerZeilen(MANDANT_NACH_KAUF)).map((zeile) => zeile.status), ["provisioning"]);

  await entsperren();
  await lauf.kaufen(nummer, auftrag);
  await speicher.schreibvorgaengeAbwarten();

  assert.deepEqual(await auftragZeilen(MANDANT_NACH_KAUF), [{ id: auftrag.id, number_id: nummer.id, status: "done" }]);
  assert.deepEqual((await nummerZeilen(MANDANT_NACH_KAUF)).map((zeile) => [zeile.status, zeile.e164]), [["active", "+12025550114"]]);
  assert.equal(beiTelnyx.length, 1, "genau eine Bestellung");
  assert.deepEqual(belege, [nummer.id]);
});

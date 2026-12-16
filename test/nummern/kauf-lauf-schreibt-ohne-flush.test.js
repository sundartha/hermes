import assert from "node:assert/strict";
import { before, mock, test } from "node:test";

const MANDANT_BEZAHLT = "t_k9_bezahlt";
const MANDANT_OHNE = "t_k9_ohne";
const MANDANT_SPERRE = "t_k9_sperre";
const MANDANT_ROLLBACK = "t_k9_rollback";
const MANDANT_NACH_KAUF = "t_k10_nach_kauf";
const MANDANT_ABGLEICH = "t_k9_abgleich";
const ANGELEGT_AM = "2026-11-30T10:00:00.000Z";
const SETUP_GEBUEHR_CENT = 500;

const { starteHermesMitPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@kauf.invalid", ohneStartanruf: true });
const { OHNE_EL_ZUGANG, withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { fakeBilling, fakeProvisioner } = await import("../helpers.js");
const speicher = await import("../../src/store.js");
const { BOOTSTRAP_TENANT_ID } = await import("../../src/begriffe/mandant.ts");
const { makeProvisioningOrchestrator } = await import("../../src/worker/provisioning-orchestrator.ts");
const { handleProvisionJob } = await import("../../src/worker/provisioning.ts");
const { PROVISION_NUMBER_JOB } = await import("../../src/begriffe/nummern-vergabe.ts");


const abfrage = async (sql, werte) => (await laufendesHermes().db.query(sql, werte)).rows;

async function imMandanten(tenantId, sql) {
  return laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    return (await transaktion.query(sql, [tenantId])).rows;
  });
}

const nummerZeilen = (tenantId) =>
  imMandanten(tenantId, "SELECT id, status, e164, provider_number_id, payment_intent_id FROM number WHERE tenant_id = $1 ORDER BY id");
const auftragZeilen = (tenantId) =>
  imMandanten(tenantId, "SELECT id, number_id, status FROM provisioning_job WHERE tenant_id = $1 ORDER BY id");

const findNumber = (zustand, id) => zustand.numbers.find((nummer) => nummer.id === id) ?? null;

function recordProvisioningJob(zustand, { numberId, tenantId, idempotencyKey }) {
  const job = { id: `job_${numberId}`, numberId, tenantId, kind: PROVISION_NUMBER_JOB, status: "queued", idempotencyKey, attempts: 0, lastError: null, createdAt: ANGELEGT_AM };
  zustand.provisioningJobs.push(job);
  return job;
}

function markProvisioningJob(zustand, id, status) {
  Object.assign(zustand.provisioningJobs.find((job) => job.id === id), { status });
}

const classifyQueuedProvisioningJobs = (zustand) => ({
  close: zustand.provisioningJobs.filter((job) => job.status === "queued" && findNumber(zustand, job.numberId)?.status !== "requested"),
  hold: [],
  redrive: [],
});

const warnungstexte = ({ mock: attrappe }) => attrappe.calls.map(({ arguments: argumente }) => argumente[0]).join("\n");
const auftragImSpeicher = (id) => speicher.load().provisioningJobs.find((job) => job.id === id);

const auftragMitNummer = (tenantId, nummernId, status) => ({
  id: `job_${tenantId}`,
  tenantId,
  numberId: nummernId,
  kind: PROVISION_NUMBER_JOB,
  status,
  idempotencyKey: `${PROVISION_NUMBER_JOB}_${nummernId}`,
  createdAt: ANGELEGT_AM,
  attempts: 0,
});

before(async () => {
  await laufendesHermes().anmelden();
  await speicher.drainFlushes();
  speicher
    .load()
    .provisioningJobs.push(auftragMitNummer(BOOTSTRAP_TENANT_ID, "num_gibt_es_nicht", "queued"));
});

async function mandantAnlegen(tenantId, { karte = true } = {}) {
  await abfrage("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [tenantId]);
  await speicher.ensureTenant(tenantId);
  const zustand = speicher.load();
  if (!zustand.tenants.some(({ id }) => id === tenantId)) zustand.tenants.push({ id: tenantId, status: "active" });
  if (karte) speicher.setTenantStripe(tenantId, { customerId: "cus_k9", paymentMethodId: "pm_k9", paymentMethodType: "card" });
  const nummer = {
    id: `num_${tenantId}`,
    tenantId,
    provider: "telnyx",
    status: "requested",
    country: "US",
    e164: null,
    providerNumberId: null,
    paymentIntentId: null,
  };
  zustand.numbers.push(nummer);
  const auftrag = recordProvisioningJob(zustand, { numberId: nummer.id, tenantId, idempotencyKey: `${PROVISION_NUMBER_JOB}_${nummer.id}` });
  return { nummer, auftrag };
}

const anbieter = (e164, providerNumberId, ueberschreibungen = {}) => {
  const bestellt = [];
  const attrappe = fakeProvisioner({
    searchNumbers: async () => [{ e164 }],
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
    maxNumbers: 50,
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
    recordProvisioningJob,
    markProvisioningJob,
    classifyQueuedProvisioningJobs,
    findNumber,
  });
  return {
    instanz,
    kaufen: (nummer, auftrag) => {
      wiederholbar.job = { id: auftrag.id, idempotencyKey: auftrag.idempotencyKey, payload: { numberId: nummer.id } };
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

test("K9: provisioning steht vor der Bestellung, Rufnummer und active danach, der Auftrag ist done - ohne dass der Flush schreibt", async () => {
  const { nummer, auftrag } = await mandantAnlegen(MANDANT_OHNE);
  const gesehen = [];
  const provisioner = anbieter("+12025550111", "pn_k9_ohne", {
    orderNumber: async ({ e164 }) => {
      gesehen.push((await nummerZeilen(MANDANT_OHNE)).map((zeile) => [zeile.status, zeile.e164]));
      return { e164, providerNumberId: "pn_k9_ohne" };
    },
  });

  await orchestrator({ provisioner }).kaufen(nummer, auftrag);
  await speicher.drainFlushes().catch(() => {});

  assert.deepEqual(gesehen, [[["provisioning", null]]]);
  assert.deepEqual(await nummerZeilen(MANDANT_OHNE), [
    { id: nummer.id, status: "active", e164: "+12025550111", provider_number_id: "pn_k9_ohne", payment_intent_id: "pi_fake_1" },
  ], "jeder Kauf haelt die Einrichtungsgebuehr, die Nummer traegt den PaymentIntent");
  assert.deepEqual(await auftragZeilen(MANDANT_OHNE), [{ id: auftrag.id, number_id: nummer.id, status: "done" }]);
});

test("K9: PaymentIntent und capturing stehen vor dem Einzug, active mit Rufnummer direkt danach", async () => {
  const { nummer, auftrag } = await mandantAnlegen(MANDANT_BEZAHLT, { karte: true });
  const vorEinzug = [];
  const vorBestellung = [];
  const billing = fakeBilling({
    captureHold: async () => {
      vorEinzug.push((await nummerZeilen(MANDANT_BEZAHLT)).map((zeile) => [zeile.status, zeile.payment_intent_id]));
    },
  });
  const provisioner = anbieter("+12025550112", "pn_k9_bezahlt", {
    orderNumber: async ({ e164 }) => {
      vorBestellung.push((await nummerZeilen(MANDANT_BEZAHLT)).map((zeile) => zeile.status));
      return { e164, providerNumberId: "pn_k9_bezahlt" };
    },
  });
  const belege = [];

  await orchestrator({ bezahlt: true, provisioner, billing, metering: { recordNumberMonthMeter: (n) => belege.push(n.id) } }).kaufen(nummer, auftrag);
  await speicher.drainFlushes().catch(() => {});

  assert.deepEqual(vorBestellung, [["provisioning"]]);
  assert.deepEqual(vorEinzug, [[["capturing", "pi_fake_1"]]]);
  assert.deepEqual(await nummerZeilen(MANDANT_BEZAHLT), [
    { id: nummer.id, status: "active", e164: "+12025550112", provider_number_id: "pn_k9_bezahlt", payment_intent_id: "pi_fake_1" },
  ]);
  assert.deepEqual(belege, [nummer.id]);
});

test("K9: scheitert der Einzug, stehen failed und released nach der Rücknahme in der Datenbank", async () => {
  const { nummer, auftrag } = await mandantAnlegen(MANDANT_ROLLBACK, { karte: true });
  const billing = fakeBilling({
    captureHold: async () => {
      throw new Error("Karte abgelehnt");
    },
  });
  const provisioner = anbieter("+12025550113", "pn_k9_rollback", {
    releaseNumber: async (kennung) => {
      freigegeben.push(kennung);
    },
  });
  const freigegeben = [];

  await assert.rejects(orchestrator({ bezahlt: true, provisioner, billing }).kaufen(nummer, auftrag), /Karte abgelehnt/);
  await speicher.drainFlushes().catch(() => {});

  assert.deepEqual(freigegeben, ["pn_k9_rollback"]);
  assert.deepEqual((await nummerZeilen(MANDANT_ROLLBACK)).map((zeile) => zeile.status), ["released"]);
});

test("K9: scheitert das Schreiben vor Hold und Bestellung, gibt es keinen Anbieteraufruf", async () => {
  const { nummer, auftrag } = await mandantAnlegen(MANDANT_SPERRE, { karte: true });
  const entsperren = await sperreBei(MANDANT_SPERRE, "INSERT", "TRUE");
  const billing = fakeBilling();
  const provisioner = fakeProvisioner();

  await assert.rejects(orchestrator({ bezahlt: true, provisioner, billing }).kaufen(nummer, auftrag), /gesperrt/);
  await entsperren();

  assert.deepEqual(provisioner.log, []);
  assert.deepEqual(billing.log, []);
  assert.deepEqual(await nummerZeilen(MANDANT_SPERRE), []);
  assert.equal(findNumber(speicher.load(), nummer.id).status, "failed");
});

test("K10: scheitert das Schreiben nach gelungenem Kauf, wird der Auftrag nicht failed, der Monatsbeleg gebucht und die Wiederholung schreibt done", async () => {
  const { nummer, auftrag } = await mandantAnlegen(MANDANT_NACH_KAUF, { karte: true });
  const provisioner = anbieter("+12025550114", "pn_k10");
  const belege = [];
  const lauf = orchestrator({
    bezahlt: true,
    provisioner,
    metering: { recordNumberMonthMeter: (n) => belege.push(n.id) },
  });
  await speicher.nummernSichern(MANDANT_NACH_KAUF);
  const entsperren = await sperreBei(MANDANT_NACH_KAUF, "UPDATE", "NEW.status = 'active'");

  const warnungen = mock.method(console, "warn", () => {});
  await assert.rejects(lauf.kaufen(nummer, auftrag), /gesperrt/);
  warnungen.mock.restore();
  assert.match(
    warnungstexte(warnungen),
    new RegExp(`\\[nummern-sichern\\] FEHLGESCHLAGEN number=${nummer.id}: .*gesperrt.* - Stand bleibt im Speicher, die Wiederholung schreibt ihn`),
  );

  assert.equal(findNumber(speicher.load(), nummer.id).status, "active");
  assert.equal(auftragImSpeicher(auftrag.id).status, "done");
  assert.deepEqual(belege, [nummer.id]);
  assert.deepEqual((await auftragZeilen(MANDANT_NACH_KAUF)).map((zeile) => zeile.status), ["done"]);

  await entsperren();
  await lauf.kaufen(nummer, auftrag);
  await speicher.drainFlushes().catch(() => {});

  assert.deepEqual(await auftragZeilen(MANDANT_NACH_KAUF), [{ id: auftrag.id, number_id: nummer.id, status: "done" }]);
  assert.deepEqual((await nummerZeilen(MANDANT_NACH_KAUF)).map((zeile) => zeile.status), ["active"]);
  assert.deepEqual(provisioner.bestellt, ["+12025550114"]);
  assert.deepEqual(belege, [nummer.id]);
});

test("K9: der Abgleich schreibt den Abschluss eines erledigten Auftrags in die Datenbank", async () => {
  const { nummer, auftrag } = await mandantAnlegen(MANDANT_ABGLEICH);
  nummer.status = "active";
  await speicher.nummernSichern(MANDANT_ABGLEICH);
  assert.deepEqual((await auftragZeilen(MANDANT_ABGLEICH)).map((zeile) => zeile.status), ["queued"]);

  await orchestrator({ provisioner: fakeProvisioner() }).instanz.reconcileOrphanedProvisioning();
  await speicher.drainFlushes().catch(() => {});

  assert.deepEqual(await auftragZeilen(MANDANT_ABGLEICH), [{ id: auftrag.id, number_id: nummer.id, status: "done" }]);
});

test("K9: Sichern für einen Mandanten, den der Speicher nicht kennt, schreibt nichts und wirft nicht", async () => {
  const unbekannt = "t_k9_unbekannt";
  speicher.load().numbers.push({ id: "num_k9_unbekannt", tenantId: unbekannt, status: "requested", e164: null, country: "US" });

  await speicher.nummernSichern(unbekannt);

  assert.deepEqual(await abfrage("SELECT id FROM tenant WHERE id = $1", [unbekannt]), []);
});

const MANDANT_MIT_EINTRAG = "t_k9_mit_eintrag";
const MANDANT_OHNE_EINTRAG = "t_k9_ohne_eintrag";
const MANDANT_OHNE_NUMMER = "t_k9_ohne_nummer";
const MANDANT_JSON = "t_k9_json";

const zaehlendeFassade = (aufrufe) => ({
  ...speicher,
  nummernSichern: (...argumente) => {
    aufrufe.push(argumente);
    return speicher.nummernSichern(...argumente);
  },
});

test("K9: ohne Auftragseintrag, aber mit Nummer, sichert der Lauf den Mandanten der Nummer genauso oft wie mit Eintrag", async () => {
  const mitEintrag = await mandantAnlegen(MANDANT_MIT_EINTRAG);
  const aufrufeMit = [];
  await orchestrator({ fassade: zaehlendeFassade(aufrufeMit), provisioner: anbieter("+12025550116", "pn_k9_mit_eintrag") }).kaufen(mitEintrag.nummer, mitEintrag.auftrag);

  const { nummer, auftrag } = await mandantAnlegen(MANDANT_OHNE_EINTRAG);
  const zustand = speicher.load();
  zustand.provisioningJobs = zustand.provisioningJobs.filter((job) => job.id !== auftrag.id);
  const aufrufe = [];
  await orchestrator({ fassade: zaehlendeFassade(aufrufe), provisioner: anbieter("+12025550115", "pn_k9_ohne_eintrag") }).kaufen(nummer, auftrag);
  await speicher.drainFlushes().catch(() => {});

  assert.deepEqual(await nummerZeilen(MANDANT_OHNE_EINTRAG), [
    { id: nummer.id, status: "active", e164: "+12025550115", provider_number_id: "pn_k9_ohne_eintrag", payment_intent_id: "pi_fake_1" },
  ], "jeder Kauf haelt die Einrichtungsgebuehr, die Nummer traegt den PaymentIntent");
  assert.deepEqual(aufrufe.map(([mandant]) => mandant).filter((m) => m !== MANDANT_OHNE_EINTRAG), []);
  assert.equal(aufrufe.length, aufrufeMit.length);
  assert.ok(aufrufe.length > 0);
});

test("K9: ohne Auftragseintrag und ohne Nummer wirft der Lauf nicht und sichert keinen Mandanten", async () => {
  const aufrufe = [];
  const auftrag = { id: "job_ohne_nummer", idempotencyKey: `${PROVISION_NUMBER_JOB}_num_ohne_nummer` };

  await orchestrator({ fassade: zaehlendeFassade(aufrufe), provisioner: fakeProvisioner() }).kaufen({ id: "num_ohne_nummer" }, auftrag);

  assert.deepEqual(aufrufe, []);
  assert.deepEqual(await abfrage("SELECT id FROM tenant WHERE id = $1", [MANDANT_OHNE_NUMMER]), []);
});

test("K9: ein Speicher ohne nummernSichern schliesst den Auftrag im Abgleich ohne Fehlermeldung", async () => {
  const { nummer, auftrag } = await mandantAnlegen(MANDANT_JSON);
  nummer.status = "active";
  await speicher.nummernSichern(MANDANT_JSON);
  const fehler = mock.method(console, "error", () => {});

  await orchestrator({ fassade: { ...speicher, nummernSichern: undefined }, provisioner: fakeProvisioner() }).instanz.reconcileOrphanedProvisioning();
  fehler.mock.restore();

  assert.equal(auftragImSpeicher(auftrag.id).status, "done");
  assert.doesNotMatch(warnungstexte(fehler), /\[provision-reconcile\] close:/);
});

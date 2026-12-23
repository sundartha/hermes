import assert from "node:assert/strict";
import { before, test } from "node:test";

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const FEHLERTEXT = { error: "persistence_failed" };
const PRIVATE_NUMMER = "+4917312345690";
const FREMDER_MANDANT = "t_fremd_nur_im_speicher";
const FREMDE_ANBIETERKENNUNG = "pnum_nur_im_speicher";
const ANGELEGT_AM = "2026-11-30T10:00:00.000Z";

process.env.MAX_NUMBERS = "20";

const { starteHermesMitPglite, LOGIN_SUB } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@onboard.invalid", ohneStartanruf: true });
const speicher = await import("../../src/store.js");
const { BOOTSTRAP_TENANT_ID, tenantIdForSubject } = await import("../../src/begriffe/mandant.ts");

const auftrag = (id, tenantId, numberId) => ({
  id,
  tenantId,
  numberId,
  kind: "provision_number",
  status: "queued",
  idempotencyKey: id,
  createdAt: ANGELEGT_AM,
  attempts: 0,
});

let sitzung = "";

before(async () => {
  sitzung = (await laufendesHermes().anmelden()).sessionCookie;
  await laufendesHermes().db.query(
    "UPDATE tenant SET status = 'active' WHERE id IN (SELECT tenant_id FROM account WHERE sub = $1)",
    [LOGIN_SUB],
  );
  await speicher.drainFlushes();
  speicher.load().provisioningJobs.push(auftrag("job_fremd_ohne_nummer", BOOTSTRAP_TENANT_ID, "num_gibt_es_nicht"));
});

const onboard = (koerper) =>
  laufendesHermes().anfrage("/api/onboard", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: sitzung },
    body: JSON.stringify({ country: "DE", ...koerper }),
  });

const flushScheitert = () => {
  speicher.save();
  return assert.rejects(speicher.drainFlushes(), /provisioning_job/);
};

const flushAbwarten = () => speicher.drainFlushes().catch(() => {});

const abfrage = async (sql, werte) => (await laufendesHermes().db.query(sql, werte)).rows;

async function imMandanten(tenantId, sql) {
  return laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    return (await transaktion.query(sql, [tenantId])).rows;
  });
}

const mandantZeilen = (tenantId) =>
  abfrage(
    "SELECT status, owner_name, first_name, private_number, country, timezone, idp_subject FROM tenant WHERE id = $1",
    [tenantId],
  );

const nummerZeilen = (tenantId) =>
  imMandanten(tenantId, "SELECT id, status, country, provider_number_id FROM number WHERE tenant_id = $1 ORDER BY id");

const auftragZeilen = (tenantId) =>
  imMandanten(tenantId, "SELECT id, number_id, status FROM provisioning_job WHERE tenant_id = $1 ORDER BY id");

async function nummerSchreibenSperren(tenantId) {
  await laufendesHermes().db.exec(`
    CREATE OR REPLACE FUNCTION test_nummer_gesperrt() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: Nummer gesperrt'; END $$;
    CREATE TRIGGER test_nummer_gesperrt BEFORE INSERT ON number
      FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}') EXECUTE FUNCTION test_nummer_gesperrt();`);
  return () => laufendesHermes().db.exec("DROP TRIGGER test_nummer_gesperrt ON number;");
}

test("K1: Mandant, Stammdaten und Nummer stehen nach dem Onboarding in der Datenbank, obwohl der Flush scheitert, fremde Zeilen bleiben unberuehrt", async () => {
  const tenantId = tenantIdForSubject("k1-neu");
  const zustand = speicher.load();
  zustand.tenants.push({ id: FREMDER_MANDANT, status: "active" });
  zustand.numbers.find((nummer) => nummer.id === "num_kv2").providerNumberId = FREMDE_ANBIETERKENNUNG;

  const antwort = await onboard({ idpSubject: "k1-neu", firstName: "Erika", lastName: "Muster", privateNumber: PRIVATE_NUMMER });
  assert.equal(antwort.status, HTTP_OK);
  const { numberId } = await antwort.json();
  await flushScheitert();

  assert.deepEqual(await mandantZeilen(tenantId), [
    {
      status: "active",
      owner_name: "Erika Muster",
      first_name: "Erika",
      private_number: PRIVATE_NUMMER,
      country: "DE",
      timezone: "Europe/Berlin",
      idp_subject: "k1-neu",
    },
  ]);
  assert.deepEqual(await nummerZeilen(tenantId), [{ id: numberId, status: "provisioning", country: "US", provider_number_id: null }]);
  assert.deepEqual(await mandantZeilen(FREMDER_MANDANT), []);
  assert.deepEqual(
    (await nummerZeilen(BOOTSTRAP_TENANT_ID)).map((zeile) => [zeile.id, zeile.provider_number_id]),
    [["num_kv2", null]],
  );
  assert.deepEqual(await auftragZeilen(BOOTSTRAP_TENANT_ID), []);
});

test("K1: ein von einer anderen Instanz geloeschter bekannter Mandant entsteht durch das Onboarding nicht neu", async () => {
  const tenantId = "t_k1_geloescht";
  await abfrage("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [tenantId]);
  assert.equal(await speicher.ensureTenant(tenantId), true);
  await abfrage("DELETE FROM tenant WHERE id = $1", [tenantId]);

  const antwort = await onboard({ tenantId });
  await flushAbwarten();

  assert.equal(antwort.status, HTTP_SERVICE_UNAVAILABLE);
  assert.deepEqual(await mandantZeilen(tenantId), []);
  assert.deepEqual(await nummerZeilen(tenantId), []);
});

test("K1: ein beim Onboarding angelegter Mandant gilt als bekannt und seine geschriebene Nummer wird nicht erneut ueberschrieben", async () => {
  const tenantId = tenantIdForSubject("k1-bekannt");
  const antwort = await onboard({ idpSubject: "k1-bekannt" });
  await flushAbwarten();
  assert.equal((await mandantZeilen(tenantId)).length, 1);
  const { numberId } = await antwort.json();

  await imMandanten(tenantId, "UPDATE number SET status = 'active' WHERE tenant_id = $1");
  await speicher.nummernSichern(tenantId);
  assert.deepEqual(await nummerZeilen(tenantId), [{ id: numberId, status: "active", country: "US", provider_number_id: null }]);

  await abfrage("DELETE FROM tenant WHERE id = $1", [tenantId]);
  await speicher.nummernSichern(tenantId);
  assert.deepEqual(await mandantZeilen(tenantId), []);
});

test("K1: das gezielte Schreiben legt die Nummer vor ihrem Auftrag an und setzt einen geschriebenen Auftrag nicht zurueck", async () => {
  const tenantId = tenantIdForSubject("k1-auftrag");
  await onboard({ idpSubject: "k1-auftrag" });
  await flushAbwarten();
  assert.equal((await nummerZeilen(tenantId)).length, 1);
  const zustand = speicher.load();
  zustand.numbers.push({ id: "num_k1_zweite", tenantId, provider: "telnyx", status: "provisioning", country: "US" });
  zustand.provisioningJobs.push(auftrag("job_k1", tenantId, "num_k1_zweite"));

  await speicher.nummernSichern(tenantId);
  assert.deepEqual(await auftragZeilen(tenantId), [{ id: "job_k1", number_id: "num_k1_zweite", status: "queued" }]);

  await imMandanten(tenantId, "UPDATE provisioning_job SET status = 'done' WHERE tenant_id = $1");
  await speicher.nummernSichern(tenantId);
  assert.deepEqual(await auftragZeilen(tenantId), [{ id: "job_k1", number_id: "num_k1_zweite", status: "done" }]);
});

test("K2: scheitert das gezielte Schreiben, meldet die Route auch mit abgeschaltetem Provisioning 503, es bleibt weder Kunde noch Nummer zurueck, auch spaeteres Speichern holt sie nicht nach, und der zweite Versuch gelingt", async () => {
  const tenantId = tenantIdForSubject("k2-aus");
  const entsperren = await nummerSchreibenSperren(tenantId);

  const antwort = await onboard({ idpSubject: "k2-aus" });
  await flushAbwarten();
  await entsperren();

  assert.equal(antwort.status, HTTP_SERVICE_UNAVAILABLE);
  assert.deepEqual(await antwort.json(), FEHLERTEXT);
  await speicher.nummernSichern(tenantId);
  assert.deepEqual(await mandantZeilen(tenantId), []);
  assert.deepEqual(await nummerZeilen(tenantId), []);

  const zweiter = await onboard({ idpSubject: "k2-aus" });
  await flushAbwarten();
  assert.equal(zweiter.status, HTTP_OK);
  const { numberId } = await zweiter.json();
  assert.equal((await mandantZeilen(tenantId)).length, 1);
  assert.deepEqual((await nummerZeilen(tenantId)).map(({ id }) => id), [numberId]);
});

async function mitEingeschaltetemProvisioning(provisioning, aktion) {
  const { default: express } = await import("express");
  const { makeOnboardRoutes } = await import("../../src/routes/api-onboard.js");
  const { operatorAuthPassThrough } = await import("../operator-route-app.js");
  const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
  const { abrufMitFrist } = await import("../gemeinsam/antwortfrist.mjs");
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      store: speicher,
      config: withConfigNamespaces({
        provisioningEnabled: true,
        geoEnabled: false,
        provisioningCountry: "DE",
        maxNumbers: 20,
        maxNumbersPerTenant: 1,
        defaultTenantBudgetCents: 0,
      }),
      audit: () => {},
      provisioning,
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const server = await new Promise((fertig) => {
    const gestartet = app.listen(0, "127.0.0.1", () => fertig(gestartet));
  });
  const senden = (koerper) =>
    abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/onboard`, {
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

test("K2: scheitert das gezielte Schreiben bei eingeschaltetem Provisioning, antwortet die Route 503 und es gibt keinen Anbieteraufruf", async () => {
  const tenantId = "t_k2_an";
  await abfrage("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [tenantId]);
  await speicher.ensureTenant(tenantId);
  const entsperren = await nummerSchreibenSperren(tenantId);
  const anbieterAufrufe = [];
  const provisioning = {
    queueProvisioning: async () => {
      anbieterAufrufe.push("einreihen");
      return { ok: true, wert: { jobId: "job_k2" } };
    },
    runProvisioningDrainExclusive: async () => {
      anbieterAufrufe.push("kaufen");
    },
  };

  const antwort = await mitEingeschaltetemProvisioning(provisioning, (senden) => senden({ tenantId, country: "DE" }));
  await entsperren();

  assert.equal(antwort.status, HTTP_SERVICE_UNAVAILABLE);
  assert.deepEqual(await antwort.json(), FEHLERTEXT);
  assert.deepEqual(anbieterAufrufe, []);
});

test("K5: nach einem gescheiterten Onboarding blockiert kein Rest den Mandanten, der zweite Versuch legt eine neue Nummer an", async () => {
  const tenantId = tenantIdForSubject("k5-zweiter");
  const entsperren = await nummerSchreibenSperren(tenantId);
  const gescheitert = await onboard({ idpSubject: "k5-zweiter" });
  await flushAbwarten();
  await entsperren();

  assert.equal(gescheitert.status, HTTP_SERVICE_UNAVAILABLE);
  assert.deepEqual(
    speicher.load().numbers.filter((nummer) => nummer.tenantId === tenantId),
    [],
  );

  const zweiter = await onboard({ idpSubject: "k5-zweiter" });
  assert.equal(zweiter.status, HTTP_OK);
  const { numberId } = await zweiter.json();
  await flushAbwarten();
  assert.deepEqual(await nummerZeilen(tenantId), [{ id: numberId, status: "provisioning", country: "US", provider_number_id: null }]);
});

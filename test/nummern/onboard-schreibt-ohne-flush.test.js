import assert from "node:assert/strict";
import { before, test } from "node:test";

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const FEHLERTEXT = { error: "persistence_failed" };
const PRIVATE_NUMMER = "+4917312345690";
const FREMDER_MANDANT = "t_fremd_nur_im_speicher";

process.env.MAX_NUMBERS = "20";

const { starteHermesMitPglite, LOGIN_SUB } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@onboard.invalid", ohneStartanruf: true });
const speicher = await import("../../src/store.js");
const { FLUSH_HINDERNIS, hindernisFuerDenFlush } = await import("../gemeinsam/flush-verhalten-hilfe.mjs");
const { tenantIdForSubject } = await import("../../src/begriffe/mandant.ts");

let sitzung = "";
let hindernisEntfernen = () => {};

before(async () => {
  sitzung = (await laufendesHermes().anmelden()).sessionCookie;
  await laufendesHermes().db.query(
    "UPDATE tenant SET status = 'active' WHERE id IN (SELECT tenant_id FROM account WHERE sub = $1)",
    [LOGIN_SUB],
  );
  await speicher.drainFlushes();
  hindernisEntfernen = hindernisFuerDenFlush(speicher);
});

const onboard = (koerper) =>
  laufendesHermes().anfrage("/api/onboard", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: sitzung },
    body: JSON.stringify({ country: "DE", ...koerper }),
  });

const flushScheitert = () => {
  speicher.save();
  return assert.rejects(speicher.drainFlushes(), FLUSH_HINDERNIS);
};

const flushAbwarten = () => speicher.drainFlushes().catch(() => {});

async function speichernOhneHindernis() {
  hindernisEntfernen();
  try {
    speicher.save();
    await speicher.drainFlushes();
  } finally {
    hindernisEntfernen = hindernisFuerDenFlush(speicher);
  }
}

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
  speicher.load().tenants.push({ id: FREMDER_MANDANT, status: "active" });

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
});

test("K1: meldet sich ein von einer anderen Instanz geloeschter Mandant neu an, entsteht ein leerer Kunde ohne die alten Daten", async () => {
  const tenantId = "t_k1_geloescht";
  await abfrage("INSERT INTO tenant (id, status, owner_name, first_name, private_number, idp_subject) VALUES ($1, 'active', 'Alte Person', 'Alte', $2, 'k1-alt')", [tenantId, PRIVATE_NUMMER]);
  assert.equal(await speicher.ensureTenant(tenantId), true);
  await abfrage("DELETE FROM tenant WHERE id = $1", [tenantId]);
  await speichernOhneHindernis();
  assert.deepEqual(await mandantZeilen(tenantId), [], "das Speichern allein legt ihn nicht wieder an");

  const antwort = await onboard({ tenantId });
  await flushAbwarten();

  assert.equal(antwort.status, HTTP_OK);
  const { numberId } = await antwort.json();
  const [{ owner_name, first_name, private_number, idp_subject }, ...weitere] = await mandantZeilen(tenantId);
  assert.deepEqual({ owner_name, first_name, private_number, idp_subject }, { owner_name: null, first_name: null, private_number: null, idp_subject: null });
  assert.deepEqual(weitere, []);
  assert.deepEqual((await nummerZeilen(tenantId)).map(({ id }) => id), [numberId]);
});

test("K1: spaeteres Speichern ueberschreibt weder die Nummer eines beim Onboarding angelegten Mandanten noch legt es ihn nach dem Loeschen wieder an", async () => {
  const tenantId = tenantIdForSubject("k1-bekannt");
  const antwort = await onboard({ idpSubject: "k1-bekannt" });
  await flushAbwarten();
  assert.equal((await mandantZeilen(tenantId)).length, 1);
  const { numberId } = await antwort.json();

  await imMandanten(tenantId, "UPDATE number SET status = 'active' WHERE tenant_id = $1");
  await speichernOhneHindernis();
  assert.deepEqual(await nummerZeilen(tenantId), [{ id: numberId, status: "active", country: "US", provider_number_id: null }]);

  await abfrage("DELETE FROM tenant WHERE id = $1", [tenantId]);
  await speichernOhneHindernis();
  assert.deepEqual(await mandantZeilen(tenantId), []);
});

test("K2: scheitert das gezielte Schreiben, meldet die Route auch mit abgeschaltetem Provisioning 503, es bleibt weder Kunde noch Nummer zurueck, auch spaeteres Speichern holt sie nicht nach, und der zweite Versuch gelingt", async () => {
  const tenantId = tenantIdForSubject("k2-aus");
  const entsperren = await nummerSchreibenSperren(tenantId);

  const antwort = await onboard({ idpSubject: "k2-aus" });
  await flushAbwarten();
  await entsperren();

  assert.equal(antwort.status, HTTP_SERVICE_UNAVAILABLE);
  assert.deepEqual(await antwort.json(), FEHLERTEXT);
  await speichernOhneHindernis();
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
  const { makeOnboardRoutes } = await import("../../src/kundenkonto/routen/api-onboard.js");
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
  assert.deepEqual(await nummerZeilen(tenantId), []);

  const zweiter = await onboard({ idpSubject: "k5-zweiter" });
  assert.equal(zweiter.status, HTTP_OK);
  const { numberId } = await zweiter.json();
  await flushAbwarten();
  assert.deepEqual(await nummerZeilen(tenantId), [{ id: numberId, status: "provisioning", country: "US", provider_number_id: null }]);
});

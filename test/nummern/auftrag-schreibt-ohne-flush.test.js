import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { before, mock, test } from "node:test";

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const ZEITGRENZE_MS = 120_000;
const ANGELEGT_AM = "2026-11-30T10:00:00.000Z";
const ANBIETER = "https://telnyx.k8.invalid";

process.env.MAX_NUMBERS = "20";
process.env.PROVISIONING_ENABLED = "true";
process.env.TELNYX_API_KEY = "KEYtest-k8";
process.env.TELNYX_CONNECTION_ID = "k8-verbindung";
process.env.TELNYX_API_BASE = ANBIETER;

const { fristSignal } = await import("../gemeinsam/antwortfrist.mjs");
const { starteHermesMitPglite, LOGIN_SUB } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@onboard.invalid", ohneStartanruf: true });
const speicher = await import("../../src/store.js");
const { BOOTSTRAP_TENANT_ID } = await import("../../src/begriffe/mandant.ts");

const anbieterAufrufe = [];
const anbieterEreignisse = new EventEmitter();
const vorherigeAussenwelt = globalThis.fetch;
mock.method(globalThis, "fetch", async (url, optionen) => {
  if (new URL(String(url)).origin === ANBIETER) {
    anbieterAufrufe.push(String(url));
    anbieterEreignisse.emit("aenderung");
    return new Response("{}", { status: HTTP_SERVICE_UNAVAILABLE });
  }
  return vorherigeAussenwelt(url, { ...optionen, signal: fristSignal() });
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

const STATUS_EINER_NEUEN_NUMMER_ZWISCHEN_BESTELLUNG_UND_KAUF = new Set(["provisioning", "failed"]);
const zwischenstandAlsProvisioning = (zeilen) => zeilen.map((z) => (STATUS_EINER_NEUEN_NUMMER_ZWISCHEN_BESTELLUNG_UND_KAUF.has(z.status) ? { ...z, status: "provisioning" } : z));

const auftragZeilen = (tenantId) =>
  imMandanten(tenantId, "SELECT id, number_id FROM provisioning_job WHERE tenant_id = $1 ORDER BY id");

const flushScheitert = () => {
  speicher.save();
  return assert.rejects(speicher.drainFlushes(), /provisioning_job/);
};

const flushAbwarten = () => speicher.drainFlushes().catch(() => {});

const bisKaufversuch = (t, numberId) =>
  laufendesHermes().warteBis(t, () => anbieterAufrufe.some((adresse) => adresse.includes(numberId)), [anbieterEreignisse]);

let sitzung = "";

before(async () => {
  sitzung = (await laufendesHermes().anmelden()).sessionCookie;
  await abfrage("UPDATE tenant SET status = 'active' WHERE id IN (SELECT tenant_id FROM account WHERE sub = $1)", [LOGIN_SUB]);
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

const senden = (pfad, koerper) =>
  laufendesHermes().anfrage(pfad, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: sitzung },
    body: JSON.stringify(koerper),
  });

async function bezahlterMandant(tenantId) {
  await abfrage("INSERT INTO tenant (id, status, kyc_level, country) VALUES ($1, 'active', 'card', 'DE')", [tenantId]);
  assert.equal(await speicher.ensureTenant(tenantId), true);
}

async function auftragAnlegenSperren(tenantId) {
  await laufendesHermes().db.exec(`
    CREATE OR REPLACE FUNCTION test_k8_gesperrt() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: Auftrag gesperrt'; END $$;
    CREATE TRIGGER test_k8_gesperrt BEFORE INSERT ON provisioning_job
      FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}') EXECUTE FUNCTION test_k8_gesperrt();`);
  return () => laufendesHermes().db.exec("DROP TRIGGER test_k8_gesperrt ON provisioning_job;");
}

test("K8: POST /api/onboard mit eingeschaltetem Provisioning schreibt Nummer und Auftrag, obwohl der Flush scheitert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const tenantId = "t_k8_onboard";
  await bezahlterMandant(tenantId);

  const antwort = await senden("/api/onboard", { tenantId, country: "DE" });
  assert.equal(antwort.status, HTTP_OK, await antwort.clone().text());
  const { numberId, jobId } = await antwort.json();
  await flushScheitert();
  await bisKaufversuch(t, numberId);

  assert.equal(jobId, `job_${numberId}`);
  assert.deepEqual(zwischenstandAlsProvisioning(await nummerZeilen(tenantId)), [{ id: numberId, status: "provisioning" }]);
  assert.deepEqual(await auftragZeilen(tenantId), [{ id: jobId, number_id: numberId }]);
  assert.deepEqual(await auftragZeilen(BOOTSTRAP_TENANT_ID), []);
  await flushAbwarten();
});

test("K8: POST /api/onboard/retry schreibt die neue Nummer und den Auftrag, obwohl der Flush scheitert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const tenantId = "t_k8_retry";
  await bezahlterMandant(tenantId);

  const antwort = await senden("/api/onboard/retry", { tenantId });
  assert.equal(antwort.status, HTTP_OK);
  const { numberId, jobId, reason } = await antwort.json();
  await flushScheitert();
  await bisKaufversuch(t, numberId);

  assert.equal(reason, "queued");
  assert.deepEqual(zwischenstandAlsProvisioning(await nummerZeilen(tenantId)), [{ id: numberId, status: "provisioning" }]);
  assert.deepEqual(await auftragZeilen(tenantId), [{ id: jobId, number_id: numberId }]);
  await flushAbwarten();
});

test("K8: scheitert das Schreiben des Auftrags, gibt es einen Persistenzfehler, keinen Anbieteraufruf und keine Nummer, und der naechste Anstoss legt genau eine Nummer mit Auftrag an", async () => {
  const tenantId = "t_k8_gesperrt";
  await bezahlterMandant(tenantId);
  const entsperren = await auftragAnlegenSperren(tenantId);
  anbieterAufrufe.length = 0;

  const antwort = await senden("/api/onboard/retry", { tenantId });
  await flushAbwarten();
  await entsperren();

  assert.equal(antwort.status, HTTP_SERVICE_UNAVAILABLE);
  assert.deepEqual(anbieterAufrufe, []);
  assert.deepEqual(await auftragZeilen(tenantId), []);
  assert.deepEqual(await nummerZeilen(tenantId), []);

  const danach = await senden("/api/onboard/retry", { tenantId });
  assert.equal(danach.status, HTTP_OK);
  const { numberId, jobId } = await danach.json();
  await flushAbwarten();
  assert.deepEqual((await nummerZeilen(tenantId)).map(({ id }) => id), [numberId]);
  assert.deepEqual(await auftragZeilen(tenantId), [{ id: jobId, number_id: numberId }]);
});

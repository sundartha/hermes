import assert from "node:assert/strict";
import { before, mock, test } from "node:test";

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const ANGELEGT_AM = "2026-11-30T10:00:00.000Z";
const WARTENDE_NUMMER = "num_k8_wartend";
const GESPERRTE_NUMMER = "num_k8_gesperrt";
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
const vorherigeAussenwelt = globalThis.fetch;
mock.method(globalThis, "fetch", async (url, optionen) => {
  if (new URL(String(url)).origin === ANBIETER) {
    anbieterAufrufe.push(String(url));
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

const flushScheitert = () => assert.rejects(speicher.drainFlushes(), /provisioning_job/);

const flushAbwarten = () => speicher.drainFlushes().catch(() => {});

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
  ungeschriebeneNummer(tenantId, WARTENDE_NUMMER, "released");

  const antwort = await senden("/api/onboard", { tenantId, country: "DE" });
  assert.equal(antwort.status, HTTP_OK, await antwort.clone().text());
  const { numberId, jobId } = await antwort.json();
  await flushScheitert();

  assert.equal(jobId, `job_${numberId}`);
  assert.deepEqual(zwischenstandAlsProvisioning(await nummerZeilen(tenantId)), [
    { id: numberId, status: "provisioning" },
    { id: WARTENDE_NUMMER, status: "released" },
  ].sort((a, b) => a.id.localeCompare(b.id)));
  assert.deepEqual(await auftragZeilen(tenantId), [{ id: jobId, number_id: numberId }]);
  assert.deepEqual(await auftragZeilen(BOOTSTRAP_TENANT_ID), []);
  await flushAbwarten();
});

test("K8: POST /api/onboard/retry schreibt die neue Nummer und den Auftrag, obwohl der Flush scheitert", async () => {
  const tenantId = "t_k8_retry";
  await bezahlterMandant(tenantId);

  const antwort = await senden("/api/onboard/retry", { tenantId });
  assert.equal(antwort.status, HTTP_OK);
  const { numberId, jobId, reason } = await antwort.json();
  await flushScheitert();

  assert.equal(reason, "queued");
  assert.deepEqual(zwischenstandAlsProvisioning(await nummerZeilen(tenantId)), [{ id: numberId, status: "provisioning" }]);
  assert.deepEqual(await auftragZeilen(tenantId), [{ id: jobId, number_id: numberId }]);
  await flushAbwarten();
});

test("K8: scheitert das Schreiben des Auftrags, antwortet die Wiederaufnahme mit Persistenzfehler und es gibt keinen Anbieteraufruf", async () => {
  const tenantId = "t_k8_gesperrt";
  await bezahlterMandant(tenantId);
  ungeschriebeneNummer(tenantId, GESPERRTE_NUMMER, "released");
  const entsperren = await nummerSchreibenSperren(GESPERRTE_NUMMER);
  anbieterAufrufe.length = 0;

  const antwort = await senden("/api/onboard/retry", { tenantId });
  await flushAbwarten();
  await entsperren();

  assert.equal(antwort.status, HTTP_SERVICE_UNAVAILABLE);
  assert.deepEqual(anbieterAufrufe, []);
  assert.deepEqual(await auftragZeilen(tenantId), []);
});

test("K5: nach gescheiterter Wiederaufnahme bleibt die nicht geschriebene Nummer nicht im Speicherstand", async () => {
  const tenantId = "t_k5_wiederaufnahme";
  const abgelehnt = "num_k5_wiederaufnahme";
  await bezahlterMandant(tenantId);
  ungeschriebeneNummer(tenantId, abgelehnt, "released");
  const entsperren = await nummerSchreibenSperren(abgelehnt);

  const antwort = await senden("/api/onboard/retry", { tenantId });
  await flushAbwarten();
  await entsperren();

  assert.equal(antwort.status, HTTP_SERVICE_UNAVAILABLE);
  assert.deepEqual(
    speicher.load().numbers.filter((nummer) => nummer.id === abgelehnt),
    [],
  );
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { config as basisKonfiguration } from "../../src/config.ts";
import { createQueue, makeProvisioningOrchestrator, handleProvisionJob } from "../../src/nummern/eingang.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { fakeBilling, makeConfigOverrides } from "../helpers.js";
import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const { withConfigOverrides } = makeConfigOverrides(basisKonfiguration);
const MANDANT = "t_kauf_besitz";
const NUMMER_ID = "num_kauf_besitz";
const E164 = "+12025550191";
const KENNUNG_A = "a-host:00000000-0000-4000-8000-0000000000a1";
const KENNUNG_B = "b-host:00000000-0000-4000-8000-0000000000b2";
const KENNUNG_C = "c-host:00000000-0000-4000-8000-0000000000c3";
const konfig = withConfigNamespaces({
  ...OHNE_EL_ZUGANG,
  paymentEnabled: false,
  provisioningEnabled: true,
  maxNumbersPerTenant: 1,
  provisioningRedriveMaxAgeMs: 3_600_000,
  geoEnabled: false,
  provisioningCountry: "US",
  forceNumberCountry: "",
});

function einzelverbindung(db) {
  let kette = Promise.resolve();
  return {
    withClient(arbeit) {
      const lauf = kette.then(() => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }));
      kette = lauf.catch(() => {});
      return lauf;
    },
  };
}

const kontext = (db) => db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);

async function lesen(db, text, werte = []) {
  await kontext(db);
  return (await db.query(text, werte)).rows;
}

async function besitzerDesAuftrags(db) {
  const [zeile] = await lesen(db, "SELECT instanz FROM provisioning_job");
  return zeile.instanz;
}

async function aufbau() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = einzelverbindung(db);
  await makePgStoreMitSperre(runner).init();
  await kontext(db);
  await db.query("INSERT INTO tenant (id, status, idp_subject, country, kyc_level, stripe_customer_id, stripe_payment_method_id, stripe_payment_method_type) VALUES ($1, 'active', $1, 'US', 'card', 'cus_kauf', 'pm_kauf', 'card')", [MANDANT]);
  await db.query("INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, 'telnyx', 'provisioning', 'US')", [NUMMER_ID, MANDANT]);
  return { db, runner, bestellungen: [] };
}

async function instanz(umgebung, kennung, kauf = konfig) {
  const { db, runner, bestellungen } = umgebung;
  const store = makePgStoreMitSperre(runner, { kennung });
  await store.init();
  store.besitzLage = () => db.query("SELECT kennung FROM instanz_lebenszeichen").then(
    ({ rows }) => ({ eigene: kennung, lebende: rows.map((zeile) => zeile.kennung) }),
    () => ({ eigene: kennung, lebende: null }),
  );
  const queue = withConfigOverrides({ queueBackend: "memory" }, () => createQueue());
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: kauf,
    queue,
    billing: fakeBilling(),
    metering: { recordNumberMonthMeter: () => {} },
    numberProvisioning: () => ({
      searchNumbers: async () => [{ e164: E164 }],
      bestellungenZurReferenz: async () => [],
      orderNumber: async ({ e164 }) => {
        bestellungen.push(kennung);
        return { e164, providerNumberId: "pn_besitz" };
      },
    }),
    handleProvisionJob,
    resolveProvisionRetry: () => ({ ok: false }),
    audit: () => {},
    classifyQueuedProvisioningJobs,
    findNumber,
  });
  return { store, orchestrator };
}

const findNumber = (zustand, id) => zustand.numbers.find((nummer) => nummer.id === id);
const classifyQueuedProvisioningJobs = (zustand) => ({
  close: [],
  hold: [],
  redrive: zustand.provisioningJobs.filter((job) => job.status === "queued" && findNumber(zustand, job.numberId)?.status === "provisioning"),
});

const lebt = (db, kennung) => db.query("INSERT INTO instanz_lebenszeichen (kennung, gemeldet_um) VALUES ($1, now()) ON CONFLICT (kennung) DO UPDATE SET gemeldet_um = now()", [kennung]);
const stirbt = (db, kennung) => db.query("DELETE FROM instanz_lebenszeichen WHERE kennung = $1", [kennung]);

async function abgleichenUndAbarbeiten(...instanzen) {
  await Promise.all(instanzen.map((eine) => eine.orchestrator.reconcileOrphanedProvisioning()));
  await Promise.all(instanzen.map((eine) => eine.orchestrator.runProvisioningDrainExclusive()));
  for (const eine of instanzen) await eine.store.schreibvorgaengeAbwarten();
}

async function auftragVonA(umgebung) {
  const a = await instanz(umgebung, KENNUNG_A);
  await lebt(umgebung.db, KENNUNG_A);
  assert.equal((await a.orchestrator.queueProvisioning(NUMMER_ID, MANDANT)).ok, true);
  return a;
}

test("Nummernkauf: B stoesst den Auftrag der lebenden A nicht an, weder beim Start noch im Takt", async () => {
  const umgebung = await aufbau();
  const fruehB = await instanz(umgebung, KENNUNG_B);
  await auftragVonA(umgebung);
  const spaetB = await instanz(umgebung, KENNUNG_C);
  await lebt(umgebung.db, KENNUNG_B);
  await lebt(umgebung.db, KENNUNG_C);
  await abgleichenUndAbarbeiten(fruehB, spaetB);
  assert.deepEqual(umgebung.bestellungen, []);
  assert.equal(await besitzerDesAuftrags(umgebung.db), KENNUNG_A);
});

test("Nummernkauf: faellt A aus, bestellt eine lebende B im Takt genau einmal und traegt sich ein, auch wenn B und C gleichzeitig laufen", async () => {
  const umgebung = await aufbau();
  const fruehB = await instanz(umgebung, KENNUNG_B);
  const c = await instanz(umgebung, KENNUNG_C);
  await auftragVonA(umgebung);
  await lebt(umgebung.db, KENNUNG_B);
  await lebt(umgebung.db, KENNUNG_C);
  await stirbt(umgebung.db, KENNUNG_A);
  await abgleichenUndAbarbeiten(fruehB, c);
  assert.equal(umgebung.bestellungen.length, 1);
  assert.ok([KENNUNG_B, KENNUNG_C].includes(await besitzerDesAuftrags(umgebung.db)));
  assert.equal(umgebung.bestellungen[0], await besitzerDesAuftrags(umgebung.db));
  assert.deepEqual(await lesen(umgebung.db, "SELECT status FROM provisioning_job"), [{ status: "done" }]);
});

test("Nummernkauf: ein Auftrag ohne Besitzer wird uebernommen und auch nach einem zweiten Takt nur einmal bestellt", async () => {
  const umgebung = await aufbau();
  const b = await instanz(umgebung, KENNUNG_B);
  await auftragVonA(umgebung);
  await lebt(umgebung.db, KENNUNG_A);
  await lebt(umgebung.db, KENNUNG_B);
  await kontext(umgebung.db);
  await umgebung.db.query("UPDATE provisioning_job SET instanz = NULL");
  await b.orchestrator.reconcileOrphanedProvisioning();
  assert.equal(await besitzerDesAuftrags(umgebung.db), KENNUNG_B);
  await b.orchestrator.reconcileOrphanedProvisioning();
  await b.orchestrator.runProvisioningDrainExclusive();
  assert.deepEqual(umgebung.bestellungen, [KENNUNG_B]);
});

test("Nummernkauf: weiss B nicht, ob A noch lebt, weil die Lebenszeichen nicht lesbar sind, bestellt B nicht", async (t) => {
  t.mock.method(console, "error", () => {});
  const umgebung = await aufbau();
  const b = await instanz(umgebung, KENNUNG_B);
  await auftragVonA(umgebung);
  const stoerung = await stoereDatenbank(t, umgebung.db.query, { tabelle: "instanz_lebenszeichen", bei: "lesen" });
  await abgleichenUndAbarbeiten(b);
  await stoerung.beheben();
  assert.deepEqual(umgebung.bestellungen, []);
  assert.equal(await besitzerDesAuftrags(umgebung.db), KENNUNG_A);
});

test("Nummernkauf: ist der Nummernkauf abgeschaltet, uebernimmt B auch den Auftrag eines ausgefallenen Besitzers nicht", async () => {
  const umgebung = await aufbau();
  const b = await instanz(umgebung, KENNUNG_B, withConfigNamespaces({ ...OHNE_EL_ZUGANG, provisioningEnabled: false, provisioningRedriveMaxAgeMs: 3_600_000 }));
  await auftragVonA(umgebung);
  await stirbt(umgebung.db, KENNUNG_A);
  await abgleichenUndAbarbeiten(b);
  assert.deepEqual(umgebung.bestellungen, []);
  assert.equal(await besitzerDesAuftrags(umgebung.db), KENNUNG_A);
});

test("Nummernkauf: der Auftrag wechselt nur aus dem erwarteten Zustand und nur einmal den Besitzer", async () => {
  const umgebung = await aufbau();
  const a = await auftragVonA(umgebung);
  const b = await instanz(umgebung, KENNUNG_B);
  const [{ id: jobId }] = (await a.store.nummernbildVon(MANDANT)).provisioningJobs;
  const uebernehmen = (eingabe) => b.store.nummernSql().auftragUebernehmen({ tenantId: MANDANT, jobId, neu: KENNUNG_B, ...eingabe });
  assert.equal(await uebernehmen({ alt: KENNUNG_C }), false);
  assert.equal(await uebernehmen({ alt: null }), false);
  assert.equal(await besitzerDesAuftrags(umgebung.db), KENNUNG_A);
  await kontext(umgebung.db);
  await umgebung.db.query("UPDATE provisioning_job SET status = 'done'");
  assert.equal(await uebernehmen({ alt: KENNUNG_A }), false);
  await umgebung.db.query("UPDATE provisioning_job SET status = 'queued'");
  assert.equal(await uebernehmen({ alt: KENNUNG_A }), true);
  assert.equal(await besitzerDesAuftrags(umgebung.db), KENNUNG_B);
  assert.equal(await uebernehmen({ alt: KENNUNG_A }), false);
});

test("Nummernkauf: der Abgleich von B laesst den Kauf der lebenden A stehen, nach As Ausfall gibt es keine zweite Bestellung", async () => {
  const umgebung = await aufbau();
  const b = await instanz(umgebung, KENNUNG_B);
  const a = await auftragVonA(umgebung);
  await lebt(umgebung.db, KENNUNG_B);
  await b.orchestrator.reconcileOrphanedProvisioning();
  await a.orchestrator.runProvisioningDrainExclusive();
  const [auftrag] = await lesen(umgebung.db, "SELECT status, instanz FROM provisioning_job");
  const [nummer] = await lesen(umgebung.db, "SELECT status, e164, provider_number_id FROM number WHERE id = $1", [NUMMER_ID]);
  assert.deepEqual({ ...auftrag }, { status: "done", instanz: KENNUNG_A });
  assert.deepEqual({ ...nummer }, { status: "active", e164: E164, provider_number_id: "pn_besitz" });
  await stirbt(umgebung.db, KENNUNG_A);
  await abgleichenUndAbarbeiten(b);
  assert.deepEqual(umgebung.bestellungen, [KENNUNG_A]);
});

test("Nummernkauf: sind die offenen Auftraege nicht lesbar, bestellt B nichts, und der naechste Takt holt den Kauf nach", async (t) => {
  t.mock.method(console, "error", () => {});
  const umgebung = await aufbau();
  const b = await instanz(umgebung, KENNUNG_B);
  await auftragVonA(umgebung);
  await lebt(umgebung.db, KENNUNG_B);
  await stirbt(umgebung.db, KENNUNG_A);
  const stoerung = await stoereDatenbank(t, umgebung.db.query, { tabelle: "provisioning_job", bei: "lesen" });
  await abgleichenUndAbarbeiten(b);
  assert.deepEqual(umgebung.bestellungen, []);
  await stoerung.beheben();
  await abgleichenUndAbarbeiten(b);
  assert.deepEqual(umgebung.bestellungen, [KENNUNG_B]);
});

test("Nummernkauf: ist beim Abgleich kein offener Auftrag abzuschliessen, schreibt der Abgleich an Auftrag und Nummer nichts", async () => {
  const umgebung = await aufbau();
  const b = await instanz(umgebung, KENNUNG_B);
  await auftragVonA(umgebung);
  await lebt(umgebung.db, KENNUNG_A);
  await lebt(umgebung.db, KENNUNG_B);
  const zeilenstand = async () => [
    await lesen(umgebung.db, "SELECT xmin::text AS geschrieben, * FROM provisioning_job"),
    await lesen(umgebung.db, "SELECT xmin::text AS geschrieben, * FROM number"),
  ];
  const vorher = await zeilenstand();
  await b.orchestrator.reconcileOrphanedProvisioning();
  await b.store.schreibvorgaengeAbwarten();
  assert.deepEqual(await zeilenstand(), vorher);
});

test("Nummernkauf: ein neuer Auftrag traegt als Anlagezeit die Uhr des Dienstes", async (t) => {
  const anlagezeit = "2026-11-24T08:15:00.000Z";
  const umgebung = await aufbau();
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(anlagezeit) });
  const a = await auftragVonA(umgebung);
  const [auftrag] = (await a.store.nummernbildVon(MANDANT)).provisioningJobs;
  assert.equal(auftrag.createdAt, anlagezeit);
});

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
const KENNUNG_A = "a-host:00000000-0000-4000-8000-0000000000a1";
const KENNUNG_B = "b-host:00000000-0000-4000-8000-0000000000b2";
const ZWEITER_AUFTRAG = "job_zweiter";
const konfig = withConfigNamespaces({
  ...OHNE_EL_ZUGANG,
  paymentEnabled: false,
  provisioningEnabled: true,
  maxNumbersPerTenant: 5,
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


async function aufbau() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = einzelverbindung(db);
  await makePgStoreMitSperre(runner).init();
  await kontext(db);
  await db.query("INSERT INTO tenant (id, status, idp_subject, country, kyc_level, stripe_customer_id, stripe_payment_method_id, stripe_payment_method_type) VALUES ($1, 'active', $1, 'US', 'card', 'cus_kauf', 'pm_kauf', 'card')", [MANDANT]);
  await db.query("INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, 'telnyx', 'provisioning', 'US')", [NUMMER_ID, MANDANT]);
  return { db, runner, bestellungen: [] };
}

async function instanz(umgebung, kennung) {
  const { db, runner, bestellungen } = umgebung;
  const store = makePgStoreMitSperre(runner, { kennung });
  await store.init();
  store.besitzLage = async () => {
    const { rows } = await db.query("SELECT kennung FROM instanz_lebenszeichen");
    return { eigene: kennung, lebende: rows.map((zeile) => zeile.kennung) };
  };
  const queue = withConfigOverrides({ queueBackend: "memory" }, () => createQueue());
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: konfig,
    queue,
    billing: fakeBilling(),
    metering: { recordNumberMonthMeter: () => {} },
    numberProvisioning: () => ({
      searchNumbers: async () => [{ e164: `+1202555020${bestellungen.length}` }],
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
  for (const eine of instanzen) await eine.orchestrator.runProvisioningDrainExclusive();
  for (const eine of instanzen) await eine.store.schreibvorgaengeAbwarten();
}


async function auftragVonA(umgebung) {
  const a = await instanz(umgebung, KENNUNG_A);
  await lebt(umgebung.db, KENNUNG_A);
  assert.equal((await a.orchestrator.queueProvisioning(NUMMER_ID, MANDANT)).ok, true);
  return a;
}


async function zweiterAuftragVonA(db) {
  await kontext(db);
  await db.query("INSERT INTO number (id, tenant_id, provider, status, country) VALUES ('num_zweiter', $1::text, 'telnyx', 'provisioning', 'US')", [MANDANT]);
  await db.query("INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, created_at, instanz) SELECT $1::text, tenant_id, 'num_zweiter', kind, status, 'schluessel_zweiter', 0, created_at, instanz FROM provisioning_job LIMIT 1", [ZWEITER_AUFTRAG]);
}

test("Nummernkauf: Scheitert die Uebernahme eines von zwei Auftraegen in der Datenbank, bestellt B den anderen einmal und den gescheiterten im naechsten Takt", async (t) => {
  const umgebung = await aufbau();
  for (const art of ["log", "warn", "error"]) t.mock.method(console, art, () => {});
  const b = await instanz(umgebung, KENNUNG_B);
  await auftragVonA(umgebung);
  await zweiterAuftragVonA(umgebung.db);
  await lebt(umgebung.db, KENNUNG_B);
  await stirbt(umgebung.db, KENNUNG_A);
  const stoerung = await stoereDatenbank(t, (text, werte) => umgebung.db.query(text, werte), { tabelle: "provisioning_job", bei: "UPDATE", wenn: `NEW.id = '${ZWEITER_AUFTRAG}'` });
  await abgleichenUndAbarbeiten(b);
  assert.deepEqual(umgebung.bestellungen, [KENNUNG_B]);
  assert.deepEqual(await lesen(umgebung.db, "SELECT id, instanz FROM provisioning_job WHERE status = 'queued'"), [{ id: ZWEITER_AUFTRAG, instanz: KENNUNG_A }]);
  await stoerung.beheben();
  await abgleichenUndAbarbeiten(b);
  assert.deepEqual(umgebung.bestellungen, [KENNUNG_B, KENNUNG_B]);
  assert.deepEqual(await lesen(umgebung.db, "SELECT status FROM provisioning_job"), [{ status: "done" }, { status: "done" }]);
});

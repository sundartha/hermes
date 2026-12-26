import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";

import { config as basisKonfiguration } from "../../src/config.ts";
import { createQueue, handleProvisionJob, makeProvisioningOrchestrator, resolveProvisionRetry, runNummerntausch } from "../../src/nummern/eingang.ts";
import { classifyQueuedProvisioningJobs } from "../../src/store.js";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { neben, nummerVorDemCommitAnhalten } from "../gemeinsam/offene-transaktion.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { fakeBilling, makeConfigOverrides } from "../helpers.js";
import { makePgStoreMitSperre } from "../pg-helpers.js";

const { withConfigOverrides } = makeConfigOverrides(basisKonfiguration);
const ZEITGRENZE_MS = 120_000;
const A = "t_ohne_warten_a";
const B = "t_ohne_warten_b";
const POOL_GROESSE = 4;
const ERSTE_FREIE_NUMMER = 12025550180;
const KUNDE_ANLEGEN = `INSERT INTO tenant (id, status, idp_subject, country, stripe_customer_id, stripe_payment_method_id, stripe_payment_method_type)
  VALUES ($1, 'active', $1, 'US', 'cus_' || $1, 'pm_' || $1, 'card')`;
const DEUTSCHE_NUMMER = `INSERT INTO number (id, tenant_id, status, e164, provider, provider_number_id, country)
  VALUES ('num_alt', $1, 'active', '+4915799990077', 'telnyx', 'pn_alt', 'DE')`;
const NUMMERN = "SELECT id FROM number WHERE tenant_id = $1 AND id <> 'num_alt'";
const STUMM = { log: () => {}, warn: () => {}, error: () => {} };

const konfiguration = withConfigNamespaces({
  ...OHNE_EL_ZUGANG,
  paymentEnabled: false,
  provisioningEnabled: true,
  maxNumbers: 50,
  maxNumbersPerTenant: 1,
  provisioningRedriveMaxAgeMs: 3_600_000,
  geoEnabled: false,
  provisioningCountry: "US",
  forceNumberCountry: "",
});

const runnerFuer = (pool) => ({
  async withClient(arbeit) {
    const client = await pool.connect();
    try {
      return await arbeit({ query: (text, werte) => client.query(text, werte), exec: (sql) => client.query(sql) });
    } finally {
      client.release();
    }
  },
});

function anbieter() {
  const bestellungen = [];
  let gesucht = 0;
  return {
    bestellungen,
    numberProvisioning: () => ({
      searchNumbers: async () => [{ e164: `+${ERSTE_FREIE_NUMMER + gesucht++}` }],
      bestellungenZurReferenz: async () => [],
      orderNumber: async ({ e164, customerReference }) => {
        bestellungen.push(customerReference);
        return { e164, providerNumberId: `pn_${customerReference}` };
      },
    }),
  };
}

async function aufbau(t) {
  for (const art of ["log", "warn", "error"]) t.mock.method(console, art, () => {});
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  const pools = [];
  t.after(() => Promise.all(pools.map((pool) => pool.end())));
  const neuerRunner = () => {
    const pool = new pg.Pool({ connectionString: db.adresse, max: POOL_GROESSE });
    pool.on("error", () => {});
    pools.push(pool);
    return runnerFuer(pool);
  };
  const runner = neuerRunner();
  await makePgStoreMitSperre(runner).init();
  const alsKunde = (kunde, sql) =>
    runner.withClient(async (client) => {
      await client.query("SELECT set_config('app.current_tenant', $1, false)", [kunde]);
      return (await client.query(sql, [kunde])).rows;
    });
  for (const kunde of [A, B]) await alsKunde(kunde, KUNDE_ANLEGEN);
  const telnyx = anbieter();

  async function server(laeufer = neuerRunner()) {
    const store = makePgStoreMitSperre(laeufer);
    await store.init();
    const orchestrator = makeProvisioningOrchestrator({
      store,
      config: konfiguration,
      queue: withConfigOverrides({ queueBackend: "memory" }, () => createQueue()),
      billing: fakeBilling(),
      metering: { recordNumberMonthMeter: () => {} },
      numberProvisioning: telnyx.numberProvisioning,
      handleProvisionJob,
      resolveProvisionRetry,
      classifyQueuedProvisioningJobs,
      audit: () => {},
    });
    return {
      kaufen: async (kunde) => {
        const ergebnis = await orchestrator.triggerTenantProvisioning(kunde);
        await orchestrator.runProvisioningDrainExclusive();
        await store.schreibvorgaengeAbwarten();
        return ergebnis;
      },
      tauschen: () =>
        runNummerntausch({
          store,
          config: konfiguration,
          numberProvisioning: telnyx.numberProvisioning,
          sipRegistrar: null,
          inboundTrunkSchreiber: null,
          logger: STUMM,
        }),
    };
  }

  const halt = nummerVorDemCommitAnhalten(neuerRunner());
  const nummerVon = async (kunde) => {
    const nummern = await alsKunde(kunde, NUMMERN);
    assert.equal(nummern.length, 1, `genau eine neue Nummer fuer ${kunde}`);
    return nummern[0].id;
  };
  return {
    kundeMitDeutscherNummer: (kunde) => alsKunde(kunde, DEUTSCHE_NUMMER),
    angehaltenerServer: () => server(halt.runner),
    server,
    neben: (laeufe) => neben(t, { adresse: db.adresse, halt, ...laeufe }),
    nummerVon,
    bestellungen: telnyx.bestellungen,
  };
}

async function jeEineBestellung(umgebung) {
  const nummern = [await umgebung.nummerVon(B), await umgebung.nummerVon(A)];
  assert.deepEqual(umgebung.bestellungen, nummern.map((id) => `hermes-${id}`), "beim Anbieter je Kunde eine Bestellung, die von B zuerst");
}

test("Bezahlt ein Kunde, waehrend der Kauf eines anderen auf einem anderen Server noch nicht gespeichert ist, wird seine Nummer bestellt, ohne auf ihn zu warten", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const a = await umgebung.angehaltenerServer();
  const b = await umgebung.server();

  const ergebnisse = await umgebung.neben({ offen: () => a.kaufen(A), daneben: () => b.kaufen(B) });

  assert.equal(ergebnisse.daneben.ok, true, JSON.stringify(ergebnisse.daneben));
  assert.equal(ergebnisse.offen.ok, true, JSON.stringify(ergebnisse.offen));
  await jeEineBestellung(umgebung);
});

test("Wird die alte Nummer eines Kunden getauscht, waehrend der Kauf eines anderen auf einem anderen Server noch nicht gespeichert ist, wird der Ersatz bestellt, ohne auf ihn zu warten", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  await umgebung.kundeMitDeutscherNummer(B);
  const a = await umgebung.angehaltenerServer();
  const b = await umgebung.server();

  await umgebung.neben({ offen: () => a.kaufen(A), daneben: () => b.tauschen() });

  await jeEineBestellung(umgebung);
});

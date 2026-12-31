import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";

import { config as basisKonfiguration } from "../../src/config.ts";
import { createQueue, makeProvisioningOrchestrator, handleProvisionJob, resolveProvisionRetry } from "../../src/nummern/eingang.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { TELNYX_KAUF_ECHT_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { fakeBilling, makeConfigOverrides, withFetch } from "../helpers.js";
import { BESTELLSTATUS, kundenreferenz, telnyxMitBestellungen } from "../helpers/telnyx-bestellungen.js";
import { numberProvisioning } from "../../src/telephony/registry.ts";
import { makePgStoreMitSperre } from "../pg-helpers.js";
import { kaufAn } from "./kauf-hilfen.js";

const { withConfig, withConfigOverrides } = makeConfigOverrides(basisKonfiguration);
const ZEITGRENZE_MS = 120_000;
const MANDANT = "t_kauf_zwei";
const E164 = "+12025550177";
const POOL_GROESSE = 4;
const KONTEXT = "SELECT set_config('app.current_tenant', $1, false)";
const ALTE_NUMMER = "INSERT INTO number (id, tenant_id, status) VALUES ($1, $2, $3)";
const SPERRE_ZEILE = "DELETE FROM tenant WHERE id = $1";
const ZAEHLEN = "SELECT (SELECT count(*)::int FROM number) AS nummern, (SELECT count(*)::int FROM provisioning_job) AS auftraege";

function runnerFuer(pool, vorQuery = () => {}) {
  return {
    async withClient(arbeit) {
      const client = await pool.connect();
      try {
        return await arbeit({
          query: async (text, werte) => {
            await vorQuery(text);
            return client.query(text, werte);
          },
          exec: (sql) => client.query(sql),
        });
      } finally {
        client.release();
      }
    },
  };
}

const findNumber = (zustand, id) => zustand.numbers.find((nummer) => nummer.id === id);
const classifyQueuedProvisioningJobs = () => ({ close: [], hold: [], redrive: [] });

function anbieter() {
  const bestellungen = [];
  return {
    bestellungen,
    numberProvisioning: () => ({
      searchNumbers: async () => [{ e164: E164 }],
      bestellungenZurReferenz: async () => [],
      orderNumber: async ({ e164 }) => {
        bestellungen.push(e164);
        return { e164, providerNumberId: `pn_${bestellungen.length}` };
      },
    }),
  };
}

const konfig = (aenderung = {}) => withConfigNamespaces({
  ...OHNE_EL_ZUGANG,
  paymentEnabled: false,
  provisioningEnabled: true,
  maxNumbersPerTenant: 1,
  provisioningRedriveMaxAgeMs: 3_600_000,
  geoEnabled: false,
  provisioningCountry: "US",
  forceNumberCountry: "",
  ...aenderung,
});
const konfiguration = konfig();

async function aufbau(t) {
  const pools = [];
  const speicher = [];
  t.after(async () => {
    await Promise.allSettled(speicher.map((store) => store.schreibvorgaengeAbwarten()));
    await Promise.all(pools.map((pool) => pool.end()));
  });
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  const neuerPool = () => {
    const pool = new pg.Pool({ connectionString: db.adresse, max: POOL_GROESSE });
    pool.on("error", () => {});
    pools.push(pool);
    return pool;
  };
  const start = neuerPool();
  await makePgStoreMitSperre(runnerFuer(start)).init();
  const client = await start.connect();
  try {
    await client.query(KONTEXT, [MANDANT]);
    await client.query("INSERT INTO tenant (id, status, idp_subject, country, stripe_customer_id, stripe_payment_method_id, stripe_payment_method_type) VALUES ($1, 'active', $1, 'US', 'cus_kauf', 'pm_kauf', 'card')", [MANDANT]);
  } finally {
    client.release();
  }
  const attrappe = anbieter();
  const instanz = async (query, konfig = konfiguration) => {
    const store = makePgStoreMitSperre(runnerFuer(neuerPool(), query));
    await store.init();
    speicher.push(store);
    const orchestrator = makeProvisioningOrchestrator({
      store,
      config: konfig,
      queue: withConfigOverrides({ queueBackend: "memory" }, () => createQueue()),
      billing: fakeBilling(),
      metering: { recordNumberMonthMeter: () => {} },
      numberProvisioning: attrappe.numberProvisioning,
      handleProvisionJob,
      resolveProvisionRetry,
      audit: () => {},
      classifyQueuedProvisioningJobs,
      findNumber,
    });
    return { store, orchestrator };
  };
  const sql = async (text, werte = []) => {
    await Promise.all(speicher.map((store) => store.schreibvorgaengeAbwarten()));
    const abfrage = await start.connect();
    try {
      await abfrage.query(KONTEXT, [MANDANT]);
      return (await abfrage.query(text, werte)).rows;
    } finally {
      abfrage.release();
    }
  };
  const zaehlen = async () => (await sql(ZAEHLEN))[0];
  return { instanz, attrappe, zaehlen, sql };
}

async function ausloesenUndAbarbeiten(instanz) {
  const ergebnis = await instanz.orchestrator.triggerTenantProvisioning(MANDANT);
  await instanz.orchestrator.runProvisioningDrainExclusive();
  return ergebnis;
}

test("Loesen zwei Instanzen gleichzeitig aus, bekommt der Kunde eine Nummer aus einem Auftrag und einer Bestellung, auch wenn ihm zwei Nummern erlaubt sind", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const zweiErlaubt = konfig({ maxNumbersPerTenant: 2 });
  const [a, b] = [await umgebung.instanz(undefined, zweiErlaubt), await umgebung.instanz(undefined, zweiErlaubt)];

  const ergebnisse = await Promise.all([ausloesenUndAbarbeiten(a), ausloesenUndAbarbeiten(b)]);

  assert.equal(ergebnisse.filter((e) => e.wert?.reason === "queued").length, 1, JSON.stringify(ergebnisse));
  assert.deepEqual(await umgebung.zaehlen(), { nummern: 1, auftraege: 1 });
  assert.deepEqual(umgebung.attrappe.bestellungen, [E164]);
});

test("Reihen zwei Instanzen den Kauf derselben Nummer ein, bekommen beide denselben Auftrag", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const numberId = await angelegteNummer(umgebung);
  const [a, b] = [await umgebung.instanz(), await umgebung.instanz()];

  const vonA = await a.orchestrator.queueProvisioning(numberId, MANDANT);
  const vonB = await b.orchestrator.queueProvisioning(numberId, MANDANT);

  assert.deepEqual(vonA, { ok: true, wert: { jobId: `job_${numberId}` } });
  assert.deepEqual(vonB, vonA);
  assert.deepEqual(await umgebung.zaehlen(), { nummern: 1, auftraege: 1 });
});

test("Freigegebene und fehlgeschlagene Nummern zaehlen nicht gegen den Kauf, auch wenn die Instanz sie nicht kennt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const a = await umgebung.instanz();
  await umgebung.sql(ALTE_NUMMER, ["num_alt_frei", MANDANT, "released"]);
  await umgebung.sql(ALTE_NUMMER, ["num_alt_fehl", MANDANT, "failed"]);
  const ergebnis = await ausloesenUndAbarbeiten(a);
  assert.equal(ergebnis.ok, true);
  assert.deepEqual(umgebung.attrappe.bestellungen, [E164]);
  await umgebung.zaehlen();
});

test("Fehlt der Mandant in der Datenbank, wird nichts gekauft", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const a = await umgebung.instanz();
  await umgebung.sql(SPERRE_ZEILE, [MANDANT]);
  assert.deepEqual(await ausloesenUndAbarbeiten(a), { ok: false, fehler: "persist_error" });
  assert.deepEqual(umgebung.attrappe.bestellungen, []);
});

const ANSPRUCH_SETZEN = "UPDATE number SET kauf_lauf = $2, kauf_anspruch_bis = now() + $3::interval WHERE id = $1";
const ZEIT_VERGEHT = "UPDATE number SET kauf_anspruch_bis = kauf_anspruch_bis - $2::interval WHERE id = $1";
const ANSPRUCH_ABGELAUFEN = "-1 minute";
const KAUF_LAEUFT = { skipped: true, status: "kauf_laeuft" };

function verzoegerteBestellung() {
  const bestellungen = [];
  const { promise: ersteBestellungErreicht, resolve: erreicht } = Promise.withResolvers();
  const { promise: ersteBestellungFrei, resolve: freigeben } = Promise.withResolvers();
  const provisioner = {
    searchNumbers: async () => [{ e164: E164 }],
    bestellungenZurReferenz: async (customerReference) =>
      bestellungen.map((e164, stelle) => ({ customerReference, status: BESTELLSTATUS.ERFOLG, e164, providerNumberId: `pn_${stelle + 1}` })),
    orderNumber: async ({ e164 }) => {
      const providerNumberId = `pn_${bestellungen.push(e164)}`;
      if (providerNumberId === "pn_1") {
        erreicht();
        await ersteBestellungFrei;
      }
      return { e164, providerNumberId };
    },
    releaseNumber: async () => {},
  };
  return { bestellungen, provisioner, ersteBestellungErreicht, freigeben };
}

async function angelegteNummer(umgebung) {
  const anleger = await umgebung.instanz(undefined, konfig({ provisioningEnabled: false }));
  const angelegt = await anleger.orchestrator.triggerTenantProvisioning(MANDANT);
  assert.equal(angelegt.wert.reason, "dry_run");
  return angelegt.wert.numberId;
}

function kaufLauf(instanz, numberId, provisioner) {
  return kaufAn(instanz.store)({ numberId, tenantId: MANDANT }, { provisioner, opts: { countryCode: "US" } }).catch((fehler) => ({ fehler: fehler.message }));
}

test("Kaufen zwei Instanzen dieselbe Nummer gleichzeitig, bestellt nur die erste, und die zweite endet ohne Fehler", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const numberId = await angelegteNummer(umgebung);
  const [a, b] = [await umgebung.instanz(), await umgebung.instanz()];
  const telnyx = verzoegerteBestellung();
  t.after(telnyx.freigeben);
  const laufA = kaufLauf(a, numberId, telnyx.provisioner);
  await telnyx.ersteBestellungErreicht;

  const ergebnisB = await kaufLauf(b, numberId, telnyx.provisioner);
  telnyx.freigeben();
  const ergebnisA = await laufA;

  assert.deepEqual(ergebnisB, KAUF_LAEUFT);
  assert.equal(ergebnisA.number?.status, "active");
  assert.deepEqual(telnyx.bestellungen, [E164]);
});

test("Haengt die Bestellung von Instanz A, wartet B nach 240 Sekunden noch und uebernimmt nach 280 Sekunden ihre Bestellung, ohne neu zu bestellen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const numberId = await angelegteNummer(umgebung);
  const [a, b] = [await umgebung.instanz(), await umgebung.instanz()];
  const telnyx = verzoegerteBestellung();
  t.after(telnyx.freigeben);
  const laufA = kaufLauf(a, numberId, telnyx.provisioner);
  await telnyx.ersteBestellungErreicht;

  await umgebung.sql(ZEIT_VERGEHT, [numberId, "240 seconds"]);
  assert.deepEqual(await kaufLauf(b, numberId, telnyx.provisioner), KAUF_LAEUFT, "nach 240 Sekunden kann A noch fertig werden");

  await umgebung.sql(ZEIT_VERGEHT, [numberId, "40 seconds"]);
  const uebernommen = await kaufLauf(b, numberId, telnyx.provisioner);
  assert.equal(uebernommen.number?.status, "active", "nach 280 Sekunden gilt A als ausgefallen");

  telnyx.freigeben();
  await laufA;
  assert.deepEqual(telnyx.bestellungen, [E164]);
  assert.deepEqual(await umgebung.sql("SELECT status, e164 FROM number WHERE id = $1", [numberId]), [{ status: "active", e164: E164 }]);
});

const STATUS_SETZEN = "UPDATE number SET status = $2 WHERE id = $1";

test("Instanz A stirbt mitten im Kauf: nach Ablauf ihres Anspruchs uebernimmt B die Bestellung von A ueber die Kundenreferenz, ohne neu zu bestellen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const numberId = await angelegteNummer(umgebung);
  await umgebung.sql(STATUS_SETZEN, [numberId, "provisioning"]);
  await umgebung.sql(ANSPRUCH_SETZEN, [numberId, "lauf_gestorbene_instanz", ANSPRUCH_ABGELAUFEN]);
  const telnyx = telnyxMitBestellungen({
    e164: E164,
    providerNumberId: "pn_von_a",
    vorhandene: [{ referenz: kundenreferenz(numberId), status: BESTELLSTATUS.ERFOLG, e164: E164 }],
  });
  const b = await umgebung.instanz();
  const ergebnisB = await withConfig("telnyxApiKey", TELNYX_KAUF_ECHT_SCHLUESSEL, () =>
    withConfig("telnyxApiBase", "https://telnyx.test", () =>
      withFetch(telnyx.fetchImpl, () => kaufLauf(b, numberId, numberProvisioning())),
    ),
  );
  assert.equal(ergebnisB.number?.status, "active", JSON.stringify(ergebnisB));
  assert.equal(telnyx.bestellungen.length, 0, "die Bestellung der gestorbenen Instanz wird uebernommen, nicht wiederholt");
  assert.ok(telnyx.nachfragen.includes(kundenreferenz(numberId)), "B fragt Telnyx ueber die Kundenreferenz der Nummer");
  assert.deepEqual(await umgebung.sql("SELECT status, e164, provider_number_id FROM number WHERE id = $1", [numberId]), [
    { status: "active", e164: E164, provider_number_id: "pn_von_a" },
  ]);
});

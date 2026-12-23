import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";

import { randomUUID } from "node:crypto";

import { config as basisKonfiguration } from "../../src/config.ts";
import { GLOBAL_CAP_REASON } from "../../src/begriffe/nummern-vergabe.ts";
import { createQueue, makeProvisioningOrchestrator, handleProvisionJob } from "../../src/nummern/eingang.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { TELNYX_KAUF_ECHT_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { fakeBilling, makeConfigOverrides, withFetch } from "../helpers.js";
import { BESTELLSTATUS, kundenreferenz, telnyxMitBestellungen } from "../helpers/telnyx-bestellungen.js";
import { numberProvisioning } from "../../src/telephony/registry.ts";
import { makePgStoreMitSperre } from "../pg-helpers.js";

const { withConfig, withConfigOverrides } = makeConfigOverrides(basisKonfiguration);
const ANLEGEZEIT = "2026-11-21T10:00:00.000Z";
const ZEITGRENZE_MS = 120_000;
const MANDANT = "t_kauf_zwei";
const E164 = "+12025550177";
const POOL_GROESSE = 4;
const DREI = 3;
const KONTEXT = "SELECT set_config('app.current_tenant', $1, false)";
const ALTE_NUMMER = "INSERT INTO number (id, tenant_id, status) VALUES ($1, $2, $3)";
const NUMMERN_ZEILEN = "SELECT provider, status, country FROM number WHERE tenant_id = $1";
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

const lebend = (nummer) => nummer.status !== "released" && nummer.status !== "failed";
const findNumber = (zustand, id) => zustand.numbers.find((nummer) => nummer.id === id);
const classifyQueuedProvisioningJobs = () => ({ close: [], hold: [], redrive: [] });

function recordProvisioningJob(zustand, { numberId, tenantId, idempotencyKey }) {
  const vorhanden = zustand.provisioningJobs.find((job) => job.idempotencyKey === idempotencyKey);
  if (vorhanden) return vorhanden;
  const job = {
    id: `job_${randomUUID()}`,
    numberId,
    tenantId,
    kind: "provision_number",
    status: "queued",
    idempotencyKey,
    attempts: 0,
    lastError: null,
    createdAt: ANLEGEZEIT,
  };
  zustand.provisioningJobs.push(job);
  return job;
}

function markProvisioningJob(zustand, id, status) {
  Object.assign(zustand.provisioningJobs.find((job) => job.id === id), { status });
}

function resolveProvisionRetry(zustand, { tenantId }) {
  const mandant = zustand.tenants.find((eintrag) => eintrag.id === tenantId);
  if (mandant?.status !== "active") return { ok: false, fehler: "tenant_inactive" };
  const eigene = zustand.numbers.filter((nummer) => nummer.tenantId === tenantId && lebend(nummer));
  const haengend = eigene.find((nummer) => nummer.status === "provisioning");
  const job = zustand.provisioningJobs.find((eintrag) => eintrag.numberId === haengend?.id && eintrag.status === "queued");
  if (job) return { ok: true, wert: { reason: "redrive", numberId: haengend.id, jobId: job.id, job } };
  if (eigene.length > 0) return { ok: false, fehler: "already_provisioned" };
  const number = {
    id: `num_${randomUUID()}`,
    e164: null,
    tenantId,
    provider: "telnyx",
    country: "US",
    status: "provisioning",
    providerNumberId: null,
    paymentIntentId: null,
  };
  zustand.numbers.push(number);
  return { ok: true, wert: { number } };
}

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
  maxNumbers: 50,
  maxNumbersPerTenant: 1,
  provisioningRedriveMaxAgeMs: 3_600_000,
  geoEnabled: false,
  provisioningCountry: "US",
  forceNumberCountry: "",
  ...aenderung,
});
const konfiguration = konfig();

async function aufbau(t, { status = "active" } = {}) {
  const pools = [];
  const speicher = [];
  t.after(async () => {
    await Promise.allSettled(speicher.map((store) => store.drainFlushes()));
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
    await client.query("INSERT INTO tenant (id, status, idp_subject, country, stripe_customer_id, stripe_payment_method_id, stripe_payment_method_type) VALUES ($1, $2, $1, 'US', 'cus_kauf', 'pm_kauf', 'card')", [MANDANT, status]);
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
      recordProvisioningJob,
      markProvisioningJob,
      classifyQueuedProvisioningJobs,
      findNumber,
    });
    return { store, orchestrator };
  };
  const sqlAls = async (mandant, text, werte = []) => {
    await Promise.all(speicher.map((store) => store.drainFlushes()));
    const abfrage = await start.connect();
    try {
      await abfrage.query(KONTEXT, [mandant]);
      return (await abfrage.query(text, werte)).rows;
    } finally {
      abfrage.release();
    }
  };
  const sql = (text, werte = []) => sqlAls(MANDANT, text, werte);
  const zaehlen = async () => (await sql(ZAEHLEN))[0];
  return { instanz, attrappe, zaehlen, sql, sqlAls };
}

async function ausloesenUndAbarbeiten(instanz) {
  const ergebnis = await instanz.orchestrator.triggerTenantProvisioning(MANDANT);
  await instanz.orchestrator.runProvisioningDrainExclusive();
  return ergebnis;
}

function assertUebrigeHaltenSichZurueck(ergebnisse, gekauft) {
  for (const { ok, fehler, wert } of ergebnisse.filter((e) => e !== gekauft)) {
    if (ok) assert.deepEqual([wert.reason, wert.numberId], ["redrive", gekauft.wert.numberId], "wer die Nummer schon sieht, setzt genau sie fort");
    else assert.equal(fehler, "already_provisioned");
  }
}

test("Gleichzeitiges Ausloesen auf zwei Instanzen ergibt eine Nummer, einen Auftrag und eine Bestellung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const [a, b] = [await umgebung.instanz(), await umgebung.instanz()];
  const ergebnisse = await Promise.all([ausloesenUndAbarbeiten(a), ausloesenUndAbarbeiten(b)]);
  const [gekauft, ...weitere] = ergebnisse.filter((e) => e.wert?.reason === "queued");
  assert.deepEqual(weitere, [], JSON.stringify(ergebnisse));
  assertUebrigeHaltenSichZurueck(ergebnisse, gekauft);
  assert.deepEqual(await umgebung.zaehlen(), { nummern: 1, auftraege: 1 });
  assert.deepEqual(umgebung.attrappe.bestellungen, [E164]);
});

test("Gleichzeitiges Ausloesen auf drei Instanzen haelt die Nummerngrenze je Mandant", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const instanzen = [await umgebung.instanz(), await umgebung.instanz(), await umgebung.instanz()];
  assert.equal(instanzen.length, DREI);
  const ergebnisse = await Promise.all(instanzen.map(ausloesenUndAbarbeiten));
  const [gekauft, ...weitere] = ergebnisse.filter((e) => e.wert?.reason === "queued");
  assert.deepEqual(weitere, [], JSON.stringify(ergebnisse));
  assertUebrigeHaltenSichZurueck(ergebnisse, gekauft);
  assert.deepEqual(await umgebung.zaehlen(), { nummern: 1, auftraege: 1 });
  assert.equal(umgebung.attrappe.bestellungen.length, 1);
});

test("Zweites Anlegen mit demselben Schluessel auf einer anderen Instanz liefert den bestehenden Auftrag", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const a = await umgebung.instanz(undefined, konfig({ provisioningEnabled: false }));
  const angelegt = await a.orchestrator.triggerTenantProvisioning(MANDANT);
  assert.deepEqual(angelegt, { ok: true, wert: { reason: "dry_run", numberId: angelegt.wert.numberId } });
  const b = await umgebung.instanz();
  const erster = await a.orchestrator.queueProvisioning(angelegt.wert.numberId, MANDANT);
  const zweiter = await b.orchestrator.queueProvisioning(angelegt.wert.numberId, MANDANT);
  assert.equal(erster.ok, true);
  assert.equal(erster.wert.jobId, `job_${angelegt.wert.numberId}`);
  assert.deepEqual(zweiter, { ok: true, wert: { jobId: erster.wert.jobId } });
  assert.deepEqual(await umgebung.zaehlen(), { nummern: 1, auftraege: 1 });
  assert.deepEqual(await umgebung.sql(NUMMERN_ZEILEN, [MANDANT]), [
    { provider: "telnyx", status: "provisioning", country: "US" },
  ]);
  const erneut = await a.orchestrator.queueProvisioning(angelegt.wert.numberId, MANDANT);
  assert.deepEqual(erneut, { ok: true, wert: { jobId: erster.wert.jobId } });
  const { provisioningJobs } = a.store.load();
  assert.deepEqual(provisioningJobs.map((job) => job.id), [erster.wert.jobId]);
  const [uebernommen] = b.store.load().provisioningJobs;
  assert.deepEqual({ ...uebernommen, createdAt: typeof uebernommen.createdAt }, {
    id: erster.wert.jobId,
    tenantId: MANDANT,
    numberId: angelegt.wert.numberId,
    kind: "provision_number",
    status: "queued",
    idempotencyKey: `provision_${angelegt.wert.numberId}`,
    attempts: 0,
    lastError: null,
    createdAt: "string",
  });
  assert.equal(new Date(uebernommen.createdAt).toISOString(), uebernommen.createdAt);
  await umgebung.zaehlen();
});

test("Lesefehler beim Pruefen der Nummern: kein Kauf, keine Nummer, keine Bestellung", { timeout: ZEITGRENZE_MS }, async (t) => {
  let ausfall = false;
  const fehlerzeilen = [];
  t.mock.method(console, "error", (...zeile) => fehlerzeilen.push(zeile.join(" ")));
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const a = await umgebung.instanz((text) => {
    if (ausfall && /FROM number/.test(text)) throw new Error("Leseausfall");
  });
  ausfall = true;
  const ergebnis = await ausloesenUndAbarbeiten(a);
  assert.deepEqual(ergebnis, { ok: false, fehler: "persist_error" });
  assert.deepEqual(await umgebung.zaehlen(), { nummern: 0, auftraege: 0 });
  assert.deepEqual(umgebung.attrappe.bestellungen, []);
  const { numbers } = a.store.load();
  assert.deepEqual(numbers, []);
  assert.ok(
    fehlerzeilen.some((zeile) => zeile.includes("Leseausfall")),
    `das Log nennt die Ursache: ${fehlerzeilen.join("|")}`,
  );
  ausfall = false;
  const danach = await a.orchestrator.triggerTenantProvisioning(MANDANT);
  assert.equal(danach.ok, true);
  await a.orchestrator.runProvisioningDrainExclusive();
  assert.deepEqual(await umgebung.zaehlen(), { nummern: 1, auftraege: 1 });
});

test("Ein haengender Auftrag desselben Mandanten wird neu eingereiht statt eine zweite Nummer anzulegen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const erste = await umgebung.instanz(undefined, konfig({ provisioningEnabled: false }));
  const angelegt = await erste.orchestrator.triggerTenantProvisioning(MANDANT);
  await erste.orchestrator.queueProvisioning(angelegt.wert.numberId, MANDANT);
  const zweite = await umgebung.instanz();
  const ergebnis = await zweite.orchestrator.triggerTenantProvisioning(MANDANT);
  assert.equal(ergebnis.wert.reason, "redrive");
  assert.equal(ergebnis.wert.numberId, angelegt.wert.numberId);
  await zweite.orchestrator.runProvisioningDrainExclusive();
  assert.deepEqual(await umgebung.zaehlen(), { nummern: 1, auftraege: 1 });
});

test("Ein gesperrter Mandant bekommt keine Nummer", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t, { status: "closed" });
  if (!umgebung) return;
  const a = await umgebung.instanz();
  assert.deepEqual(await a.orchestrator.triggerTenantProvisioning(MANDANT), { ok: false, fehler: "tenant_inactive" });
  assert.deepEqual(await umgebung.zaehlen(), { nummern: 0, auftraege: 0 });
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

test("Eine bestehende Nummer einer anderen Instanz sperrt den Kauf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const a = await umgebung.instanz();
  await umgebung.sql(ALTE_NUMMER, ["num_alt_aktiv", MANDANT, "active"]);
  assert.deepEqual(await ausloesenUndAbarbeiten(a), { ok: false, fehler: "already_provisioned" });
  assert.deepEqual(umgebung.attrappe.bestellungen, []);
  assert.equal((await umgebung.zaehlen()).nummern, 1);
});

const FREMDER_MANDANT = "t_kauf_fremd";
const FREMDER_MANDANT_ANLEGEN = "INSERT INTO tenant (id, status, idp_subject, country) VALUES ($1, 'active', $1, 'US')";
const HAENGENDE_TRANSAKTIONEN = "SELECT count(*)::int AS anzahl FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction'";
const EIGENE_ZAEHLEN = "SELECT (SELECT count(*)::int FROM number WHERE tenant_id = $1) AS nummern, (SELECT count(*)::int FROM provisioning_job WHERE tenant_id = $1) AS auftraege";

test("Lehnt die Datenbank einen Kauf an der Plattformgrenze ab, bleibt keine Sperre haengen und eine andere Instanz kauft sofort", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  await umgebung.sqlAls(FREMDER_MANDANT, FREMDER_MANDANT_ANLEGEN, [FREMDER_MANDANT]);
  await umgebung.sqlAls(FREMDER_MANDANT, ALTE_NUMMER, ["num_fremd_aktiv", FREMDER_MANDANT, "active"]);
  const a = await umgebung.instanz(undefined, konfig({ maxNumbers: 1 }));
  assert.deepEqual(await ausloesenUndAbarbeiten(a), { ok: false, fehler: GLOBAL_CAP_REASON });
  assert.deepEqual(umgebung.attrappe.bestellungen, []);
  assert.deepEqual(
    await umgebung.sql(HAENGENDE_TRANSAKTIONEN),
    [{ anzahl: 0 }],
    "nach der Ablehnung haelt keine Verbindung eine offene Transaktion mit Mandanten- und Plattformsperre",
  );
  const b = await umgebung.instanz();
  const gekauft = await ausloesenUndAbarbeiten(b);
  assert.equal(gekauft.ok, true, JSON.stringify(gekauft));
  assert.deepEqual(umgebung.attrappe.bestellungen, [E164]);
  assert.deepEqual(
    await umgebung.sql(EIGENE_ZAEHLEN, [MANDANT]),
    [{ nummern: 1, auftraege: 1 }],
    "der Kauf auf B ist fest gespeichert und fuer andere Verbindungen sichtbar",
  );
});

test("Fehlt der Mandant in der Datenbank, wird nichts gekauft", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const a = await umgebung.instanz();
  await umgebung.sql(SPERRE_ZEILE, [MANDANT]);
  assert.deepEqual(await ausloesenUndAbarbeiten(a), { ok: false, fehler: "persist_error" });
  assert.deepEqual(umgebung.attrappe.bestellungen, []);
});

test("Die Grenze je Mandant gilt genau: eine lebende Nummer bei Grenze 2 sperrt den Kauf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const a = await umgebung.instanz(undefined, konfig({ maxNumbersPerTenant: 2 }));
  await umgebung.sql(ALTE_NUMMER, ["num_alt_eins", MANDANT, "active"]);
  assert.deepEqual(await ausloesenUndAbarbeiten(a), { ok: false, fehler: "already_provisioned" });
  assert.deepEqual(umgebung.attrappe.bestellungen, []);
});

test("Die Grenze je Mandant gilt genau: zwei lebende Nummern bei Grenze 2 sperren den Kauf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const a = await umgebung.instanz(undefined, konfig({ maxNumbersPerTenant: 2 }));
  await umgebung.sql(ALTE_NUMMER, ["num_alt_eins", MANDANT, "active"]);
  await umgebung.sql(ALTE_NUMMER, ["num_alt_zwei", MANDANT, "provisioning"]);
  assert.deepEqual(await ausloesenUndAbarbeiten(a), { ok: false, fehler: "already_provisioned" });
  assert.deepEqual(umgebung.attrappe.bestellungen, []);
});

const SPALTEN_DER_NUMMER = "SELECT column_name FROM information_schema.columns WHERE table_name = 'number'";
const ANSPRUCH_SETZEN = "UPDATE number SET kauf_lauf = $2, kauf_anspruch_bis = now() + $3::interval WHERE id = $1";
const ANSPRUCH_LESEN = "SELECT status, kauf_lauf, kauf_anspruch_bis FROM number WHERE id = $1";
const ANSPRUCH_LAEUFT_NOCH = "1 hour";
const ANSPRUCH_ABGELAUFEN = "-1 minute";
const KAUF_LAEUFT = { skipped: true, status: "kauf_laeuft" };

function verzoegerteBestellung() {
  const bestellungen = [];
  let erreicht;
  let freigeben;
  const ersteBestellungErreicht = new Promise((aufloesen) => {
    erreicht = aufloesen;
  });
  const ersteBestellungFrei = new Promise((aufloesen) => {
    freigeben = aufloesen;
  });
  const provisioner = {
    searchNumbers: async () => [{ e164: E164 }],
    bestellungenZurReferenz: async () => [],
    orderNumber: async ({ e164 }) => {
      bestellungen.push(e164);
      if (bestellungen.length === 1) {
        erreicht();
        await ersteBestellungFrei;
      }
      return { e164, providerNumberId: `pn_${bestellungen.length}` };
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
  return handleProvisionJob(instanz.store.load(), { payload: { numberId } }, {
    provisioner,
    sichern: (tenantId) => instanz.store.nummernSichern(tenantId),
    opts: { countryCode: "US" },
  }).catch((fehler) => ({ fehler: fehler.message }));
}

test("Zwei Instanzen kaufen dieselbe Nummer gleichzeitig: nur der Lauf mit dem Anspruch bestellt, der andere tut nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const numberId = await angelegteNummer(umgebung);
  const [a, b] = [await umgebung.instanz(), await umgebung.instanz()];
  const telnyx = verzoegerteBestellung();
  const laufA = kaufLauf(a, numberId, telnyx.provisioner);
  await telnyx.ersteBestellungErreicht;
  const ergebnisB = await kaufLauf(b, numberId, telnyx.provisioner);
  telnyx.freigeben();
  const ergebnisA = await laufA;
  assert.equal(telnyx.bestellungen.length, 1, "waehrend Instanz A kauft, bestellt Instanz B dieselbe Nummer nicht ein zweites Mal");
  assert.deepEqual(ergebnisB, KAUF_LAEUFT, "der Lauf ohne Anspruch endet ohne Fehler mit kauf_laeuft");
  assert.equal(ergebnisA.number?.status, "active");
  assert.deepEqual(await umgebung.sql(ANSPRUCH_LESEN, [numberId]), [
    { status: "active", kauf_lauf: null, kauf_anspruch_bis: null },
  ]);
});

test("Ein noch gueltiger Anspruch eines anderen Laufs sperrt den Kauf, ein abgelaufener wird uebernommen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const spalten = (await umgebung.sql(SPALTEN_DER_NUMMER)).map((zeile) => zeile.column_name);
  assert.ok(
    spalten.includes("kauf_lauf") && spalten.includes("kauf_anspruch_bis"),
    "die Nummer traegt in der Datenbank den Anspruch auf den Kauf mit Ablaufzeit",
  );
  const numberId = await angelegteNummer(umgebung);
  await umgebung.sql(ANSPRUCH_SETZEN, [numberId, "lauf_gestorbene_instanz", ANSPRUCH_LAEUFT_NOCH]);
  const telnyx = verzoegerteBestellung();
  telnyx.freigeben();
  const gesperrt = await kaufLauf(await umgebung.instanz(), numberId, telnyx.provisioner);
  assert.deepEqual(gesperrt, KAUF_LAEUFT);
  assert.deepEqual(telnyx.bestellungen, []);
  await umgebung.sql(ANSPRUCH_SETZEN, [numberId, "lauf_gestorbene_instanz", ANSPRUCH_ABGELAUFEN]);
  const uebernommen = await kaufLauf(await umgebung.instanz(), numberId, telnyx.provisioner);
  assert.equal(uebernommen.number?.status, "active");
  assert.deepEqual(telnyx.bestellungen, [E164]);
  assert.deepEqual(await umgebung.sql(ANSPRUCH_LESEN, [numberId]), [
    { status: "active", kauf_lauf: null, kauf_anspruch_bis: null },
  ]);
});

const ANSPRUCH_DAUER_S = 276;
const UHR_DER_DATENBANK = "SELECT now()::text AS jetzt";
const ANSPRUCH_DAUER_LESEN = `
  SELECT extract(epoch FROM kauf_anspruch_bis - $2::timestamptz)::float8 AS ab_start,
    extract(epoch FROM kauf_anspruch_bis - now())::float8 AS ab_jetzt
  FROM number WHERE id = $1`;

test("Der Anspruch auf den Kauf laeuft 276 Sekunden nach dem Beanspruchen ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const numberId = await angelegteNummer(umgebung);
  const instanz = await umgebung.instanz();
  const telnyx = verzoegerteBestellung();
  const [{ jetzt: vorDemLauf }] = await umgebung.sql(UHR_DER_DATENBANK);
  const lauf = kaufLauf(instanz, numberId, telnyx.provisioner);
  let dauer;
  try {
    await Promise.race([telnyx.ersteBestellungErreicht, lauf]);
    [dauer] = await umgebung.sql(ANSPRUCH_DAUER_LESEN, [numberId, vorDemLauf]);
  } finally {
    telnyx.freigeben();
    await lauf;
  }
  assert.deepEqual(telnyx.bestellungen, [E164]);
  assert.notEqual(dauer.ab_start, null, "waehrend der Bestellung steht der Anspruch in der Datenbank");
  assert.ok(dauer.ab_start >= ANSPRUCH_DAUER_S, `der Anspruch endet zu frueh: ${dauer.ab_start} s nach dem Start`);
  assert.ok(dauer.ab_jetzt <= ANSPRUCH_DAUER_S, `der Anspruch endet zu spaet: noch ${dauer.ab_jetzt} s`);
});

test("Eine Nummer, deren Zeile noch nicht in der Datenbank steht, wird trotzdem gekauft", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const instanz = await umgebung.instanz();
  const numberId = "num_noch_nicht_gespeichert";
  const { numbers } = instanz.store.load();
  numbers.push({
    id: numberId,
    e164: null,
    tenantId: MANDANT,
    provider: "telnyx",
    country: "US",
    status: "provisioning",
    providerNumberId: null,
    paymentIntentId: null,
  });
  assert.deepEqual(await umgebung.sql(ANSPRUCH_LESEN, [numberId]), []);
  const telnyx = verzoegerteBestellung();
  telnyx.freigeben();
  const ergebnis = await kaufLauf(instanz, numberId, telnyx.provisioner);
  assert.equal(ergebnis.number?.status, "active", "die noch nicht gespeicherte Nummer wird gekauft");
  assert.deepEqual(telnyx.bestellungen, [E164]);
  const [gespeichert] = await umgebung.sql(ANSPRUCH_LESEN, [numberId]);
  assert.equal(gespeichert?.status, "active");
});

test("Scheitern Beanspruchen und Zurueckrollen, meldet der Lauf den ersten Fehler, kauft nichts und protokolliert den zweiten", { timeout: ZEITGRENZE_MS }, async (t) => {
  const fehlerzeilen = [];
  t.mock.method(console, "error", (...zeile) => fehlerzeilen.push(zeile.join(" ")));
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const numberId = await angelegteNummer(umgebung);
  let ausfall = false;
  let beanspruchenGescheitert = false;
  const instanz = await umgebung.instanz((text) => {
    if (!ausfall) return;
    if (/UPDATE number SET kauf_lauf/.test(text)) {
      beanspruchenGescheitert = true;
      throw new Error("Anspruchsausfall");
    }
    if (beanspruchenGescheitert && text === "ROLLBACK") throw new Error("Verbindung weg");
  });
  const telnyx = verzoegerteBestellung();
  telnyx.freigeben();
  ausfall = true;
  const ergebnis = await kaufLauf(instanz, numberId, telnyx.provisioner);
  ausfall = false;
  assert.deepEqual(ergebnis, { fehler: "Anspruchsausfall" });
  assert.deepEqual(telnyx.bestellungen, []);
  assert.ok(
    fehlerzeilen.some((zeile) => zeile.includes("nummernkauf-anspruch") && zeile.includes("Verbindung weg")),
    "das Protokoll nennt den Fehler des Zurueckrollens beim Nummernkauf-Anspruch",
  );
});

const STATUS_SETZEN = "UPDATE number SET status = $2 WHERE id = $1";

test("Wiederaufnahme einer Nummer provisioning auf B, waehrend A noch kauft: B tut nichts, genau eine Bestellung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const numberId = await angelegteNummer(umgebung);
  const a = await umgebung.instanz();
  const telnyx = verzoegerteBestellung();
  const laufA = kaufLauf(a, numberId, telnyx.provisioner);
  await telnyx.ersteBestellungErreicht;
  const b = await umgebung.instanz();
  const zustandB = b.store.load();
  assert.equal(findNumber(zustandB, numberId)?.status, "provisioning");
  const ergebnisB = await kaufLauf(b, numberId, telnyx.provisioner);
  telnyx.freigeben();
  const ergebnisA = await laufA;
  assert.deepEqual(ergebnisB, KAUF_LAEUFT, "die Wiederaufnahme einer Nummer provisioning endet ohne Anspruch mit kauf_laeuft");
  assert.equal(telnyx.bestellungen.length, 1, "waehrend Instanz A kauft, bestellt Instanz B dieselbe Nummer nicht");
  assert.equal(ergebnisA.number?.status, "active");
  assert.deepEqual(await umgebung.sql(ANSPRUCH_LESEN, [numberId]), [
    { status: "active", kauf_lauf: null, kauf_anspruch_bis: null },
  ]);
});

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

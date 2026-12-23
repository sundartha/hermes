import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { test } from "node:test";

import { NUMBER_SWAP_JOB, PROVISION_NUMBER_JOB } from "../../src/begriffe/nummern-vergabe.ts";
import { config as basisKonfiguration } from "../../src/config.ts";
import { createQueue, makeProvisioningOrchestrator } from "../../src/nummern/eingang.ts";
import { markProvisioningJob } from "../../src/store/state-ops.js";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { STDIN_FUER_ELTERNWAECHTER } from "../gemeinsam/elternwaechter.mjs";
import { TELNYX_KAUF_ECHT_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { BASE_ENV, ROOT, elFakeFuerStart, makeConfigOverrides } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, auftraegeIn, makePgTestStore } from "../pg-helpers.js";
import { EREIGNIS_HEILUNG, JETZT, MANDANT_A, MS_JE_MINUTE, abzugMit, ereignisStoerung, kindAnbinden, zahlungsUmgebung } from "./nachbuchlauf-hilfen.js";

const { withConfigOverrides } = makeConfigOverrides(basisKonfiguration);

const MONAT = "2027-03";
const EIN_TAKT_SPAETER = new Date(Date.parse(JETZT) + MS_JE_MINUTE).toISOString();
const MIETE_CENT = 92;
const NEUE_E164 = "+14155550123";
const ZEITGRENZE_MS = 120_000;
const NICHT_GESPEICHERT = "Nutzungsereignis nicht gespeichert";
const TAKT_ABGELEHNT = `[number-month] ${NICHT_GESPEICHERT}`;
const LAUF_ABGELEHNT = `[provision-worker] Monatsbeleg fehlgeschlagen: ${NICHT_GESPEICHERT}`;
const MIETEN_SQL = `SELECT id, number_id, quantity::int AS quantity, cost_cents::int AS cost_cents, occurred_at
  FROM usage_event WHERE tenant_id = $1 AND kind = 'number_month' ORDER BY id`;
const NUMMER_SQL = "SELECT status FROM number WHERE tenant_id = $1 AND id = $2";

const bilanz = (faellig, gebucht, fehler) => `[number-month] faellig=${faellig} gebucht=${gebucht} ohne_preis=1 fehler=${fehler}`;
const NUR_OHNE_PREIS = bilanz(1, 0, 0);

const miete = (numberId, gebuchtAm = JETZT) => ({
  id: `ue_numbermonth_${numberId}_${MONAT}`,
  number_id: numberId,
  quantity: 1,
  cost_cents: MIETE_CENT,
  occurred_at: gebuchtAm,
});

const aktiveNummer = (id, e164, zusatz = {}) => ({
  id,
  e164,
  provider: "telnyx",
  tenantId: MANDANT_A,
  status: "active",
  country: "US",
  providerNumberId: `pn_${id}`,
  monthlyCostCents: MIETE_CENT,
  ...zusatz,
});

const auftrag = (id, numberId, { kind, idempotencyKey, status }) => ({
  id,
  numberId,
  tenantId: MANDANT_A,
  kind,
  idempotencyKey,
  status,
  attempts: 0,
  lastError: null,
  createdAt: JETZT,
});

function mitMietnummer({ speicher }) {
  speicher.load().numbers.push(aktiveNummer("num_miete", "+14155550100"));
  speicher.save();
}

const MIETE_ANLEGEN_SQL = `INSERT INTO usage_event (id, tenant_id, call_id, number_id, kind, quantity, cost_cents, occurred_at)
  VALUES ($1, $2, NULL, $3, 'number_month', 1, $4, $5)`;

async function mitErsatznummer({ speicher, db }) {
  const zustand = speicher.load();
  zustand.numbers.push(aktiveNummer("num_alt", "+14155550101"));
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT_A]);
  await db.query(MIETE_ANLEGEN_SQL, [miete("num_alt").id, MANDANT_A, "num_alt", MIETE_CENT, JETZT]);
  zustand.numbers.push(aktiveNummer("num_ersatz", "+14155550102"));
  zustand.provisioningJobs.push(auftrag("job_tausch", "num_ersatz", { kind: NUMBER_SWAP_JOB, idempotencyKey: "tausch_num_alt", status: "done" }));
  speicher.save();
}

async function mitBestellterNummer({ speicher }) {
  await speicher.setTenantStripe(MANDANT_A, { customerId: "cus_miete", paymentMethodId: "pm_miete", paymentMethodType: "card" });
  const zustand = speicher.load();
  zustand.numbers.push(aktiveNummer("num_neu", null, { status: "provisioning", providerNumberId: null, monthlyCostCents: undefined }));
  zustand.provisioningJobs.push(auftrag("job_neu", "num_neu", { kind: PROVISION_NUMBER_JOB, idempotencyKey: "provision_num_neu", status: "queued" }));
  speicher.save();
}

const HALT_WEGEN_ZUSTAND = /\[provision-reconcile\] hold .*grund=mid_flight/;
const ANBIETER_ANTWORTEN = Object.freeze([
  ["GET /v2/available_phone_numbers", { data: [{ phone_number: NEUE_E164, cost_information: { currency: "USD", upfront_cost: "1.00", monthly_cost: "1.00" } }] }],
  ["POST /v2/number_orders", { data: { phone_numbers: [{ phone_number: NEUE_E164 }] } }],
  ["GET /v2/number_orders", { data: [] }],
  ["GET /v2/phone_numbers", { data: [{ id: "pn_neu", phone_number: NEUE_E164 }] }],
  ["POST /v1/payment_intents", { id: "pi_miete" }],
]);

async function anbieter(t) {
  const server = http.createServer((anfrage, antwort) => {
    const ziel = `${anfrage.method} ${anfrage.url}`;
    const treffer = ANBIETER_ANTWORTEN.find(([anfang]) => ziel.startsWith(anfang));
    anfrage.resume();
    antwort.writeHead(treffer ? 200 : 404, { "content-type": "application/json" });
    antwort.end(JSON.stringify(treffer ? treffer[1] : {}));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const adresse = `http://127.0.0.1:${server.address().port}`;
  return {
    PROVISIONING_ENABLED: "true",
    PROVISIONING_REDRIVE_MAX_AGE_MS: "86400000",
    TELNYX_API_KEY: TELNYX_KAUF_ECHT_SCHLUESSEL,
    TELNYX_API_BASE: adresse,
    TELNYX_CONNECTION_ID: "verbindung_miete",
    STRIPE_API_BASE: adresse,
  };
}

async function beende(kind, signal) {
  if (kind.exitCode !== null || kind.signalCode !== null) return;
  const beendet = once(kind, "exit");
  kind.kill(signal);
  await beendet;
}

async function hermes(t, { ordner, abzug }, zusatz = {}) {
  const umgebung = zahlungsUmgebung({ DATA_DIR: ordner, COST_TRUING_SWEEP_INTERVAL_MS: String(MS_JE_MINUTE), NACHBUCHLAUF_JETZT: JETZT, ...zusatz });
  const kind = spawn(process.execPath, ["test/abrechnung/nachbuchlauf-kind.js", abzug], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...elFakeFuerStart(pgStartUmgebung("postgres://nummernmonat.invalid/hermes", umgebung)) }),
    stdio: [STDIN_FUER_ELTERNWAECHTER, "pipe", "pipe", "ipc"],
  });
  t.after(() => beende(kind, "SIGTERM"));
  const anbindung = kindAnbinden(kind, { auftragFristMs: MS_JE_MINUTE });
  await anbindung.port(t);
  const anzahl = (zeile) => {
    const zeilen = anbindung.ausgabe().split("\n");
    return zeilen.filter((eine) => eine === zeile).length;
  };
  const ohneHalt = (bedingung) => () => {
    assert.doesNotMatch(anbindung.ausgabe(), HALT_WEGEN_ZUSTAND, "der Auftrag einer Nummer im Zustand provisioning wird ausgefuehrt, nicht gehalten");
    return bedingung();
  };
  const warteAuf = (zeile, mindestens = 1) => anbindung.warteBis(t, ohneHalt(() => anzahl(zeile) >= mindestens));
  const bestelle = (nachricht) => anbindung.auftrag(nachricht);
  const lies = (sql, werte) => bestelle({ art: "lies", mandant: MANDANT_A, text: sql, werte });
  return {
    warteBis: (kontext, bedingung) => anbindung.warteBis(kontext, ohneHalt(bedingung)),
    warteAuf,
    mieten: () => lies(MIETEN_SQL, [MANDANT_A]),
    nummer: async (id) => (await lies(NUMMER_SQL, [MANDANT_A, id]))[0],
    fuehreAus: (sql) => bestelle({ art: "fuehreAus", text: sql }),
    async takt(erwartet) {
      const vorher = anzahl(erwartet);
      kind.kill("SIGUSR2");
      await warteAuf(erwartet, vorher + 1);
    },
    async neustart(naechsterZusatz) {
      await bestelle({ art: "zieheAb", ziel: abzug });
      await beende(kind, "SIGKILL");
      return hermes(t, { ordner, abzug }, naechsterZusatz);
    },
  };
}

test("Scheitert der Monatsbeleg im Takt, bekommt der Aufrufer den Fehler und derselbe Takt danach schreibt genau einen Beleg", { timeout: ZEITGRENZE_MS }, async (t) => {
  const dienst = await hermes(t, await abzugMit(mitMietnummer, { stoerung: ereignisStoerung(MANDANT_A) }));

  await dienst.takt(TAKT_ABGELEHNT);
  await dienst.warteAuf(bilanz(2, 0, 1));
  assert.deepEqual(await dienst.mieten(), []);
  await dienst.takt(TAKT_ABGELEHNT);
  await dienst.fuehreAus(EREIGNIS_HEILUNG);
  await dienst.takt(bilanz(2, 1, 0));

  assert.deepEqual(await dienst.mieten(), [miete("num_miete", EIN_TAKT_SPAETER)]);
  await dienst.takt(NUR_OHNE_PREIS);
  assert.deepEqual(await dienst.mieten(), [miete("num_miete", EIN_TAKT_SPAETER)]);
});

test("Zwei Instanzen und ein harter Neustart ergeben je Nummer und Monat genau einen Beleg", { timeout: ZEITGRENZE_MS }, async (t) => {
  const dienst = await hermes(t, await abzugMit(mitMietnummer));
  await dienst.fuehreAus(`SELECT set_config('app.current_tenant', '${MANDANT_A}', false);
    INSERT INTO usage_event (id, tenant_id, number_id, kind, quantity, cost_cents, occurred_at, stripe_meter_sent)
      VALUES ('${miete("num_miete").id}', '${MANDANT_A}', 'num_miete', 'number_month', 1, ${MIETE_CENT}, '${JETZT}', false);
    SELECT set_config('app.current_tenant', '', false)`);

  await dienst.takt(NUR_OHNE_PREIS);
  assert.deepEqual(await dienst.mieten(), [miete("num_miete")]);
  const neu = await dienst.neustart();
  await neu.takt(NUR_OHNE_PREIS);

  assert.deepEqual(await neu.mieten(), [miete("num_miete")]);
});

test("Eine neu vergebene Nummer: scheitert der Monatsbeleg, meldet der Lauf den Fehler und nach hartem Neustart schreibt der Takt genau einen Beleg", { timeout: ZEITGRENZE_MS }, async (t) => {
  const zusatz = await anbieter(t);
  const dienst = await hermes(t, await abzugMit(mitBestellterNummer, { stoerung: ereignisStoerung(MANDANT_A) }), zusatz);

  await dienst.warteAuf(LAUF_ABGELEHNT);
  assert.deepEqual(await dienst.mieten(), []);
  assert.deepEqual(await dienst.nummer("num_neu"), { status: "active" });
  await dienst.fuehreAus(EREIGNIS_HEILUNG);
  const neu = await dienst.neustart(zusatz);
  await neu.takt(bilanz(2, 1, 0));

  assert.deepEqual(await neu.mieten(), [miete("num_neu", EIN_TAKT_SPAETER)]);
});

test("Der Beleg der Neu-Vergabe und der Takt im selben Monat ergeben einen Beleg", { timeout: ZEITGRENZE_MS }, async (t) => {
  const dienst = await hermes(t, await abzugMit(mitBestellterNummer), await anbieter(t));

  await dienst.warteBis(t, async () => (await dienst.mieten()).length === 1);
  await dienst.takt(NUR_OHNE_PREIS);

  assert.deepEqual(await dienst.mieten(), [miete("num_neu")]);
});

test("Ohne gelernten Preis entsteht kein Beleg, und die Ersatznummer im selben Platz und Monat bucht nicht doppelt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const dienst = await hermes(t, await abzugMit(mitErsatznummer));

  await dienst.takt(NUR_OHNE_PREIS);

  assert.deepEqual(await dienst.mieten(), [miete("num_alt")]);
});

async function orchestratorMitBeleg(t, { ablehnung } = {}) {
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {});
  const { store, db } = await makePgTestStore();
  const nummer = aktiveNummer("num_job", "+14155550103", { tenantId: BOOTSTRAP_TENANT_ID, status: "provisioning" });
  store.load().numbers.push(nummer);
  store.save();
  const queue = withConfigOverrides({ queueBackend: "memory" }, () => createQueue());
  const einreihen = t.mock.method(queue, "enqueue");
  const bestaetigung = () => (ablehnung ? Promise.reject(ablehnung) : Promise.resolve());
  const abgelehnt = ablehnung && { status: "rejected", reason: ablehnung };
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({ ...OHNE_EL_ZUGANG, paymentEnabled: true, maxNumbers: 5, maxNumbersPerTenant: 5 }),
    queue,
    billing: {},
    metering: {
      recordNumberMonthMeter: (_nummer, _jetzt, bestaetigungen) => bestaetigungen.push(bestaetigung()),
      recordDueNumberMonthMeters: async () => ({ faellig: 1, gebucht: ablehnung ? 0 : 1, ohnePreis: 0, fehler: ablehnung ? 1 : 0, abgelehnt }),
      nachzuholendeMandanten: () => [BOOTSTRAP_TENANT_ID],
    },
    numberProvisioning: () => ({}),
    handleProvisionJob: async () => {
      nummer.status = "active";
      return { number: nummer };
    },
    resolveProvisionRetry: () => ({ ok: false, fehler: "tenant_cap" }),
    audit: () => {},
    recordProvisioningJob: () => {
      throw new Error("Testaufbau: der Auftrag entsteht in der Datenbank");
    },
    markProvisioningJob,
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber: (zustand, id) => zustand.numbers.find((eintrag) => eintrag.id === id) ?? null,
  });
  async function lauf() {
    assert.equal((await orchestrator.queueProvisioning("num_job", BOOTSTRAP_TENANT_ID)).ok, true);
    await orchestrator.runProvisioningDrainExclusive();
    const [eingereiht] = einreihen.mock.calls;
    const jobId = eingereiht.result;
    const { rows } = await db.query("SELECT status FROM number WHERE tenant_id = $1 AND id = $2", [BOOTSTRAP_TENANT_ID, "num_job"]);
    const auftraege = await auftraegeIn(db);
    return { job: queue.jobStatus(jobId), auftraege: auftraege.map(({ status }) => status), nummer: rows[0] };
  }
  const meldungen = () => fehlerausgabe.mock.calls.map((aufruf) => aufruf.arguments);
  return { orchestrator, lauf, meldungen };
}

test("Lehnt das Bestätigen ab, ist der Queue-Auftrag nicht erledigt, die gekaufte Nummer ist gesichert", async (t) => {
  const { lauf, meldungen } = await orchestratorMitBeleg(t, { ablehnung: new Error(NICHT_GESPEICHERT) });

  assert.deepEqual(await lauf(), { job: "failed", auftraege: ["done"], nummer: { status: "active" } });
  assert.deepEqual(meldungen(), [["[provision-worker] Monatsbeleg fehlgeschlagen:", NICHT_GESPEICHERT]]);
});

test("Gelingt das Bestätigen, ist der Queue-Auftrag erledigt und der Takt meldet die gebuchte Nummer", async (t) => {
  const { orchestrator, lauf, meldungen } = await orchestratorMitBeleg(t);

  assert.deepEqual(await lauf(), { job: "done", auftraege: ["done"], nummer: { status: "active" } });
  assert.deepEqual(await orchestrator.settleDueNumberMonthMeters(), { gebucht: 1 });
  assert.deepEqual(meldungen(), []);
});

test("Der Takt lehnt ab statt null Buchungen zu melden, der Auslöser der Vergabe läuft trotzdem weiter und meldet den Fehler", async (t) => {
  const { orchestrator, meldungen } = await orchestratorMitBeleg(t, { ablehnung: new Error(NICHT_GESPEICHERT) });

  await assert.rejects(orchestrator.settleDueNumberMonthMeters(), { message: NICHT_GESPEICHERT });
  const ergebnis = await orchestrator.triggerTenantProvisioning(BOOTSTRAP_TENANT_ID);

  assert.deepEqual(ergebnis, { ok: false, fehler: "tenant_cap" });
  assert.deepEqual(meldungen(), [["[number-month]", NICHT_GESPEICHERT]]);
});

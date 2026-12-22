import { AsyncLocalStorage } from "node:async_hooks";
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { config } from "../../src/config.ts";
import { jetztMs } from "../../src/utils/zeitquelle.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { createQueue, makeProvisioningOrchestrator, handleProvisionJob, nummernFreigabe, runNummernAbgleich } from "../../src/nummern/eingang.ts";
import { numberProvisioning } from "../../src/telephony/registry.ts";
import {
  recordProvisioningJob,
  markProvisioningJob,
  classifyQueuedProvisioningJobs,
  findNumber,
  requestNumber,
  tenantHasLiveNumber,
  kaufAufgegebenFuer,
  kauflandFuer,
} from "../../src/store.js";
import { BESTELLSTATUS } from "../../src/begriffe/nummern-vergabe.ts";
import { KUNDENZUSTAND } from "../../src/begriffe/abrechnung.ts";
import { fakeBilling, makeConfigOverrides } from "../helpers.js";
import { makePgTestStore } from "../pg-helpers.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { STRIPE_ABGLEICH_SCHLUESSEL, TELNYX_RESERVIERUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const ZEITGRENZE_MS = 120_000;
const STUNDE_MS = 3_600_000;
const TAG_MS = 24 * STUNDE_MS;
const EIGENE_VERBINDUNG = "conn_eigen";
const FREMDE_VERBINDUNG = "conn_andere_umgebung";
const LANGE_HER = "2020-01-01T00:00:00.000Z";
const NUMMERN_JE_SEITE_BEI_TELNYX = 2;
const HOECHSTENS_LOESCHEN_JE_LAUF = 3;
const NEU_BESTELLT = "+12025550177";
const HTTP_KAPUTT = 500;
const AUDIT_OHNE_KONTO = "nummer_ohne_konto_geloescht";

const KUNDE = "t_tageslauf_kunde";
const BEKANNT = { id: "pn_bekannt", e164: "+4930555001001" };
const WAISE = { id: "pn_waise", e164: "+4930555001002" };

const { withConfigOverrides } = makeConfigOverrides(config);
const imTageslauf = new AsyncLocalStorage();
const isoVor = (ms) => new Date(jetztMs() - ms).toISOString();

function telnyxNummer({ id, e164 }, { verbindung = EIGENE_VERBINDUNG, gekauftAm = LANGE_HER } = {}) {
  const eintrag = { id, phone_number: e164, connection_id: verbindung };
  if (gekauftAm) Object.assign(eintrag, { purchased_at: gekauftAm, created_at: gekauftAm });
  return eintrag;
}

function waisen(anzahl) {
  return Array.from({ length: anzahl }, (_, nr) => ({ id: `pn_waise_${nr + 1}`, e164: `+493055500200${nr + 1}` }));
}

function telnyxAttrappe() {
  const stand = { nummern: [], kaputteSeite: null, ohneSeitenzahl: false, bestellungen: [], bestellungenKaputt: false, listenAbrufe: 0, geloescht: [], bestellt: [] };
  const antworte = (res, wert, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(wert));
  };
  const listeSeite = (res, ziel) => {
    stand.listenAbrufe += 1;
    const seite = Number(ziel.searchParams.get("page[number]") ?? 1);
    if (seite === stand.kaputteSeite) return antworte(res, { errors: [{ detail: "kaputt" }] }, HTTP_KAPUTT);
    const seiten = Math.max(1, Math.ceil(stand.nummern.length / NUMMERN_JE_SEITE_BEI_TELNYX));
    const data = stand.nummern.slice((seite - 1) * NUMMERN_JE_SEITE_BEI_TELNYX, seite * NUMMERN_JE_SEITE_BEI_TELNYX);
    const meta = { page_number: seite, page_size: NUMMERN_JE_SEITE_BEI_TELNYX, total_pages: seiten, total_results: stand.nummern.length };
    if (stand.ohneSeitenzahl) delete meta.total_pages;
    return antworte(res, { data, meta });
  };
  const bestellungenZurReferenz = (res, ziel) => {
    if (stand.bestellungenKaputt) return antworte(res, { errors: [{ detail: "kaputt" }] }, HTTP_KAPUTT);
    const referenz = ziel.searchParams.get("filter[customer_reference]");
    return antworte(res, { data: stand.bestellungen.filter((bestellung) => bestellung.customer_reference === referenz) });
  };
  const wege = [
    { passt: (ziel) => ziel.pathname === "/v1/events", antwort: (res) => antworte(res, { error: { message: "kaputt" } }, HTTP_KAPUTT) },
    {
      passt: (ziel, methode) => methode === "DELETE" && ziel.pathname.startsWith("/v2/phone_numbers/"),
      antwort: (res, ziel) => {
        stand.geloescht.push(decodeURIComponent(ziel.pathname.split("/").pop()));
        return antworte(res, { data: {} });
      },
    },
    {
      passt: (ziel, methode) => methode === "GET" && ziel.pathname === "/v2/phone_numbers" && ziel.searchParams.has("filter[phone_number]"),
      antwort: (res, ziel) => {
        const e164 = ziel.searchParams.get("filter[phone_number]");
        return antworte(res, { data: [{ id: `pn_${e164.slice(1)}`, phone_number: e164 }] });
      },
    },
    { passt: (ziel, methode) => methode === "GET" && ziel.pathname === "/v2/phone_numbers", antwort: listeSeite },
    { passt: (ziel, methode) => methode === "GET" && ziel.pathname === "/v2/number_orders", antwort: bestellungenZurReferenz },
    {
      passt: (ziel, methode) => methode === "POST" && ziel.pathname === "/v2/number_orders",
      antwort: (res, _ziel, rumpf) => {
        stand.bestellt.push(JSON.parse(rumpf).customer_reference);
        return antworte(res, { data: { status: BESTELLSTATUS.ERFOLG, phone_numbers: [{ phone_number: NEU_BESTELLT }] } });
      },
    },
    { passt: (ziel) => ziel.pathname === "/v2/available_phone_numbers", antwort: (res) => antworte(res, { data: [{ phone_number: NEU_BESTELLT }] }) },
  ];
  stand.server = http.createServer((req, res) => {
    let rumpf = "";
    req.on("data", (teil) => (rumpf += teil));
    req.on("end", () => {
      const ziel = new URL(req.url, "http://attrappe.invalid");
      const weg = wege.find((eintrag) => eintrag.passt(ziel, req.method));
      if (weg) return weg.antwort(res, ziel, rumpf);
      return antworte(res, { data: {} });
    });
  });
  return stand;
}

function konfigurationSetzen(t, werte) {
  const telephonyVorher = { ...config.telephony };
  const billingVorher = { ...config.billing };
  Object.assign(config.telephony, werte.telephony);
  Object.assign(config.billing, werte.billing);
  t.after(() => {
    Object.assign(config.telephony, telephonyVorher);
    Object.assign(config.billing, billingVorher);
  });
}

async function attrappeStarten(t, { eigeneVerbindung = EIGENE_VERBINDUNG } = {}) {
  const attrappe = telnyxAttrappe();
  await new Promise((fertig) => attrappe.server.listen(0, "127.0.0.1", fertig));
  t.after(() => new Promise((zu) => attrappe.server.close(zu)));
  const basis = `http://127.0.0.1:${attrappe.server.address().port}`;
  konfigurationSetzen(t, {
    telephony: { telnyxApiKey: TELNYX_RESERVIERUNG_SCHLUESSEL, telnyxApiBase: basis, telnyxConnectionId: eigeneVerbindung },
    billing: { stripeApiBase: basis, stripeSecretKey: STRIPE_ABGLEICH_SCHLUESSEL },
  });
  return attrappe;
}

function logMitschreiben(t) {
  const zeilen = [];
  const mitschreiben = (...teile) => zeilen.push(teile.map(String).join(" "));
  const stumm = ["log", "warn", "error"].map((art) => mock.method(console, art, mitschreiben));
  t.after(() => {
    for (const attrappe of stumm) attrappe.mock.restore();
  });
  return zeilen;
}

function neueNummerAnfragen(zustand, { tenantId, maxNumbers, maxNumbersPerTenant }) {
  if (tenantHasLiveNumber(zustand, tenantId)) return { ok: false, fehler: "already_provisioned" };
  if (kaufAufgegebenFuer(zustand, tenantId)) return { ok: false, fehler: "kauf_aufgegeben" };
  return requestNumber(zustand, { tenantId, provider: "telnyx", country: kauflandFuer(null), maxNumbers, maxNumbersPerTenant });
}

function orchestratorAufSpeicher(store) {
  const cfg = withConfigNamespaces({
    ...OHNE_EL_ZUGANG,
    paymentEnabled: false,
    provisioningEnabled: true,
    provisioningRedriveMaxAgeMs: STUNDE_MS,
    provisioningCountry: "DE",
    forceNumberCountry: "",
    maxNumbers: 10,
    maxNumbersPerTenant: 1,
  });
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: cfg,
    queue: withConfigOverrides({ queueBackend: "memory" }, () => createQueue()),
    billing: fakeBilling(),
    metering: { recordNumberMonthMeter: () => {}, recordDueNumberMonthMeters: async () => {} },
    numberProvisioning,
    handleProvisionJob,
    resolveProvisionRetry: neueNummerAnfragen,
    audit: () => {},
    recordProvisioningJob,
    markProvisioningJob,
    classifyQueuedProvisioningJobs,
    findNumber,
  });
  return { orchestrator, cfg };
}

async function mandantAnlegen(db, tenantId) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active') ON CONFLICT (id) DO NOTHING`, [tenantId]);
}

async function nummerAnlegen(db, { id, tenantId = KUNDE, e164 = null, status = "active", anbieterId = null, kaufAufgegebenAm = null }) {
  await mandantAnlegen(db, tenantId);
  await db.query(
    `INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id, kauf_aufgegeben_at) VALUES ($1, $2, $3, 'telnyx', $4, $5, $6)`,
    [id, tenantId, e164, status, anbieterId, kaufAufgegebenAm],
  );
}

async function bindungAnlegen(db, { id, e164 }) {
  await db.query(`INSERT INTO platform_number_use (id, e164, purpose, provider) VALUES ($1, $2, 'ani_override', 'telnyx')`, [id, e164]);
}

async function hermesStarten(t, { aufbau = async () => {}, kundenzustaende = {} } = {}) {
  const log = logMitschreiben(t);
  const { store, db, runner } = await makePgTestStore();
  await mandantAnlegen(db, KUNDE);
  await aufbau(db);
  await store.init();
  for (const [tenantId, zustand] of Object.entries(kundenzustaende)) await store.setTenantSubscription(tenantId, { dauerhaft: true, zustand });
  await store.drainFlushes();
  const { orchestrator, cfg } = orchestratorAufSpeicher(store);
  const plaene = [];
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app: express(),
    config: { ...config, ...webLoginBasisKonfiguration("https://api.workos.test"), telephony: config.telephony, provisioning: cfg.provisioning },
    store,
    audit: () => {},
    provision: (tenantId) =>
      imTageslauf.getStore()
        ? orchestrator.triggerTenantProvisioning(tenantId)
        : Promise.resolve({ ok: false, fehler: "testaufbau_nur_im_ausdruecklichen_lauf" }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    messaging: () => ({ sendSms: async () => {} }),
    zeitplan: { plane: async (name, intervallMs, lauf) => plaene.push({ name, intervallMs, lauf }) },
    nummern: { freigabe: nummernFreigabe, abgleich: runNummernAbgleich },
  });
  await zeitplaeneAnmelden();
  const planVon = (name) => plaene.find((eintrag) => eintrag.name === name);
  const tageslauf = async () => {
    const plan = planVon("abgleich-nummern");
    assert.ok(plan, `zeitplaeneAnmelden meldet den Zeitplan abgleich-nummern an (angemeldet: ${plaene.map((p) => p.name).join(", ")})`);
    await imTageslauf.run(true, () => plan.lauf.lauf().catch(plan.lauf.beiFehler));
    await orchestrator.runProvisioningDrainExclusive();
    await orchestrator.runProvisioningDrainExclusive();
    await store.drainFlushes();
  };
  return { store, db, log, planVon, tageslauf };
}

async function auditOhneKonto(db) {
  const { rows } = await db.query(`SELECT detail FROM audit_log WHERE action = $1`, [AUDIT_OHNE_KONTO]);
  return rows.map((zeile) => String(zeile.detail));
}

const mitBekannterNummer = (db) => nummerAnlegen(db, { id: "num_bekannt", e164: BEKANNT.e164, anbieterId: BEKANNT.id });

test("Tageslauf-1: abgleich-nummern ist mit Takt 24 Stunden angemeldet und laeuft beim Anmelden nicht sofort; Telnyx wird weder gelesen noch geloescht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  attrappe.nummern = [telnyxNummer(BEKANNT), telnyxNummer(WAISE)];
  const hermes = await hermesStarten(t, { aufbau: mitBekannterNummer });
  const stundenlauf = hermes.planVon("abgleich");
  await stundenlauf.lauf.lauf().catch(stundenlauf.lauf.beiFehler);
  await stundenlauf.lauf.lauf().catch(stundenlauf.lauf.beiFehler);

  assert.equal(hermes.planVon("abgleich-nummern")?.intervallMs, TAG_MS, "der Zeitplan abgleich-nummern ist mit Takt 24 Stunden angemeldet");
  assert.equal(attrappe.listenAbrufe, 0, "ohne Ausfuehrung des Zeitplans liest niemand die Nummernliste bei Telnyx");
  assert.deepEqual(attrappe.geloescht, [], "ohne Ausfuehrung des Zeitplans geht kein DELETE an Telnyx");
});

test("Tageslauf-2: eine alte Nummer der eigenen Verbindung, die Hermes nicht kennt, wird genau einmal geloescht und im Audit vermerkt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  attrappe.nummern = [telnyxNummer(BEKANNT), telnyxNummer(WAISE)];
  const hermes = await hermesStarten(t, { aufbau: mitBekannterNummer });

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht, [WAISE.id], "genau ein DELETE fuer die Nummer ohne Konto, keins fuer die bekannte");
  const audit = await auditOhneKonto(hermes.db);
  assert.equal(audit.length, 1, `ein Audit-Eintrag ${AUDIT_OHNE_KONTO}`);
  assert.ok(audit[0].includes(WAISE.id), `der Audit-Eintrag nennt die Anbieterkennung (${audit[0]})`);
});

test("Tageslauf-3: eine Zeile im Zustand released macht eine Nummer nicht bekannt, sie wird geloescht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  attrappe.nummern = [telnyxNummer(BEKANNT), telnyxNummer(WAISE)];
  const hermes = await hermesStarten(t, {
    aufbau: async (db) => {
      await mitBekannterNummer(db);
      await nummerAnlegen(db, { id: "num_frei", status: "released", anbieterId: WAISE.id });
    },
  });

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht, [WAISE.id]);
});

test("Tageslauf-4: die Liste bei Telnyx wird ueber alle Seiten gelesen, eine Nummer ohne Konto auf einer spaeteren Seite wird geloescht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  const weitere = { id: "pn_bekannt_2", e164: "+4930555001003" };
  attrappe.nummern = [telnyxNummer(BEKANNT), telnyxNummer(weitere), telnyxNummer(WAISE)];
  const hermes = await hermesStarten(t, {
    aufbau: async (db) => {
      await mitBekannterNummer(db);
      await nummerAnlegen(db, { id: "num_bekannt_2", e164: weitere.e164, anbieterId: weitere.id });
    },
  });

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht, [WAISE.id], "die Nummer auf Seite 2 wird geloescht");
});

test("Tageslauf-5: eine Nummer mit anderer connection_id wird nie geloescht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  const fremd = { id: "pn_fremd", e164: "+4930555001004" };
  attrappe.nummern = [telnyxNummer(BEKANNT), telnyxNummer(fremd, { verbindung: FREMDE_VERBINDUNG }), telnyxNummer(WAISE)];
  const hermes = await hermesStarten(t, { aufbau: mitBekannterNummer });

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht, [WAISE.id], "die Nummer der anderen Umgebung bleibt, nur die eigene ohne Konto wird geloescht");
});

test("Tageslauf-6: ist die eigene connection_id leer, geht kein DELETE an Telnyx", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t, { eigeneVerbindung: "" });
  attrappe.nummern = [telnyxNummer(BEKANNT, { verbindung: "" }), telnyxNummer(WAISE, { verbindung: "" })];
  const hermes = await hermesStarten(t, { aufbau: mitBekannterNummer });

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht, [], "ohne eigene connection_id loescht der Tageslauf nichts");
});

const BEKANNTE_FAELLE = [
  ["ueber die Anbieterkennung einer aktiven Nummer", (db, n) => nummerAnlegen(db, { id: "num_ueber_id", anbieterId: n.id })],
  ["ueber die Rufnummer einer Bootstrap-Nummer ohne Anbieterkennung", (db, n) => nummerAnlegen(db, { id: "num_bootstrap", tenantId: "owner", e164: n.e164 })],
  ["ueber eine Nummer im Zustand failed", (db, n) => nummerAnlegen(db, { id: "num_failed", status: "failed", e164: n.e164, anbieterId: n.id })],
  ["ueber eine Nummer im Zustand provisioning (laufender Kauf)", (db, n) => nummerAnlegen(db, { id: "num_kauf", status: "provisioning", e164: n.e164 })],
  ["ueber eine offene Plattform-Bindung", (db, n) => bindungAnlegen(db, { id: "pnu_bindung", e164: n.e164 })],
];

for (const [fall, kennen] of BEKANNTE_FAELLE) {
  test(`Tageslauf-7: eine Nummer, die Hermes ${fall} kennt, wird nie geloescht`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const attrappe = await attrappeStarten(t);
    const gekannt = { id: "pn_gekannt", e164: "+4930555001005" };
    attrappe.nummern = [telnyxNummer(BEKANNT), telnyxNummer(gekannt), telnyxNummer(WAISE)];
    const hermes = await hermesStarten(t, {
      aufbau: async (db) => {
        await mitBekannterNummer(db);
        await kennen(db, gekannt);
      },
    });

    await hermes.tageslauf();

    assert.deepEqual(attrappe.geloescht, [WAISE.id], `die ${fall} bekannte Nummer bleibt bei Telnyx`);
  });
}

const JUNGE_FAELLE = [
  ["vor 1 Stunde gekauft", () => isoVor(STUNDE_MS)],
  ["ohne Kaufdatum", () => null],
];

for (const [fall, gekauftAm] of JUNGE_FAELLE) {
  test(`Tageslauf-8: eine Nummer ohne Konto, ${fall}, wird nicht geloescht`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const attrappe = await attrappeStarten(t);
    const jung = { id: "pn_jung", e164: "+4930555001006" };
    attrappe.nummern = [telnyxNummer(BEKANNT), telnyxNummer(jung, { gekauftAm: gekauftAm() }), telnyxNummer(WAISE)];
    const hermes = await hermesStarten(t, { aufbau: mitBekannterNummer });

    await hermes.tageslauf();

    assert.deepEqual(attrappe.geloescht, [WAISE.id], `die Nummer ${fall} bleibt bei Telnyx`);
  });
}

test("Tageslauf-9: scheitert eine Seite der Liste bei Telnyx, geht an keine Nummer ein DELETE", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  const weitere = { id: "pn_waise_seite_2", e164: "+4930555001007" };
  attrappe.nummern = [telnyxNummer(WAISE), telnyxNummer(BEKANNT), telnyxNummer(weitere)];
  attrappe.kaputteSeite = 2;
  const hermes = await hermesStarten(t, { aufbau: mitBekannterNummer });

  await hermes.tageslauf();

  assert.ok(attrappe.listenAbrufe >= 1, "der Tageslauf liest die Nummernliste bei Telnyx");
  assert.deepEqual(attrappe.geloescht, [], "ist die Liste nicht vollstaendig gelesen, wird nichts geloescht, auch nicht die Nummer von Seite 1");
});

test("Tageslauf-10: koennen die Nummern von Hermes nicht gelesen werden, geht an keine Nummer ein DELETE", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  attrappe.nummern = [telnyxNummer(BEKANNT), telnyxNummer(WAISE)];
  const hermes = await hermesStarten(t, { aufbau: mitBekannterNummer });
  await hermes.db.query(`ALTER TABLE number RENAME TO number_unlesbar`);

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht, [], "ohne gelesene Nummern von Hermes wird nichts geloescht");
});

test(`Tageslauf-11: genau ${HOECHSTENS_LOESCHEN_JE_LAUF} Nummern ohne Konto werden alle geloescht`, { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  const ohneKonto = waisen(HOECHSTENS_LOESCHEN_JE_LAUF);
  attrappe.nummern = [telnyxNummer(BEKANNT), ...ohneKonto.map((n) => telnyxNummer(n))];
  const hermes = await hermesStarten(t, { aufbau: mitBekannterNummer });

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht.sort(), ohneKonto.map((n) => n.id).sort());
});

const NEUER_KUNDE = "t_tageslauf_neu";

const bestellteNummerDes = (store, tenantId) => store.load().numbers.find((nummer) => nummer.tenantId === tenantId && nummer.status !== "released");

function kaufteilLief(hermes, attrappe) {
  const neu = bestellteNummerDes(hermes.store, NEUER_KUNDE);
  assert.ok(neu, "der Kaufteil legt fuer den aktiven Kunden ohne Nummer eine Nummer an");
  assert.deepEqual(attrappe.bestellt, [`hermes-${neu.id}`], "der Kaufteil laeuft trotz Mengen-Sicherung und bestellt bei Telnyx");
}

test(`Tageslauf-12: waeren mehr als ${HOECHSTENS_LOESCHEN_JE_LAUF} Nummern zu loeschen, geht kein DELETE, das Log nennt die Anzahl, der Kaufteil laeuft trotzdem`, { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  const zuViele = HOECHSTENS_LOESCHEN_JE_LAUF + 1;
  attrappe.nummern = [telnyxNummer(BEKANNT), ...waisen(zuViele).map((n) => telnyxNummer(n))];
  const hermes = await hermesStarten(t, {
    aufbau: async (db) => {
      await mitBekannterNummer(db);
      await mandantAnlegen(db, NEUER_KUNDE);
    },
    kundenzustaende: { [NEUER_KUNDE]: KUNDENZUSTAND.AKTIV },
  });

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht, [], `bei ${zuViele} Nummern ohne Konto loescht der Lauf keine`);
  const zeile = hermes.log.find((eintrag) => eintrag.includes("[abgleich-nummern]") && new RegExp(`\\b${zuViele}\\b`).test(eintrag));
  assert.ok(zeile, `eine Logzeile [abgleich-nummern] nennt die Anzahl ${zuViele}; Log: ${hermes.log.join(" | ")}`);
  kaufteilLief(hermes, attrappe);
});

test("Tageslauf-13: kennt Hermes keine Nummer ausser released, geht kein DELETE, das Log meldet es, der Kaufteil laeuft trotzdem", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  attrappe.nummern = [telnyxNummer(WAISE)];
  const hermes = await hermesStarten(t, {
    aufbau: async (db) => {
      await mandantAnlegen(db, NEUER_KUNDE);
      await nummerAnlegen(db, { id: "num_alt_frei", tenantId: NEUER_KUNDE, status: "released", anbieterId: "pn_alt_frei" });
    },
    kundenzustaende: { [NEUER_KUNDE]: KUNDENZUSTAND.AKTIV },
  });

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht, [], "kennt Hermes keine Nummer, loescht der Lauf nichts");
  assert.ok(hermes.log.some((eintrag) => eintrag.includes("[abgleich-nummern]")), `eine Logzeile [abgleich-nummern]; Log: ${hermes.log.join(" | ")}`);
  kaufteilLief(hermes, attrappe);
});

test("Tageslauf-14: ein aktiver Kunde ohne lebende Nummer wird gekauft, mit der Referenz seiner neuen Nummer", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  const hermes = await hermesStarten(t, {
    aufbau: async (db) => {
      await mitBekannterNummer(db);
      await mandantAnlegen(db, NEUER_KUNDE);
    },
    kundenzustaende: { [NEUER_KUNDE]: KUNDENZUSTAND.AKTIV },
  });

  await hermes.tageslauf();

  kaufteilLief(hermes, attrappe);
});

test("Tageslauf-15: ein aktiver Kunde mit aufgegebenem Kauf loest keine Bestellung aus", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  const hermes = await hermesStarten(t, {
    aufbau: async (db) => {
      await mitBekannterNummer(db);
      await nummerAnlegen(db, { id: "num_aufgegeben", tenantId: NEUER_KUNDE, status: "failed", kaufAufgegebenAm: LANGE_HER });
    },
    kundenzustaende: { [NEUER_KUNDE]: KUNDENZUSTAND.AKTIV },
  });

  await hermes.tageslauf();

  assert.deepEqual(attrappe.bestellt, [], "nach aufgegebenem Kauf bestellt der Tageslauf nicht neu");
  assert.equal(findNumber(hermes.store.load(), "num_aufgegeben")?.status, "failed");
});

for (const kundenzustand of [KUNDENZUSTAND.OHNE_ABO, KUNDENZUSTAND.ZAHLUNG_OFFEN, KUNDENZUSTAND.BEENDET]) {
  test(`Tageslauf-16: ein Mandant im Kundenzustand ${kundenzustand} ohne Nummer loest keine Bestellung aus`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const attrappe = await attrappeStarten(t);
    const hermes = await hermesStarten(t, {
      aufbau: async (db) => {
        await mitBekannterNummer(db);
        await mandantAnlegen(db, NEUER_KUNDE);
      },
      kundenzustaende: { [NEUER_KUNDE]: kundenzustand },
    });

    await hermes.tageslauf();

    assert.deepEqual(attrappe.bestellt, [], `fuer einen Mandanten im Kundenzustand ${kundenzustand} geht keine Bestellung ein`);
    assert.equal(bestellteNummerDes(hermes.store, NEUER_KUNDE), undefined, "es wird keine Nummer angelegt");
  });
}

test("Tageslauf-17: Kaufteil und Loeschteil scheitern unabhaengig: ist die Telnyx-Liste kaputt, wird der aktive Kunde trotzdem gekauft", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  attrappe.nummern = [telnyxNummer(WAISE)];
  attrappe.kaputteSeite = 1;
  const hermes = await hermesStarten(t, {
    aufbau: async (db) => {
      await mitBekannterNummer(db);
      await mandantAnlegen(db, NEUER_KUNDE);
    },
    kundenzustaende: { [NEUER_KUNDE]: KUNDENZUSTAND.AKTIV },
  });

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht, []);
  kaufteilLief(hermes, attrappe);
});

async function alsDienstrolleOhneSonderrechte(db) {
  await db.exec(`CREATE ROLE tageslauf_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO tageslauf_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO tageslauf_app;
    SELECT set_config('app.current_tenant', '', false);
    SET ROLE tageslauf_app;`);
}

test("Tageslauf-18: unter einer Datenbankrolle mit Zeilenschutz bleiben die Nummern aller Kunden bekannt, geloescht wird nur die ohne Konto", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  const zweite = { id: "pn_zweiter_kunde", e164: "+4930555001008" };
  attrappe.nummern = [telnyxNummer(BEKANNT), telnyxNummer(zweite), telnyxNummer(WAISE)];
  const hermes = await hermesStarten(t, {
    aufbau: async (db) => {
      await mitBekannterNummer(db);
      await nummerAnlegen(db, { id: "num_zweiter_kunde", tenantId: "t_tageslauf_zweiter", e164: zweite.e164, anbieterId: zweite.id });
      await bindungAnlegen(db, { id: "pnu_offen", e164: "+4930555001009" });
    },
  });
  await alsDienstrolleOhneSonderrechte(hermes.db);

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht, [WAISE.id], "die Nummern beider Kunden bleiben bei Telnyx");
});

test("Tageslauf-19: nennt Telnyx keine Seitenzahl, gilt die Liste als nicht vollstaendig gelesen und es geht kein DELETE", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  attrappe.nummern = [telnyxNummer(BEKANNT), telnyxNummer(WAISE)];
  attrappe.ohneSeitenzahl = true;
  const hermes = await hermesStarten(t, { aufbau: mitBekannterNummer });

  await hermes.tageslauf();

  assert.ok(attrappe.listenAbrufe >= 1, "der Tageslauf liest die Nummernliste bei Telnyx");
  assert.deepEqual(attrappe.geloescht, [], "ohne Seitenzahl ist offen, ob weitere Seiten fehlen: es wird nichts geloescht");
});

const SPAET_GEKAUFT = { id: "pn_4930555001010", e164: "+4930555001010" };

async function mitOffenemKaufEinesBeendetenKunden(t, attrappe) {
  attrappe.nummern.push(telnyxNummer(BEKANNT), telnyxNummer(SPAET_GEKAUFT), telnyxNummer(WAISE));
  attrappe.bestellungen.push({ status: BESTELLSTATUS.ERFOLG, customer_reference: "hermes-num_spaet", phone_numbers: [{ phone_number: SPAET_GEKAUFT.e164 }] });
  return hermesStarten(t, {
    aufbau: async (db) => {
      await mitBekannterNummer(db);
      await nummerAnlegen(db, { id: "num_spaet", tenantId: NEUER_KUNDE, status: "provisioning" });
    },
    kundenzustaende: { [NEUER_KUNDE]: KUNDENZUSTAND.BEENDET },
  });
}

test("Tageslauf-20: eine spaet gekaufte Nummer, deren Bestellung zu einer Zeile im Zustand provisioning ohne Rufnummer gehoert, wird nicht geloescht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  const hermes = await mitOffenemKaufEinesBeendetenKunden(t, attrappe);

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht, [WAISE.id], "die Nummer der Bestellung hermes-num_spaet bleibt bei Telnyx, nur die ohne Konto wird geloescht");
  assert.equal(findNumber(hermes.store.load(), "num_spaet")?.status, "provisioning", "fuer den beendeten Kunden wird nichts uebernommen");
});

test("Tageslauf-21: laesst sich die Bestellung zu einer Zeile im Zustand provisioning nicht lesen, geht an keine Nummer ein DELETE", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  const hermes = await mitOffenemKaufEinesBeendetenKunden(t, attrappe);
  attrappe.bestellungenKaputt = true;

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht, [], "ohne gelesene Bestellung ist offen, welche Nummer dazu gehoert: es wird nichts geloescht");
});

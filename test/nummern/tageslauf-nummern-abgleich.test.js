import { AsyncLocalStorage } from "node:async_hooks";
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { config } from "../../src/config.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { createQueue, makeProvisioningOrchestrator, handleProvisionJob, nummernFreigabe, runNummernAbgleich } from "../../src/nummern/eingang.ts";
import { numberProvisioning } from "../../src/telephony/registry.ts";
import {
  classifyQueuedProvisioningJobs,
  requestNumber,
  kaufAufgegebenFuer,
  kauflandFuer,
} from "../../src/store/eingang.js";
import { findNumber, tenantHasLiveNumber } from "../../src/begriffe/eingang.ts";
import { BESTELLSTATUS } from "../../src/begriffe/nummern-vergabe.ts";
import { KUNDENZUSTAND } from "../../src/begriffe/abrechnung.ts";
import { fakeBilling, makeConfigOverrides } from "../helpers.js";
import { makePgTestStore } from "../pg-helpers.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import {
  EIGENE_VERBINDUNG,
  KUNDE,
  LANGE_HER,
  bindungAnlegen,
  mandantAnlegen,
  nummerAnlegen,
  telnyxAttrappeStarten,
  telnyxNummer,
} from "./telnyx-bestand-hilfen.js";
import { STRIPE_ABGLEICH_SCHLUESSEL, TELNYX_RESERVIERUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const ZEITGRENZE_MS = 120_000;
const STUNDE_MS = 3_600_000;
const AUDIT_OHNE_KONTO = "nummer_ohne_konto_geloescht";

const BEKANNT = { id: "pn_bekannt", e164: "+4930555001001" };
const WAISE = { id: "pn_waise", e164: "+4930555001002" };
const ZWEITE_WAISE = { id: "pn_waise_2", e164: "+4930555001003" };

const { withConfigOverrides } = makeConfigOverrides(config);
const imTageslauf = new AsyncLocalStorage();

function konfigurationSetzen(t, werte) {
  const telephonyVorher = { ...config.telephony };
  const billingVorher = { ...config.billing };
  const provisioningVorher = { ...config.provisioning };
  Object.assign(config.telephony, werte.telephony);
  Object.assign(config.billing, werte.billing);
  Object.assign(config.provisioning, werte.provisioning);
  t.after(() => {
    Object.assign(config.telephony, telephonyVorher);
    Object.assign(config.billing, billingVorher);
    Object.assign(config.provisioning, provisioningVorher);
  });
}

async function attrappeStarten(t, { freigegeben = true } = {}) {
  const { attrappe, basis } = await telnyxAttrappeStarten(t);
  konfigurationSetzen(t, {
    telephony: { telnyxApiKey: TELNYX_RESERVIERUNG_SCHLUESSEL, telnyxApiBase: basis, telnyxConnectionId: EIGENE_VERBINDUNG },
    billing: { stripeApiBase: basis, stripeSecretKey: STRIPE_ABGLEICH_SCHLUESSEL },
    provisioning: { nummernOhneKontoLoeschen: freigegeben },
  });
  return attrappe;
}

function logStummschalten(t) {
  const stumm = ["log", "warn", "error"].map((art) => mock.method(console, art, () => {}));
  t.after(() => {
    for (const attrappe of stumm) attrappe.mock.restore();
  });
}

function neueNummerAnfragen(zustand, { tenantId, maxNumbersPerTenant }) {
  if (tenantHasLiveNumber(zustand, tenantId)) return { ok: false, fehler: "already_provisioned" };
  if (kaufAufgegebenFuer(zustand, tenantId)) return { ok: false, fehler: "kauf_aufgegeben" };
  return requestNumber(zustand, { tenantId, provider: "telnyx", country: kauflandFuer(null), maxNumbersPerTenant });
}

function orchestratorAufSpeicher(store) {
  const cfg = withConfigNamespaces({
    ...OHNE_EL_ZUGANG,
    paymentEnabled: false,
    provisioningEnabled: true,
    provisioningRedriveMaxAgeMs: STUNDE_MS,
    provisioningCountry: "DE",
    forceNumberCountry: "",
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
    classifyQueuedProvisioningJobs,
    findNumber,
  });
  return { orchestrator, cfg };
}

async function hermesStarten(t, { aufbau = async () => {}, kundenzustaende = {} } = {}) {
  logStummschalten(t);
  const { store, db, runner } = await makePgTestStore();
  await mandantAnlegen(db, KUNDE);
  await aufbau(db);
  await store.init();
  for (const [tenantId, zustand] of Object.entries(kundenzustaende)) await store.setTenantSubscription(tenantId, { dauerhaft: true, zustand });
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
  const tageslauf = async () => {
    const plan = plaene.find((eintrag) => eintrag.name === "abgleich-nummern");
    assert.ok(plan, `zeitplaeneAnmelden meldet den Zeitplan abgleich-nummern an (angemeldet: ${plaene.map((p) => p.name).join(", ")})`);
    await imTageslauf.run(true, () => plan.lauf.lauf().catch(plan.lauf.beiFehler));
    await orchestrator.runProvisioningDrainExclusive();
    await orchestrator.runProvisioningDrainExclusive();
    await store.schreibvorgaengeAbwarten();
  };
  return { store, db, tageslauf };
}

async function auditOhneKonto(db) {
  const { rows } = await db.query(`SELECT detail FROM audit_log WHERE action = $1`, [AUDIT_OHNE_KONTO]);
  return rows.map((zeile) => String(zeile.detail));
}

const mitBekannterNummer = (db) => nummerAnlegen(db, { id: "num_bekannt", e164: BEKANNT.e164, anbieterId: BEKANNT.id });

test("Tageslauf-2: zwei alte Nummern der eigenen Verbindung, die Hermes nicht kennt, werden je genau einmal geloescht und je einmal im Audit vermerkt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  attrappe.nummern = [telnyxNummer(BEKANNT), telnyxNummer(WAISE), telnyxNummer(ZWEITE_WAISE)];
  const hermes = await hermesStarten(t, { aufbau: mitBekannterNummer });

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht.toSorted(), ["pn_waise", "pn_waise_2"], "je ein DELETE fuer die Nummern ohne Konto, keins fuer die bekannte");
  const audit = await auditOhneKonto(hermes.db);
  assert.deepEqual(audit.map((detail) => detail.match(/pn_\w+/)?.[0]).toSorted(), ["pn_waise", "pn_waise_2"], "je ein Audit-Eintrag nennt die Anbieterkennung");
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

const VIER_WAISEN = [
  WAISE,
  ZWEITE_WAISE,
  { id: "pn_waise_3", e164: "+4930555001004" },
  { id: "pn_waise_4", e164: "+4930555001005" },
];
const NEUER_KUNDE = "t_tageslauf_neu";

const bestellteNummerDes = async (store, tenantId) => (await store.alleNummern()).find((nummer) => nummer.tenantId === tenantId && nummer.status !== "released");

async function kaufteilLief(hermes, attrappe) {
  const neu = await bestellteNummerDes(hermes.store, NEUER_KUNDE);
  assert.ok(neu, "der Kaufteil legt fuer den aktiven Kunden ohne Nummer eine Nummer an");
  assert.deepEqual(attrappe.bestellt, [`hermes-${neu.id}`], "der Kaufteil bestellt bei Telnyx genau einmal, mit der Referenz dieser Nummer");
}

test("Tageslauf-12: waeren vier Nummern zu loeschen, geht kein DELETE, der Kaufteil laeuft trotzdem", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  attrappe.nummern = [telnyxNummer(BEKANNT), ...VIER_WAISEN.map((n) => telnyxNummer(n))];
  const hermes = await hermesStarten(t, {
    aufbau: async (db) => {
      await mitBekannterNummer(db);
      await mandantAnlegen(db, NEUER_KUNDE);
    },
    kundenzustaende: { [NEUER_KUNDE]: KUNDENZUSTAND.AKTIV },
  });

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht, [], "bei vier Nummern ohne Konto loescht der Lauf keine");
  await kaufteilLief(hermes, attrappe);
});

test("Tageslauf-13: kennt Hermes keine Nummer ausser released, geht kein DELETE, der Kaufteil laeuft trotzdem", { timeout: ZEITGRENZE_MS }, async (t) => {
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
  await kaufteilLief(hermes, attrappe);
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
  assert.equal(findNumber({ numbers: await hermes.store.alleNummern() }, "num_aufgegeben")?.status, "failed");
});

test("Tageslauf-16: ohne Abo, bei offener Zahlung und nach dem Vertragsende wird keine Nummer bestellt, nur fuer den aktiven Kunden", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  const hermes = await hermesStarten(t, {
    aufbau: async (db) => {
      await mitBekannterNummer(db);
      await mandantAnlegen(db, "t_ohne_abo");
      await mandantAnlegen(db, "t_zahlung_offen");
      await mandantAnlegen(db, "t_beendet");
      await mandantAnlegen(db, NEUER_KUNDE);
    },
    kundenzustaende: {
      t_ohne_abo: KUNDENZUSTAND.OHNE_ABO,
      t_zahlung_offen: KUNDENZUSTAND.ZAHLUNG_OFFEN,
      t_beendet: KUNDENZUSTAND.BEENDET,
      [NEUER_KUNDE]: KUNDENZUSTAND.AKTIV,
    },
  });

  await hermes.tageslauf();

  await kaufteilLief(hermes, attrappe);
  const kundenMitNummer = (await hermes.store.alleNummern()).map((nummer) => nummer.tenantId);
  assert.deepEqual(kundenMitNummer.toSorted(), [KUNDE, NEUER_KUNDE].toSorted(), "nur der aktive Kunde bekommt eine Nummer angelegt");
});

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
  await kaufteilLief(hermes, attrappe);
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
  assert.equal(findNumber({ numbers: await hermes.store.alleNummern() }, "num_spaet")?.status, "provisioning", "fuer den beendeten Kunden wird nichts uebernommen");
});

test("Tageslauf-21: laesst sich die Bestellung zu einer Zeile im Zustand provisioning nicht lesen, geht an keine Nummer ein DELETE", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t);
  const hermes = await mitOffenemKaufEinesBeendetenKunden(t, attrappe);
  attrappe.bestellungenKaputt = true;

  await hermes.tageslauf();

  assert.deepEqual(attrappe.geloescht, [], "ohne gelesene Bestellung ist offen, welche Nummer dazu gehoert: es wird nichts geloescht");
});

test("Tageslauf-22: ohne Freigabe werden Nummern ohne Konto nicht geloescht, und der Kaufteil laeuft trotzdem", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await attrappeStarten(t, { freigegeben: false });
  attrappe.nummern = [telnyxNummer(BEKANNT), telnyxNummer(WAISE), telnyxNummer(ZWEITE_WAISE)];
  const hermes = await hermesStarten(t, {
    aufbau: async (db) => {
      await mitBekannterNummer(db);
      await mandantAnlegen(db, NEUER_KUNDE);
    },
    kundenzustaende: { [NEUER_KUNDE]: KUNDENZUSTAND.AKTIV },
  });

  await hermes.tageslauf();

  assert.ok(attrappe.listenAbrufe >= 1, "der Tageslauf liest die Nummernliste bei Telnyx");
  assert.deepEqual(attrappe.geloescht, [], "ohne Freigabe geht kein DELETE an Telnyx");
  assert.deepEqual(await auditOhneKonto(hermes.db), [], "ohne Loeschung steht auch keine im Audit");
  await kaufteilLief(hermes, attrappe);
});

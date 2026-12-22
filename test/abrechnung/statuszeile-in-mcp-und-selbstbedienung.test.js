import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore, pflichtSchreibwegeVon } from "../pg-helpers.js";
import { config } from "../../src/config.ts";
import { SESSION_COOKIE_NAME, makeAccounts, makeSessions, signValue } from "../../src/web-auth.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { makeReadRoutes } from "../../src/routes/api-read.ts";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { captureToolHandlers } from "../gemeinsam/werkzeug-registrierung.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const SESSION_GEHEIMNIS = webLoginBasisKonfiguration("").auth.sessionSecret;
const SUB = "sub-statuszeile";
const TENANT = "t_sub-statuszeile";
const PUBLIC_URL = "https://test.local";
const KUNDENPORTAL = `${PUBLIC_URL}/app#kundenportal`;
const NUMMER = "+4930123456";
const SEKUNDEN_PRO_MS = 1000;
const PERIODENANFANG = Date.UTC(2026, 0, 1) / SEKUNDEN_PRO_MS;
const PERIODENENDE = Date.UTC(2027, 0, 31) / SEKUNDEN_PRO_MS;
const VERBRAUCH_ZEITPUNKT = "2026-01-02T00:00:00.000Z";
const BUSINESS_MINUTEN = 120;
const STARTER_MINUTEN = 30;
const MINUTEN_JE_TARIF = Object.freeze({ starter: STARTER_MINUTEN, business: BUSINESS_MINUTEN });
const VERBRAUCHT_BEI_RESTMINUTEN_112 = 8;
const SITZUNG_TTL_S = 3600;
const WORKOS_BASIS = "https://api.workos.test";

const KONTAKT_EN = "Contact: kontakt@sundartha.com";
const KONTAKT_DE = "Kontakt: kontakt@sundartha.com";
const NAECHSTER_AKTIV_EN = "Next: manage plan, card and invoices in the customer portal";
const NAECHSTER_AKTIV_DE = "Nächster Schritt: Tarif, Karte und Rechnungen im Kundenportal verwalten";

function konfiguration() {
  const basis = webLoginBasisKonfiguration(WORKOS_BASIS);
  return {
    ...config,
    tenancy: { ...config.tenancy, selfServiceEnabled: true, multiTenant: true },
    auth: { ...config.auth, ...basis.auth, workosManagementApiKey: "" },
    server: { ...config.server, publicUrl: PUBLIC_URL, webDistDir: "" },
    billing: { ...config.billing, paymentEnabled: true, minutenJeTarif: MINUTEN_JE_TARIF },
    safety: { ...config.safety, ...basis.safety },
  };
}

const laufendesAbo = (zustand, kuendigungVorgemerkt = false) => ({
  subscriptionId: "sub_statuszeile",
  planSlug: "business",
  currentPeriodStart: PERIODENANFANG,
  currentPeriodEnd: PERIODENENDE,
  cancelAtPeriodEnd: kuendigungVorgemerkt,
  zustand,
  endetAm: kuendigungVorgemerkt ? PERIODENENDE : null,
});

const FAELLE = [
  {
    fall: "aktiv mit 112 Restminuten",
    abo: laufendesAbo("aktiv"),
    nummer: "active",
    verbraucht: VERBRAUCHT_BEI_RESTMINUTEN_112,
    en: `Active · Number ${NUMMER} · 112 minutes left · ${NAECHSTER_AKTIV_EN} · ${KONTAKT_EN}`,
    de: `Aktiv · Nummer ${NUMMER} · 112 Minuten übrig · ${NAECHSTER_AKTIV_DE} · ${KONTAKT_DE}`,
  },
  {
    fall: "aktiv mit Restminuten 0",
    abo: laufendesAbo("aktiv"),
    nummer: "active",
    verbraucht: BUSINESS_MINUTEN,
    en: `Active · Number ${NUMMER} · 0 minutes left · ${NAECHSTER_AKTIV_EN} · ${KONTAKT_EN}`,
    de: `Aktiv · Nummer ${NUMMER} · 0 Minuten übrig · ${NAECHSTER_AKTIV_DE} · ${KONTAKT_DE}`,
  },
  {
    fall: "aktiv mit vorgemerkter Kündigung zum 2027-01-31",
    abo: laufendesAbo("aktiv", true),
    nummer: "active",
    verbraucht: VERBRAUCHT_BEI_RESTMINUTEN_112,
    en: `Active until 2027-01-31 · Number ${NUMMER} · 112 minutes left · Next: you can withdraw the cancellation in the customer portal · ${KONTAKT_EN}`,
    de: `Aktiv bis 2027-01-31 · Nummer ${NUMMER} · 112 Minuten übrig · Nächster Schritt: Kündigung im Kundenportal zurücknehmen · ${KONTAKT_DE}`,
  },
  {
    fall: "zahlung_offen",
    abo: laufendesAbo("zahlung_offen"),
    nummer: "active",
    verbraucht: VERBRAUCHT_BEI_RESTMINUTEN_112,
    en: `Payment due · Number ${NUMMER} · 112 minutes left · Next: pay the open invoice in the customer portal · ${KONTAKT_EN}`,
    de: `Zahlung offen · Nummer ${NUMMER} · 112 Minuten übrig · Nächster Schritt: offene Rechnung im Kundenportal bezahlen · ${KONTAKT_DE}`,
  },
  {
    fall: "beendet, Nummer freigegeben, Tarif und Periode noch in der Kopie",
    abo: laufendesAbo("beendet"),
    nummer: "released",
    verbraucht: VERBRAUCHT_BEI_RESTMINUTEN_112,
    en: `Ended · No number · No minutes · Next: choose a new plan under Billing · ${KONTAKT_EN}`,
    de: `Beendet · Keine Nummer · Keine Minuten · Nächster Schritt: unter Abrechnung einen neuen Tarif wählen · ${KONTAKT_DE}`,
  },
  {
    fall: "beendet, Nummer noch nicht freigegeben",
    abo: laufendesAbo("beendet"),
    nummer: "active",
    verbraucht: VERBRAUCHT_BEI_RESTMINUTEN_112,
    en: `Ended · Number ${NUMMER} · No minutes · Next: choose a new plan under Billing · ${KONTAKT_EN}`,
    de: `Beendet · Nummer ${NUMMER} · Keine Minuten · Nächster Schritt: unter Abrechnung einen neuen Tarif wählen · ${KONTAKT_DE}`,
  },
  {
    fall: "ohne_abo, keine Nummer",
    abo: { zustand: "ohne_abo" },
    nummer: null,
    verbraucht: 0,
    en: `No plan · No number · No minutes · Next: choose a plan under Billing · ${KONTAKT_EN}`,
    de: `Kein Tarif · Keine Nummer · Keine Minuten · Nächster Schritt: unter Abrechnung einen Tarif wählen · ${KONTAKT_DE}`,
  },
  {
    fall: "Zustand leer, keine Nummer",
    abo: { zustand: null },
    nummer: null,
    verbraucht: 0,
    en: `Status being checked · No number · No minutes · Next: reload this page in a few minutes · ${KONTAKT_EN}`,
    de: `Zustand wird geprüft · Keine Nummer · Keine Minuten · Nächster Schritt: diese Seite in einigen Minuten neu laden · ${KONTAKT_DE}`,
  },
  {
    fall: "aktiv, Nummer wird eingerichtet",
    abo: laufendesAbo("aktiv"),
    nummer: "provisioning",
    verbraucht: VERBRAUCHT_BEI_RESTMINUTEN_112,
    en: `Active · Number being set up · 112 minutes left · ${NAECHSTER_AKTIV_EN} · ${KONTAKT_EN}`,
    de: `Aktiv · Nummer wird eingerichtet · 112 Minuten übrig · ${NAECHSTER_AKTIV_DE} · ${KONTAKT_DE}`,
  },
];

const NUMMER_ANLEGEN_SQL = "INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ('num_statuszeile', $1, $2, 'telnyx', $3)";

async function bestandAnlegen(store, { abo }) {
  const zustand = store.load();
  zustand.tenants.push({ id: TENANT, status: "active", idpSubject: SUB });
  store.save();
  await store.drainFlushes();
  await store.setTenantStripe(TENANT, { customerId: "cus_statuszeile", paymentMethodId: "pm_statuszeile" });
  await store.setTenantSubscription(TENANT, abo);
}

async function verbrauchBuchen(store, verbraucht) {
  if (!(verbraucht > 0)) return;
  await pflichtSchreibwegeVon(store).recordUsageEventBestaetigt({
    tenantId: TENANT,
    kind: "voice_minute",
    quantity: verbraucht,
    costCents: 0,
    occurredAt: VERBRAUCH_ZEITPUNKT,
  });
}

const NUR_DIESER_MANDANT = {
  requestTenant: () => TENANT,
  requireTenant: () => TENANT,
  tenantOwnsCall: () => true,
};

async function setup(fall) {
  const { store, db, runner } = await makePgTestStore();
  await bestandAnlegen(store, fall);
  const app = express();
  app.use(express.json());
  app.use(makeReadRoutes({ store, config: konfiguration(), audit: () => {}, tenant: NUR_DIESER_MANDANT }));
  await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: konfiguration(),
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    zeitplan: { plane: async () => {} },
  });
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  await accounts.upsertOnFirstLogin({ sub: SUB, email: "statuszeile@kunde.de" });
  await accounts.setStatus(TENANT, "active");
  await verbrauchBuchen(store, fall.verbraucht);
  if (fall.nummer) await db.query(NUMMER_ANLEGEN_SQL, [TENANT, NUMMER, fall.nummer]);
  const { id } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: SITZUNG_TTL_S });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SESSION_GEHEIMNIS))}`,
    close: () => new Promise((fertig) => server.close(fertig)),
  };
}

async function mitGateway(base, fn) {
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = base;
  try {
    return await fn();
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
  }
}

async function agentStatus(base, language) {
  return mitGateway(base, () => captureToolHandlers(mitTexterzeugung({ language })).get("get_agent_status")({ language }));
}

async function selbstbedienung(app, pfad, sprache) {
  const res = await request("GET", `${app.base}${pfad}?sprache=${sprache}`, { cookie: app.cookie });
  assert.equal(res.status, 200, `${pfad} antwortet 200`);
  return JSON.parse(res.body);
}

async function pruefeSprache(app, language, erwartet) {
  const mcp = await agentStatus(app.base, language);
  assert.equal(mcp.structuredContent.statusLine, erwartet, `get_agent_status (${language}) liefert die Statuszeile in structuredContent`);
  const text = mcp.content.map((teil) => teil.text).join("\n");
  assert.ok(text.split("\n").includes(erwartet), `get_agent_status (${language}) nennt die Statuszeile als eigene Zeile im Text, Text:\n${text}`);
  const status = await selbstbedienung(app, "/api/self-service/billing/status", language);
  assert.equal(status.statusLine, erwartet, `billing/status (${language}) liefert dieselbe Statuszeile wie MCP`);
  const zustand = await selbstbedienung(app, "/api/self-service/state", language);
  assert.equal(zustand.statusLine, erwartet, `self-service/state (${language}) liefert dieselbe Statuszeile wie MCP`);
}

for (const fall of FAELLE) {
  test(`Statuszeile ${fall.fall}: gleicher Text in MCP, billing/status und self-service/state, englisch und deutsch`, async () => {
    const app = await setup(fall);
    try {
      await pruefeSprache(app, "en", fall.en);
      await pruefeSprache(app, "de", fall.de);
    } finally {
      await app.close();
    }
  });
}

test("get_agent_status nennt das Kundenportal als portalUrl in structuredContent und im Text", async () => {
  const app = await setup(FAELLE[0]);
  try {
    const mcp = await agentStatus(app.base, "en");
    assert.equal(mcp.structuredContent.portalUrl, KUNDENPORTAL, "portalUrl zeigt auf <PUBLIC_URL>/app#kundenportal");
    const text = mcp.content.map((teil) => teil.text).join("\n");
    assert.ok(text.includes(KUNDENPORTAL), `der Text von get_agent_status nennt das Kundenportal, Text:\n${text}`);
  } finally {
    await app.close();
  }
});

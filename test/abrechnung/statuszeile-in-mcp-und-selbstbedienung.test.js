import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { config } from "../../src/config.ts";
import { SESSION_COOKIE_NAME, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { captureToolHandlers } from "../gemeinsam/werkzeug-registrierung.js";
import { kontingentAus } from "../helpers/freie-minuten.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const SESSION_GEHEIMNIS = webLoginBasisKonfiguration("").auth.sessionSecret;
const SUB = "sub-statuszeile";
const TENANT = "t_sub-statuszeile";
const PUBLIC_URL = "https://test.local";
const NUMMER = "+4930123456";
const SEKUNDEN_PRO_MS = 1000;
const PERIODENANFANG = Date.UTC(2026, 0, 1) / SEKUNDEN_PRO_MS;
const PERIODENENDE = Date.UTC(2027, 0, 31) / SEKUNDEN_PRO_MS;
const VERBRAUCH_ZEITPUNKT = "2026-01-02T00:00:00.000Z";
const MINUTEN_JE_TARIF = kontingentAus({ MINUTEN_STARTER: "30", MINUTEN_PLUS: "50", MINUTEN_PRO: "120" });
const SITZUNG_TTL_S = 3600;
const WORKOS_BASIS = "https://api.workos.test";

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

const PLUS_ABO = {
  subscriptionId: "sub_statuszeile",
  planSlug: "plus",
  currentPeriodStart: PERIODENANFANG,
  currentPeriodEnd: PERIODENENDE,
  cancelAtPeriodEnd: false,
  zustand: "aktiv",
  endetAm: null,
};

const NUMMER_ANLEGEN_SQL = "INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ('num_statuszeile', $1, $2, 'telnyx', 'active')";

async function fuenfzehnMinutenVerbrauchen(store) {
  await store.recordUsageEventBestaetigt({
    tenantId: TENANT,
    kind: "voice_minute",
    quantity: 15,
    costCents: 0,
    occurredAt: VERBRAUCH_ZEITPUNKT,
  });
}

async function zehnMinutenDazubuchen(store) {
  const gekauftAm = new Date(VERBRAUCH_ZEITPUNKT);
  await store.minutenpaketAnlegen(TENANT, {
    rechnung: "in_statuszeile",
    auftrag: "7f3b0f52-6f0e-4a55-9d43-0a1f6b1d8c11",
    paket: "small",
    minuten: 10,
    preisCents: 599,
    sprache: "de",
    bestelltAt: gekauftAm,
    zustimmungWortlaut: "Zustimmung",
  });
  await store.minutenpaketGutschreiben(TENANT, "in_statuszeile", gekauftAm);
}

const NUR_DIESER_MANDANT = {
  requestTenant: () => TENANT,
  requireTenant: () => TENANT,
  tenantOwnsCall: () => true,
};

async function plusKundeMit15Von60Minuten({ store, db }) {
  await store.setTenantStripe(TENANT, { customerId: "cus_statuszeile", paymentMethodId: "pm_statuszeile" });
  await store.setTenantSubscription(TENANT, PLUS_ABO);
  await fuenfzehnMinutenVerbrauchen(store);
  await zehnMinutenDazubuchen(store);
  await db.query(NUMMER_ANLEGEN_SQL, [TENANT, NUMMER]);
}

async function hermesMit(t, { konto, aufbau = async () => {} }) {
  const { store, db, runner } = await makePgTestStore();
  await legeMandantAn(store, TENANT, { idpSubject: SUB });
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
  await accounts.setStatus(TENANT, konto);
  await aufbau({ store, db });
  const { id } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: SITZUNG_TTL_S });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  t.after(() => new Promise((fertig) => server.close(fertig)));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SESSION_GEHEIMNIS))}`,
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

async function statuszeilen(app, sprache) {
  const mcp = await agentStatus(app.base, sprache);
  const status = await selbstbedienung(app, "/api/self-service/billing/status", sprache);
  const zustand = await selbstbedienung(app, "/api/self-service/state", sprache);
  return {
    mcp: mcp.structuredContent.statusLine,
    mcpText: textVon(mcp).split("\n").find((zeile) => zeile === mcp.structuredContent.statusLine),
    aboStatus: status.statusLine,
    kundenbereich: zustand.statusLine,
  };
}

const textVon = (mcp) => mcp.content.map((teil) => teil.text).join("\n");

async function verlinkt(app) {
  const mcp = await agentStatus(app.base, "en");
  return { portalUrl: mcp.structuredContent.portalUrl, imText: textVon(mcp).match(/https?:\/\/\S+/g) };
}

test("Ein Plus-Kunde mit 50 Minuten im Tarif und 10 dazugebuchten hat 15 verbraucht: MCP und Selbstbedienung nennen denselben Satz mit 75 %, englisch und deutsch, und der Link führt zu „Dein Abo“", async (t) => {
  const app = await hermesMit(t, { konto: "active", aufbau: plusKundeMit15Von60Minuten });

  const en = "Active · Number +4930123456 · 75% of talk time left · Next: manage plan, card and invoices under “Your subscription” · Contact: kontakt@sundartha.com";
  assert.deepEqual(await statuszeilen(app, "en"), { mcp: en, mcpText: en, aboStatus: en, kundenbereich: en });
  const de = "Aktiv · Nummer +4930123456 · 75 % der Gesprächszeit übrig · Nächster Schritt: Tarif, Karte und Rechnungen unter „Dein Abo“ verwalten · Kontakt: kontakt@sundartha.com";
  assert.deepEqual(await statuszeilen(app, "de"), { mcp: de, mcpText: de, aboStatus: de, kundenbereich: de });
  assert.deepEqual(await verlinkt(app), { portalUrl: "https://test.local/app#kundenportal", imText: ["https://test.local/app#kundenportal"] });
});

test("Wer angemeldet ist und nie gekauft hat, liest „Kein Tarif“, und der Link führt zur öffentlichen Preisübersicht", async (t) => {
  const app = await hermesMit(t, { konto: "suspended" });

  const zeile = "Kein Tarif · Keine Nummer · Keine Minuten · Nächster Schritt: die Tarife auf der Hermes-Website ansehen · Kontakt: kontakt@sundartha.com";
  const status = await selbstbedienung(app, "/api/self-service/billing/status", "de");
  assert.deepEqual({ konto: status.status, zeile: status.statusLine }, { konto: "suspended", zeile });
  assert.equal((await agentStatus(app.base, "de")).structuredContent.statusLine, zeile);
  assert.deepEqual(await verlinkt(app), { portalUrl: "https://sundartha.com/#preise", imText: ["https://sundartha.com/#preise"] });
});

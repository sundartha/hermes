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
const DEIN_ABO = `${PUBLIC_URL}/app#kundenportal`;
const PREISUEBERSICHT = "https://sundartha.com/#preise";
const NUMMER = "+4930123456";
const SEKUNDEN_PRO_MS = 1000;
const PERIODENANFANG = Date.UTC(2026, 0, 1) / SEKUNDEN_PRO_MS;
const PERIODENENDE = Date.UTC(2027, 0, 31) / SEKUNDEN_PRO_MS;
const VERBRAUCH_ZEITPUNKT = "2026-01-02T00:00:00.000Z";
const BUSINESS_MINUTEN = 120;
const MINUTEN_JE_TARIF = kontingentAus({ MINUTEN_STARTER: "30", MINUTEN_PLUS: "50", MINUTEN_PRO: "120" });
const VERBRAUCHT_BEI_RESTMINUTEN_112 = 8;
const SITZUNG_TTL_S = 3600;
const WORKOS_BASIS = "https://api.workos.test";

const KONTAKT_EN = "Contact: kontakt@sundartha.com";
const KONTAKT_DE = "Kontakt: kontakt@sundartha.com";
const NAECHSTER_AKTIV_EN = "Next: manage plan, card and invoices under “Your subscription”";
const NAECHSTER_AKTIV_DE = "Nächster Schritt: Tarif, Karte und Rechnungen unter „Dein Abo“ verwalten";

const alsMuster = (text) => text.replaceAll(/[.+]/g, String.raw`\$&`);
const tarifeAnsehenEn = (anfang) =>
  new RegExp(`^${alsMuster(anfang)} · Next: (?=[^·]*\\bplans\\b)(?=[^·]*\\bwebsite\\b)(?![^·]*Your subscription)[^·]+ · ${alsMuster(KONTAKT_EN)}$`);
const tarifeAnsehenDe = (anfang) =>
  new RegExp(`^${alsMuster(anfang)} · Nächster Schritt: (?=[^·]*\\bTarife\\b)(?=[^·]*Website\\b)(?![^·]*Dein Abo)[^·]+ · ${alsMuster(KONTAKT_DE)}$`);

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
    fall: "aktiv, 10 von 50 Minuten im Tarif verbraucht",
    abo: { ...laufendesAbo("aktiv"), planSlug: "plus" },
    nummer: "active",
    verbraucht: 10,
    en: `Active · Number ${NUMMER} · 80% of talk time left · ${NAECHSTER_AKTIV_EN} · ${KONTAKT_EN}`,
    de: `Aktiv · Nummer ${NUMMER} · 80 % der Gesprächszeit übrig · ${NAECHSTER_AKTIV_DE} · ${KONTAKT_DE}`,
    link: DEIN_ABO,
  },
  {
    fall: "aktiv, 50 Minuten im Tarif und 10 dazugebucht, 15 verbraucht",
    abo: { ...laufendesAbo("aktiv"), planSlug: "plus" },
    nummer: "active",
    zehnMinutenDazugebucht: true,
    verbraucht: 15,
    en: `Active · Number ${NUMMER} · 75% of talk time left · ${NAECHSTER_AKTIV_EN} · ${KONTAKT_EN}`,
    de: `Aktiv · Nummer ${NUMMER} · 75 % der Gesprächszeit übrig · ${NAECHSTER_AKTIV_DE} · ${KONTAKT_DE}`,
    link: DEIN_ABO,
  },
  {
    fall: "aktiv mit 112 Restminuten",
    abo: laufendesAbo("aktiv"),
    nummer: "active",
    verbraucht: VERBRAUCHT_BEI_RESTMINUTEN_112,
    en: `Active · Number ${NUMMER} · 93% of talk time left · ${NAECHSTER_AKTIV_EN} · ${KONTAKT_EN}`,
    de: `Aktiv · Nummer ${NUMMER} · 93 % der Gesprächszeit übrig · ${NAECHSTER_AKTIV_DE} · ${KONTAKT_DE}`,
    link: DEIN_ABO,
  },
  {
    fall: "aktiv mit Restminuten 0",
    abo: laufendesAbo("aktiv"),
    nummer: "active",
    verbraucht: BUSINESS_MINUTEN,
    en: `Active · Number ${NUMMER} · 0% of talk time left · ${NAECHSTER_AKTIV_EN} · ${KONTAKT_EN}`,
    de: `Aktiv · Nummer ${NUMMER} · 0 % der Gesprächszeit übrig · ${NAECHSTER_AKTIV_DE} · ${KONTAKT_DE}`,
    link: DEIN_ABO,
  },
  {
    fall: "aktiv mit vorgemerkter Kündigung zum 2027-01-31",
    abo: laufendesAbo("aktiv", true),
    nummer: "active",
    verbraucht: VERBRAUCHT_BEI_RESTMINUTEN_112,
    en: `Active until 2027-01-31 · Number ${NUMMER} · 93% of talk time left · Next: you can withdraw the cancellation under “Your subscription” · ${KONTAKT_EN}`,
    de: `Aktiv bis 2027-01-31 · Nummer ${NUMMER} · 93 % der Gesprächszeit übrig · Nächster Schritt: Kündigung unter „Dein Abo“ zurücknehmen · ${KONTAKT_DE}`,
    link: DEIN_ABO,
  },
  {
    fall: "zahlung_offen",
    abo: laufendesAbo("zahlung_offen"),
    nummer: "active",
    verbraucht: VERBRAUCHT_BEI_RESTMINUTEN_112,
    en: `Payment due · Number ${NUMMER} · 93% of talk time left · Next: pay the open invoice under “Your subscription” · ${KONTAKT_EN}`,
    de: `Zahlung offen · Nummer ${NUMMER} · 93 % der Gesprächszeit übrig · Nächster Schritt: offene Rechnung unter „Dein Abo“ bezahlen · ${KONTAKT_DE}`,
    link: DEIN_ABO,
  },
  {
    fall: "beendet, Nummer freigegeben, Tarif und Periode noch in der Kopie",
    abo: laufendesAbo("beendet"),
    nummer: "released",
    verbraucht: VERBRAUCHT_BEI_RESTMINUTEN_112,
    en: tarifeAnsehenEn("Ended · No number · No minutes"),
    de: tarifeAnsehenDe("Beendet · Keine Nummer · Keine Minuten"),
    link: PREISUEBERSICHT,
  },
  {
    fall: "beendet, Nummer noch nicht freigegeben",
    abo: laufendesAbo("beendet"),
    nummer: "active",
    verbraucht: VERBRAUCHT_BEI_RESTMINUTEN_112,
    en: tarifeAnsehenEn(`Ended · Number ${NUMMER} · No minutes`),
    de: tarifeAnsehenDe(`Beendet · Nummer ${NUMMER} · Keine Minuten`),
    link: PREISUEBERSICHT,
  },
  {
    fall: "ohne_abo, keine Nummer",
    abo: { zustand: "ohne_abo" },
    nummer: null,
    verbraucht: 0,
    en: tarifeAnsehenEn("No plan · No number · No minutes"),
    de: tarifeAnsehenDe("Kein Tarif · Keine Nummer · Keine Minuten"),
    link: PREISUEBERSICHT,
  },
  {
    fall: "Zustand leer, keine Nummer, vom Betreiber freigeschaltet",
    abo: { zustand: null },
    nummer: null,
    verbraucht: 0,
    en: `Status being checked · No number · No minutes · Next: reload this page in a few minutes · ${KONTAKT_EN}`,
    de: `Zustand wird geprüft · Keine Nummer · Keine Minuten · Nächster Schritt: diese Seite in einigen Minuten neu laden · ${KONTAKT_DE}`,
    link: PREISUEBERSICHT,
  },
  {
    fall: "aktiv, Nummer wird eingerichtet",
    abo: laufendesAbo("aktiv"),
    nummer: "provisioning",
    verbraucht: VERBRAUCHT_BEI_RESTMINUTEN_112,
    en: `Active · Number being set up · 93% of talk time left · ${NAECHSTER_AKTIV_EN} · ${KONTAKT_EN}`,
    de: `Aktiv · Nummer wird eingerichtet · 93 % der Gesprächszeit übrig · ${NAECHSTER_AKTIV_DE} · ${KONTAKT_DE}`,
    link: DEIN_ABO,
  },
  {
    fall: "angemeldet, nie gekauft",
    konto: "suspended",
    stripeKunde: null,
    abo: { zustand: null },
    nummer: null,
    verbraucht: 0,
    en: tarifeAnsehenEn("No plan · No number · No minutes"),
    de: tarifeAnsehenDe("Kein Tarif · Keine Nummer · Keine Minuten"),
    link: PREISUEBERSICHT,
  },
  {
    fall: "Kasse geöffnet, nicht bezahlt",
    konto: "suspended",
    abo: { zustand: null },
    nummer: null,
    verbraucht: 0,
    en: tarifeAnsehenEn("No plan · No number · No minutes"),
    de: tarifeAnsehenDe("Kein Tarif · Keine Nummer · Keine Minuten"),
    link: PREISUEBERSICHT,
  },
  {
    fall: "beendet, Konto gesperrt",
    konto: "suspended",
    abo: laufendesAbo("beendet"),
    nummer: "released",
    verbraucht: 0,
    en: tarifeAnsehenEn("Ended · No number · No minutes"),
    de: tarifeAnsehenDe("Beendet · Keine Nummer · Keine Minuten"),
    link: PREISUEBERSICHT,
  },
  {
    fall: "gerade gekauft, Stand des Abos noch nicht abgeglichen",
    konto: "suspended",
    abo: { subscriptionId: "sub_statuszeile", zustand: null },
    nummer: null,
    verbraucht: 0,
    en: `Status being checked · No number · No minutes · Next: reload this page in a few minutes · ${KONTAKT_EN}`,
    de: `Zustand wird geprüft · Keine Nummer · Keine Minuten · Nächster Schritt: diese Seite in einigen Minuten neu laden · ${KONTAKT_DE}`,
    link: DEIN_ABO,
  },
  {
    fall: "zahlung_offen, Konto gesperrt",
    konto: "suspended",
    abo: laufendesAbo("zahlung_offen"),
    nummer: "active",
    verbraucht: VERBRAUCHT_BEI_RESTMINUTEN_112,
    en: `Payment due · Number ${NUMMER} · 93% of talk time left · Next: pay the open invoice under “Your subscription” · ${KONTAKT_EN}`,
    de: `Zahlung offen · Nummer ${NUMMER} · 93 % der Gesprächszeit übrig · Nächster Schritt: offene Rechnung unter „Dein Abo“ bezahlen · ${KONTAKT_DE}`,
    link: DEIN_ABO,
  },
];

const NUMMER_ANLEGEN_SQL = "INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ('num_statuszeile', $1, $2, 'telnyx', $3)";

async function bestandAnlegen(store, { abo, stripeKunde = "cus_statuszeile" }) {
  await legeMandantAn(store, TENANT, { idpSubject: SUB });
  if (stripeKunde) await store.setTenantStripe(TENANT, { customerId: stripeKunde, paymentMethodId: "pm_statuszeile" });
  await store.setTenantSubscription(TENANT, abo);
}

async function verbrauchBuchen(store, verbraucht) {
  if (!(verbraucht > 0)) return;
  await store.recordUsageEventBestaetigt({
    tenantId: TENANT,
    kind: "voice_minute",
    quantity: verbraucht,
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
  await accounts.setStatus(TENANT, fall.konto ?? "active");
  await verbrauchBuchen(store, fall.verbraucht);
  if (fall.zehnMinutenDazugebucht) await zehnMinutenDazubuchen(store);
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

function pruefeZeile(zeile, erwartet, stelle) {
  if (erwartet instanceof RegExp) assert.match(zeile, erwartet, stelle);
  else assert.equal(zeile, erwartet, stelle);
}

async function pruefeSprache(app, language, { [language]: erwartet, konto = "active" }) {
  const mcp = await agentStatus(app.base, language);
  const { statusLine } = mcp.structuredContent;
  pruefeZeile(statusLine, erwartet, `get_agent_status (${language}) liefert die Statuszeile in structuredContent`);
  const text = mcp.content.map((teil) => teil.text).join("\n");
  assert.ok(text.split("\n").includes(statusLine), `get_agent_status (${language}) nennt die Statuszeile als eigene Zeile im Text, Text:\n${text}`);
  const status = await selbstbedienung(app, "/api/self-service/billing/status", language);
  assert.equal(status.status, konto, "Testaufbau: das Konto hat den Status des Falls");
  assert.equal(status.statusLine, statusLine, `billing/status (${language}) liefert dieselbe Statuszeile wie MCP`);
  if (konto !== "active") return;
  const zustand = await selbstbedienung(app, "/api/self-service/state", language);
  assert.equal(zustand.statusLine, statusLine, `self-service/state (${language}) liefert dieselbe Statuszeile wie MCP`);
}

for (const fall of FAELLE) {
  test(`Statuszeile ${fall.fall}: gleicher Text in MCP und Selbstbedienung, englisch und deutsch`, async () => {
    const app = await setup(fall);
    try {
      await pruefeSprache(app, "en", fall);
      await pruefeSprache(app, "de", fall);
    } finally {
      await app.close();
    }
  });

  const ziel = fall.link === DEIN_ABO ? "„Dein Abo“ im Kundenbereich" : "die öffentliche Preisübersicht";
  test(`get_agent_status verlinkt bei „${fall.fall}“ ${ziel}`, async () => {
    const app = await setup(fall);
    try {
      const mcp = await agentStatus(app.base, "en");
      assert.equal(mcp.structuredContent.portalUrl, fall.link, "portalUrl in structuredContent");
      const text = mcp.content.map((teil) => teil.text).join("\n");
      assert.deepEqual(text.match(/https?:\/\/\S+/g), [fall.link], `der Text nennt genau diesen Link, Text:\n${text}`);
    } finally {
      await app.close();
    }
  });
}

import { after, test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import express from "express";
import { legeMandantAn, legeTerminAn, makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue, makeSelfServiceRoutes } from "../../src/kundenkonto/eingang.ts";
import { selfServicePatch } from "../../src/kundenkonto/self-service.ts";
import { greetingTemplatesFor } from "../../src/i18n/eingang.ts";
import { PERSONA_STYLE_IDS } from "../../src/i18n/locales.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { defaultSettings } from "../../src/store/eingang.js";
import { STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH } from "../gemeinsam/erfundene-geheimnisse.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const SECRET = "self-service-web-secret-0123456789";
const SITZUNG_S = 3600;
const STATE = "/api/self-service/state";
const SETTINGS = "/api/self-service/settings";
const KASSE = "/api/self-service/billing/checkout-session";

const billing = {
  createCustomer: async () => ({ customerId: "cus_b" }),
  listOpenCheckoutSessions: async () => [],
  expireCheckoutSession: async () => {},
  listCustomerSubscriptions: async () => [],
  createSubscriptionCheckoutSession: async () => ({ sessionId: "cs_b", clientSecret: "cs_b_secret_erfunden" }),
};

async function starteHermes() {
  const { store, db, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw: webAuth({ secret: SECRET, sessions, accounts }),
      webAuthPendingMw: webAuthAllowPending({ secret: SECRET, sessions, accounts }),
      audit: () => {},
      config: withConfigNamespaces({
        paymentEnabled: true,
        publicUrl: "https://test.local",
        sessionSecret: SECRET,
        stripePublishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
        stripeStarterPriceId: "price_starter",
        stripeNumberSetupPriceId: "price_einrichtung_rufnummer",
      }),
      billing,
      accounts,
      sessions,
      provision: async () => {},
    }),
  );
  const server = await new Promise((r) => {
    const sv = app.listen(0, "127.0.0.1", () => r(sv));
  });
  return { store, db, accounts, sessions, server, base: `http://127.0.0.1:${server.address().port}` };
}

const hermes = await starteHermes();

after(() => new Promise((zu) => hermes.server.close(zu)));

async function kundeMit(status, sub, felder = {}) {
  const { store, accounts, sessions } = hermes;
  const tenantId = `t_${sub}`;
  await legeMandantAn(store, tenantId, { status, idpSubject: sub, firstName: "Kunde", ownerName: "Kunde B", ...felder });
  await accounts.upsertOnFirstLogin({ sub, email: `${sub}@kunde.de` });
  await accounts.setStatus(tenantId, status);
  const { id } = await sessions.create({ sub, tenantId, ttlSeconds: SITZUNG_S });
  return { tenantId, cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}` };
}

async function anrufVon(tenantId) {
  const anruf = hermes.store.createCall({ direction: "inbound", from: "+49", to: "+49", tenantId });
  await hermes.store.persistCall(anruf.id);
  return anruf.id;
}

const einstellungenVon = async (tenantId) => (await hermes.store.kunde(tenantId)).settings;

async function anfrage(methode, pfad, { cookie, body } = {}) {
  const res = await request(methode, `${hermes.base}${pfad}`, { cookie, body });
  return { status: res.status, body: JSON.parse(res.body) };
}

for (const { fall, gesendet, bisher = {}, clean, rejected } of [
  { fall: "Name und Stil des Agenten sind frei", gesendet: { agentName: "Iris", agentStyle: "warm-persoenlich" }, clean: { agentName: "Iris", agentStyle: "warm-persoenlich" }, rejected: [] },
  { fall: "Kalender, Buchen und Zusammenfassungen stellt der Kunde nicht um", gesendet: { allowSummaries: false, allowCalendar: false, allowBooking: false }, clean: {}, rejected: ["allowSummaries", "allowCalendar", "allowBooking"] },
  { fall: "Vor- und Nachname bleiben, der Stil im selben Aufruf gilt", gesendet: { ownerName: "Hacker", firstName: "Hacker", agentStyle: "warm-persoenlich" }, clean: { agentStyle: "warm-persoenlich" }, rejected: ["ownerName", "firstName"] },
  { fall: "Bankdaten freigeben geht nicht", gesendet: { allowBankData: true }, bisher: { allowBankData: false }, clean: {}, rejected: ["allowBankData"] },
  { fall: "Bankdaten sperren geht", gesendet: { allowBankData: false }, bisher: { allowBankData: true }, clean: { allowBankData: false }, rejected: [] },
  { fall: "persönliche Daten freigeben geht nicht", gesendet: { allowPersonalData: true }, bisher: { allowPersonalData: false }, clean: {}, rejected: ["allowPersonalData"] },
  { fall: "persönliche Daten sperren geht", gesendet: { allowPersonalData: false }, bisher: { allowPersonalData: true }, clean: { allowPersonalData: false }, rejected: [] },
  { fall: "eine eigene Begrüßung geht nicht", gesendet: { greeting: "Hallo ich bin boese {owner}" }, clean: {}, rejected: ["greeting"] },
  { fall: "eine deutsche Vorlage als Begrüßung geht", gesendet: { greeting: greetingTemplatesFor("de")[1] }, clean: { greeting: greetingTemplatesFor("de")[1] }, rejected: [] },
  { fall: "die Offenlegung der KI lässt sich nicht abschalten oder leeren", gesendet: { disclosure: "", allowDisclosureOff: true }, clean: {}, rejected: ["disclosure", "allowDisclosureOff"] },
]) {
  test(`Was ein Kunde an seinen Einstellungen ändern darf: ${fall}`, () => {
    assert.deepEqual(selfServicePatch(gesendet, bisher), { clean, rejected });
  });
}

test("(a) Lese-Sicht: B sieht nur eigene Anrufe und Termine, nie den streamToken, und die Seite ist englisch, auch mit Land FR", async () => {
  const b = await kundeMit("active", "sub-lesen", { country: "FR" });
  await anrufVon(BOOTSTRAP_TENANT_ID);
  const eigenerAnruf = await anrufVon(b.tenantId);
  await legeTerminAn(hermes.db, { tenantId: b.tenantId, title: "B-Termin", start: "2030-02-01T10:00:00.000Z", end: "2030-02-01T11:00:00.000Z" });

  const { status, body } = await anfrage("GET", STATE, b);

  assert.equal(status, 200);
  assert.deepEqual(body.calls.map((c) => c.id), [eigenerAnruf], "nur der eigene Anruf");
  assert.equal("streamToken" in body.calls[0], false);
  assert.deepEqual(body.calendar.map((e) => e.title), ["B-Termin"], "nur der eigene Termin");
  assert.equal(body.language, "en", "das Land bestimmt die Sprache nicht");
  assert.deepEqual(body.greetingTemplates, greetingTemplatesFor("en"));
});

test("Nennt ein Kunde beim Öffnen seines Bereichs einen anderen Kunden in der Adresse, sieht er trotzdem nur seine eigenen Anrufe und Einstellungen", async () => {
  const angreifer = await kundeMit("active", "sub-liest-fremd", { settings: { agentName: "Mia" } });
  const anderer = await kundeMit("active", "sub-wird-nicht-gezeigt", { settings: { agentName: "Iris" } });
  const eigenerAnruf = await anrufVon(angreifer.tenantId);
  await anrufVon(anderer.tenantId);

  const { status, body } = await anfrage("GET", `${STATE}?tenantId=${anderer.tenantId}`, angreifer);

  assert.equal(status, 200);
  assert.deepEqual(body.calls.map((c) => c.id), [eigenerAnruf], "nur der eigene Anruf");
  assert.equal(body.settings.agentName, "Mia", "der eigene Agentenname");
  assert.equal(body.accountEmail, "sub-liest-fremd@kunde.de", "die eigene E-Mail");
});

test("(b) Einstellungen: B wählt Namen und Stil aus dem Katalog, sieht sie danach und setzt den Stil wieder zurück; der Betreiber behält seine", async () => {
  const b = await kundeMit("active", "sub-schreiben");

  const gespeichert = await anfrage("POST", SETTINGS, { ...b, body: { agentName: "B-Agent", agentStyle: PERSONA_STYLE_IDS[0] } });

  assert.equal(gespeichert.status, 200);
  const { body } = await anfrage("GET", STATE, b);
  assert.deepEqual(body.personaStyleIds, PERSONA_STYLE_IDS, "die Auswahl nennt alle Stile");
  assert.equal(body.settings.agentName, "B-Agent");
  assert.equal(body.settings.agentStyle, PERSONA_STYLE_IDS[0]);
  assert.equal((await einstellungenVon(BOOTSTRAP_TENANT_ID)).agentName, defaultSettings().agentName);

  assert.equal((await anfrage("POST", SETTINGS, { ...b, body: { agentStyle: null } })).status, 200);
  assert.equal((await einstellungenVon(b.tenantId)).agentStyle, null, "null setzt auf den Standard zurueck");
});

test("Nennt ein Kunde beim Speichern einen anderen Kunden in Adresse und Inhalt, ändern sich nur seine eigenen Einstellungen", async () => {
  const angreifer = await kundeMit("active", "sub-fremde-kennung");
  const anderer = await kundeMit("active", "sub-bleibt-gleich", { settings: { agentName: "Iris" } });

  const { status } = await anfrage("POST", `${SETTINGS}?tenantId=${anderer.tenantId}`, {
    ...angreifer,
    body: { tenantId: anderer.tenantId, agentName: "Boese" },
  });

  assert.equal(status, 200);
  assert.equal((await einstellungenVon(anderer.tenantId)).agentName, "Iris", "der andere Kunde behält seinen Agentennamen");
  assert.equal((await einstellungenVon(angreifer.tenantId)).agentName, "Boese", "gespeichert wird beim angemeldeten Kunden");
});

for (const [methode, pfad] of [
  ["GET", STATE],
  ["GET", "/api/self-service/billing/return?session_id=cs_b"],
]) {
  test(`(f1, g5) Ohne Anmeldung antwortet ${methode} ${pfad} mit 401 und ohne Daten`, async () => {
    assert.deepEqual(await anfrage(methode, pfad), { status: 401, body: { error: "unauthorized" } });
  });
}

test("(f2, f3) Ein gesperrter Kunde bekommt beim Lesen und beim Speichern 403, ohne Daten und ohne dass etwas gespeichert wird", async () => {
  const gesperrt = await kundeMit("suspended", "sub-gesperrt");

  assert.deepEqual(await anfrage("GET", STATE, gesperrt), { status: 403, body: { error: "forbidden" } });
  assert.deepEqual(await anfrage("POST", SETTINGS, { ...gesperrt, body: { agentName: "Boese" } }), { status: 403, body: { error: "forbidden" } });

  assert.equal((await einstellungenVon(gesperrt.tenantId)).agentName, defaultSettings().agentName);
});

test("(g2) Kasse oeffnen liefert die Stripe-Sitzung, und Hermes merkt sich die Kundennummer bei Stripe", async () => {
  const b = await kundeMit("active", "sub-kasse");

  const { status, body } = await anfrage("POST", KASSE, { ...b, body: { plan: "starter" } });

  assert.equal(status, 200);
  assert.equal(body.kasse, "cs_b");
  const { stripe } = await hermes.store.aboGelesen(b.tenantId);
  assert.equal(stripe.customerId, "cus_b");
});

test("(g6) Ein geschlossener Kunde bekommt an der Kasse 403", async () => {
  const geschlossen = await kundeMit("closed", "sub-geschlossen");
  assert.equal((await anfrage("POST", KASSE, { ...geschlossen, body: { plan: "starter" } })).status, 403);
});

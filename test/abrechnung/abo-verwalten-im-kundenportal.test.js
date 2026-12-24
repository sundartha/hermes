import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore } from "../pg-helpers.js";
import { config } from "../../src/config.ts";
import { SESSION_COOKIE_NAME, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { makeStripeStub } from "../helpers.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import { STRIPE_GRUNDUMGEBUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const SESSION_GEHEIMNIS = webLoginBasisKonfiguration("").auth.sessionSecret;
const SUB = "sub-kundenportal";
const TENANT = "t_sub-kundenportal";
const CUSTOMER = "cus_kundenportal";
const ABO = "sub_kundenportal";
const PUBLIC_URL = "https://test.local";
const RUECKWEG = `${PUBLIC_URL}/app#abrechnung`;
const PORTAL_URL = "https://billing.stripe.test/p/session/test_portal";
const PORTAL_PFAD = "/v1/billing_portal/sessions";
const ABO_PFAD = "/v1/subscriptions";
const POSTEN = "si_kundenportal";
const STARTER_PREIS = "price_starter_kundenportal";
const PRO_PREIS = "price_pro_kundenportal";
const PERIODENENDE = 1893456000;
const SCHREIBEN_MIT_KEY_FRIST_MS = 15_000;
const KONTO_STATUS = Object.freeze({ aktiv: "active", zahlung_offen: "active", beendet: "suspended", ohne_abo: "active" });

const withStripeStub = makeStripeStub(config, STRIPE_GRUNDUMGEBUNG_SCHLUESSEL);

const okJson = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
const fehlerJson = (status, body) => ({
  ok: false,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

function stripeAttrappe(antwort = () => okJson({ id: "bps_1", url: PORTAL_URL, customer: CUSTOMER })) {
  const aufrufe = [];
  const fetchAttrappe = async (url, opts = {}) => {
    aufrufe.push({ pfad: new URL(String(url)).pathname, methode: opts.method, felder: new URLSearchParams(String(opts.body ?? "")) });
    return antwort(url, opts);
  };
  return { aufrufe, fetchAttrappe };
}

const SITZUNG_TTL_S = 3600;
const WORKOS_BASIS = "https://api.workos.test";

function konfiguration(publicUrl) {
  const basis = webLoginBasisKonfiguration(WORKOS_BASIS);
  return {
    ...config,
    tenancy: { ...config.tenancy, selfServiceEnabled: true, multiTenant: true },
    auth: { ...config.auth, ...basis.auth, workosManagementApiKey: "" },
    server: { ...config.server, publicUrl, webDistDir: "" },
    billing: { ...config.billing, paymentEnabled: true, stripeStarterPriceId: STARTER_PREIS, stripeBusinessPriceId: PRO_PREIS },
    safety: { ...config.safety, ...basis.safety },
  };
}

function abo(zustand, cancelAtPeriodEnd, subscriptionId) {
  if (zustand === "ohne_abo") return { zustand };
  return {
    subscriptionId,
    planSlug: "starter",
    currentPeriodEnd: PERIODENENDE,
    cancelAtPeriodEnd,
    zustand,
    endetAm: cancelAtPeriodEnd ? PERIODENENDE : null,
  };
}

async function anmelden(runner, kontoStatus) {
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  await accounts.upsertOnFirstLogin({ sub: SUB, email: "portal@kunde.de" });
  await accounts.setStatus(TENANT, kontoStatus);
  const { id } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: SITZUNG_TTL_S });
  return { accounts, cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SESSION_GEHEIMNIS))}` };
}

async function setup({ customerId = CUSTOMER, zustand = "aktiv", cancelAtPeriodEnd = false, subscriptionId = ABO, publicUrl = PUBLIC_URL } = {}) {
  const { store, runner } = await makePgTestStore();
  store.load().tenants.push({ id: TENANT, status: "active", idpSubject: SUB });
  store.save();
  await store.drainFlushes();
  await store.setTenantStripe(TENANT, { customerId, paymentMethodId: "pm_kundenportal" });
  await store.setTenantSubscription(TENANT, abo(zustand, cancelAtPeriodEnd, subscriptionId));
  const app = express();
  app.use(express.json());
  await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: konfiguration(publicUrl),
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    zeitplan: { plane: async () => {} },
  });
  const { accounts, cookie } = await anmelden(runner, KONTO_STATUS[zustand]);
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    accounts,
    cookie,
    close: () => new Promise((fertig) => server.close(fertig)),
  };
}

async function mitApp(optionen, stripe, fn) {
  const app = await setup(optionen);
  try {
    await withStripeStub(stripe.fetchAttrappe, () => fn(app));
  } finally {
    await app.close();
  }
}

const OHNE_COOKIE = null;

const portal = (app, abfrage = "", cookie = app.cookie) =>
  request("GET", `${app.base}/api/self-service/billing/portal${abfrage}`, { cookie });

const portalAufrufe = (stripe) => stripe.aufrufe.filter((aufruf) => aufruf.pfad === PORTAL_PFAD);

for (const zustand of ["aktiv", "zahlung_offen", "beendet"]) {
  test(`Kundenportal im Zustand ${zustand}: 303 auf die Stripe-Sitzung, genau ein Aufruf mit Kunde und Rückweg`, async () => {
    const stripe = stripeAttrappe();
    await mitApp({ zustand }, stripe, async (app) => {
      const res = await portal(app);
      assert.equal(res.status, 303, `Zustand ${zustand}: die Portal-Route leitet mit 303 in die Stripe-Sitzung weiter`);
      assert.equal(res.location, PORTAL_URL);
      assert.equal(stripe.aufrufe.length, 1, "Stripe bekommt genau einen Aufruf");
      const [aufruf] = portalAufrufe(stripe);
      assert.equal(aufruf.methode, "POST");
      assert.equal(aufruf.felder.get("customer"), CUSTOMER);
      assert.equal(aufruf.felder.get("return_url"), RUECKWEG);
      assert.equal(aufruf.felder.get("flow_data[type]"), null, "ohne ziel=kuendigen kein flow_data");
      assert.doesNotMatch(res.body, new RegExp(`${CUSTOMER}|${STRIPE_GRUNDUMGEBUNG_SCHLUESSEL}`));
    });
  });
}

test("Kundenportal: PUBLIC_URL mit Schrägstrich am Ende ergibt den Rückweg ohne doppelten Schrägstrich", async () => {
  const stripe = stripeAttrappe();
  await mitApp({ publicUrl: `${PUBLIC_URL}/` }, stripe, async (app) => {
    const res = await portal(app);
    assert.equal(res.status, 303, "die Portal-Route leitet mit 303 weiter");
    assert.equal(portalAufrufe(stripe)[0].felder.get("return_url"), RUECKWEG);
  });
});

for (const zustand of ["aktiv", "zahlung_offen"]) {
  test(`Kündigungs-Direktlink im Zustand ${zustand}: flow_data mit subscription_cancel für das Abo der Kopie`, async () => {
    const stripe = stripeAttrappe();
    await mitApp({ zustand }, stripe, async (app) => {
      const res = await portal(app, "?ziel=kuendigen");
      assert.equal(res.status, 303, "der Direktlink leitet mit 303 weiter");
      assert.equal(res.location, PORTAL_URL);
      const aufrufe = portalAufrufe(stripe);
      assert.equal(aufrufe.length, 1, "genau ein Aufruf an das Kundenportal");
      assert.equal(aufrufe[0].felder.get("customer"), CUSTOMER);
      assert.equal(aufrufe[0].felder.get("return_url"), RUECKWEG);
      assert.equal(aufrufe[0].felder.get("flow_data[type]"), "subscription_cancel");
      assert.equal(aufrufe[0].felder.get("flow_data[subscription_cancel][subscription]"), ABO);
    });
  });
}

const OHNE_KUENDIGUNGSFLUSS = [
  { fall: "Zustand beendet", optionen: { zustand: "beendet" } },
  { fall: "Zustand ohne_abo", optionen: { zustand: "ohne_abo" } },
  { fall: "Kündigung schon vorgemerkt", optionen: { zustand: "aktiv", cancelAtPeriodEnd: true } },
];

for (const { fall, optionen } of OHNE_KUENDIGUNGSFLUSS) {
  test(`Kündigungs-Direktlink bei ${fall}: normales Portal ohne flow_data`, async () => {
    const stripe = stripeAttrappe();
    await mitApp(optionen, stripe, async (app) => {
      const res = await portal(app, "?ziel=kuendigen");
      assert.equal(res.status, 303, `${fall}: der Direktlink führt ins normale Portal`);
      const aufrufe = portalAufrufe(stripe);
      assert.equal(aufrufe.length, 1);
      assert.equal(aufrufe[0].felder.get("customer"), CUSTOMER);
      const feldnamen = [...aufrufe[0].felder.keys()];
      assert.equal(feldnamen.some((name) => name.startsWith("flow_data")), false);
    });
  });
}

test("Kundenportal ohne Stripe-Kunden: 409 no_customer und kein Stripe-Aufruf", async () => {
  const stripe = stripeAttrappe();
  await mitApp({ customerId: null }, stripe, async (app) => {
    const res = await portal(app);
    assert.equal(res.status, 409, "ohne Stripe-Kunde antwortet die Portal-Route 409");
    assert.deepEqual(JSON.parse(res.body), { error: "no_customer" });
    assert.equal(stripe.aufrufe.length, 0);
  });
});

test("Tarif wählen mit laufendem Abo, aber ohne Stripe-Kunden: 409 no_customer und kein Stripe-Aufruf", async () => {
  const stripe = stripeAttrappe();
  await mitApp({ customerId: null }, stripe, async (app) => {
    const res = await request("POST", `${app.base}/api/self-service/billing/setup-checkout`, {
      cookie: app.cookie,
      origin: app.base,
      body: { plan: "starter" },
    });
    assert.equal(res.status, 409, "ohne Stripe-Kunde antwortet die Checkout-Route 409");
    assert.deepEqual(JSON.parse(res.body), { error: "no_customer" });
    assert.equal(stripe.aufrufe.length, 0);
  });
});

test("Kundenportal: Stripe antwortet mit Fehler -> 502 billing_unavailable ohne Rohantwort", async () => {
  const stripe = stripeAttrappe(() => fehlerJson(500, { error: { message: `kaputt ${CUSTOMER}` } }));
  await mitApp({}, stripe, async (app) => {
    const res = await portal(app);
    assert.equal(res.status, 502, "ein Stripe-Fehler wird zu 502");
    assert.deepEqual(JSON.parse(res.body), { error: "billing_unavailable" });
    assert.equal(portalAufrufe(stripe).length, 1);
  });
});

test("Kundenportal: Stripe antwortet nicht in der Frist -> 502 billing_unavailable", async () => {
  const stripe = stripeAttrappe(antwortetNie);
  await mitApp({}, stripe, async (app) => {
    let res;
    const fristen = await mitKurzerFrist(async () => {
      res = await portal(app);
    });
    assert.equal(res.status, 502, "eine schweigende Stripe-Antwort wird nach der Frist zu 502");
    assert.deepEqual(JSON.parse(res.body), { error: "billing_unavailable" });
    assert.ok(fristen.includes(SCHREIBEN_MIT_KEY_FRIST_MS), `Frist ${SCHREIBEN_MIT_KEY_FRIST_MS} ms erwartet, gesetzt: ${fristen}`);
  });
});

test("Kundenportal ohne Sitzung: 401 und kein Stripe-Aufruf", async () => {
  const stripe = stripeAttrappe();
  await mitApp({}, stripe, async (app) => {
    const res = await portal(app, "", OHNE_COOKIE);
    assert.equal(res.status, 401, "ohne Sitzung ist die Portal-Route gesperrt");
    assert.equal(stripe.aufrufe.length, 0);
  });
});

test("Kundenportal: unbekanntes ziel wird abgelehnt, kein Stripe-Aufruf", async () => {
  const stripe = stripeAttrappe();
  await mitApp({}, stripe, async (app) => {
    const res = await portal(app, "?ziel=fremd");
    assert.equal(res.status, 400, "nur ziel=kuendigen und ziel=pro sind erlaubt");
    assert.equal(stripe.aufrufe.length, 0);
  });
});

test("Kündigungs-Direktlink: genau ein Stripe-Aufruf und kein Rückweg nach Abschluss", async () => {
  const stripe = stripeAttrappe();
  await mitApp({}, stripe, async (app) => {
    const res = await portal(app, "?ziel=kuendigen");
    assert.equal(res.status, 303);
    assert.equal(stripe.aufrufe.length, 1, "die Kündigung liest vorher nichts bei Stripe");
    const { felder } = stripe.aufrufe[0];
    const feldnamen = [...felder.keys()].sort();
    assert.deepEqual(feldnamen, ["customer", "flow_data[subscription_cancel][subscription]", "flow_data[type]", "return_url"]);
  });
});

const posten = (preis, id = POSTEN) => ({ id, object: "subscription_item", quantity: 1, price: { id: preis } });

const stripeAbo = ({ preise = [posten(STARTER_PREIS)], ...felder } = {}) => ({
  id: ABO,
  object: "subscription",
  customer: CUSTOMER,
  status: "active",
  cancel_at_period_end: false,
  cancel_at: null,
  items: { object: "list", data: preise },
  ...felder,
});

const aboListe = (abos) => okJson({ object: "list", data: abos, has_more: false });
const portalSitzung = () => okJson({ id: "bps_1", url: PORTAL_URL, customer: CUSTOMER });

function stripeMitAbos(abos, { lesen = () => aboListe(abos), anlegen = portalSitzung } = {}) {
  return stripeAttrappe((url) => (new URL(String(url)).pathname === ABO_PFAD ? lesen() : anlegen()));
}

function nurPortalSitzungAngelegt(stripe) {
  const schreibend = stripe.aufrufe.filter((aufruf) => aufruf.methode !== "GET").map((aufruf) => aufruf.pfad);
  assert.deepEqual(schreibend, [PORTAL_PFAD], "Stripe legt nur eine Portal-Sitzung an, nie ein zweites Abo");
}

function pruefeBestaetigungsseite(res, stripe) {
  assert.equal(res.status, 303, "der Klick auf „Auf Pro wechseln“ leitet mit 303 zu Stripe weiter");
  assert.equal(res.location, PORTAL_URL);
  nurPortalSitzungAngelegt(stripe);
  const { felder } = portalAufrufe(stripe)[0];
  const wechsel = "flow_data[subscription_update_confirm]";
  const erwartet = {
    customer: CUSTOMER,
    return_url: RUECKWEG,
    "flow_data[type]": "subscription_update_confirm",
    [`${wechsel}[subscription]`]: ABO,
    [`${wechsel}[items][0][id]`]: POSTEN,
    [`${wechsel}[items][0][quantity]`]: "1",
    [`${wechsel}[items][0][price]`]: PRO_PREIS,
    "flow_data[after_completion][type]": "redirect",
    "flow_data[after_completion][redirect][return_url]": RUECKWEG,
  };
  for (const [feld, wert] of Object.entries(erwartet)) assert.equal(felder.get(feld), wert, `Stripe-Feld ${feld}`);
}

const DIREKT_ZU_PRO = [
  { fall: "laufendes Starter-Abo", abos: [stripeAbo()] },
  {
    fall: "laufendes Starter-Abo neben einem früher beendeten Abo",
    abos: [stripeAbo({ id: "sub_frueher", status: "canceled", preise: [posten(STARTER_PREIS, "si_frueher")] }), stripeAbo()],
  },
  {
    fall: "Kündigung bei Stripe zurückgenommen, Kopie kennt sie noch",
    abos: [stripeAbo()],
    optionen: { cancelAtPeriodEnd: true },
  },
];

for (const { fall, abos, optionen = {} } of DIREKT_ZU_PRO) {
  test(`Auf Pro wechseln, ${fall}: Stripe-Bestätigungsseite für genau dieses Abo, kein zweites Abo`, async () => {
    const stripe = stripeMitAbos(abos);
    await mitApp(optionen, stripe, async (app) => {
      pruefeBestaetigungsseite(await portal(app, "?ziel=pro"), stripe);
    });
  });
}

const KEIN_DIREKTER_WECHSEL = [
  { fall: "Stripe meldet schon Pro, Kopie sagt noch Starter", abos: [stripeAbo({ preise: [posten(PRO_PREIS)] })] },
  { fall: "Zahlung offen", abos: [stripeAbo({ status: "past_due" })] },
  { fall: "Kündigung zum Periodenende vorgemerkt", abos: [stripeAbo({ cancel_at_period_end: true })] },
  { fall: "Kündigung zu festem Datum vorgemerkt", abos: [stripeAbo({ cancel_at: PERIODENENDE })] },
  { fall: "Abo beendet", abos: [stripeAbo({ status: "canceled" })] },
  { fall: "kein Abo bei Stripe", abos: [] },
  {
    fall: "zwei laufende Abos",
    abos: [stripeAbo(), stripeAbo({ id: "sub_zweites", preise: [posten(STARTER_PREIS, "si_zweites")] })],
  },
  {
    fall: "Abo mit zwei Posten",
    abos: [stripeAbo({ preise: [posten(STARTER_PREIS), posten("price_zusatz", "si_zusatz")] })],
  },
];

for (const { fall, abos } of KEIN_DIREKTER_WECHSEL) {
  test(`Auf Pro wechseln, ${fall}: normales Portal ohne flow_data, kein zweites Abo`, async () => {
    const stripe = stripeMitAbos(abos);
    await mitApp({}, stripe, async (app) => {
      const res = await portal(app, "?ziel=pro");
      assert.equal(res.status, 303, `${fall}: der Link führt ins normale Portal`);
      assert.equal(res.location, PORTAL_URL);
      nurPortalSitzungAngelegt(stripe);
      const { felder } = portalAufrufe(stripe)[0];
      assert.equal(felder.get("customer"), CUSTOMER);
      assert.equal(felder.get("return_url"), RUECKWEG);
      assert.deepEqual([...felder.keys()].filter((name) => name.startsWith("flow_data")), []);
    });
  });
}

test("Auf Pro wechseln ohne Stripe-Kunden: 409 no_customer und kein Stripe-Aufruf", async () => {
  const stripe = stripeMitAbos([]);
  await mitApp({ customerId: null }, stripe, async (app) => {
    const res = await portal(app, "?ziel=pro");
    assert.equal(res.status, 409, "ohne Stripe-Kunde antwortet die Portal-Route 409");
    assert.deepEqual(JSON.parse(res.body), { error: "no_customer" });
    assert.equal(stripe.aufrufe.length, 0);
  });
});

const stripeKaputt = () => fehlerJson(500, { error: { message: `kaputt ${CUSTOMER}` } });

const STRIPE_FEHLER_BEIM_WECHSEL = [
  { fall: "Lesen der Abos scheitert", stoerung: { lesen: stripeKaputt }, portalSitzungen: 0 },
  { fall: "Anlegen der Sitzung scheitert", stoerung: { anlegen: stripeKaputt }, portalSitzungen: 1 },
];

for (const { fall, stoerung, portalSitzungen } of STRIPE_FEHLER_BEIM_WECHSEL) {
  test(`Auf Pro wechseln, ${fall}: 502 billing_unavailable ohne Rohantwort`, async () => {
    const stripe = stripeMitAbos([stripeAbo()], stoerung);
    await mitApp({}, stripe, async (app) => {
      const res = await portal(app, "?ziel=pro");
      assert.equal(res.status, 502, `${fall}: wird zu 502`);
      assert.deepEqual(JSON.parse(res.body), { error: "billing_unavailable" });
      assert.equal(portalAufrufe(stripe).length, portalSitzungen, "Versuche, eine Portal-Sitzung anzulegen");
    });
  });
}

test("Auf Pro wechseln ohne Sitzung: 401 und kein Stripe-Aufruf", async () => {
  const stripe = stripeMitAbos([stripeAbo()]);
  await mitApp({}, stripe, async (app) => {
    const res = await portal(app, "?ziel=pro", OHNE_COOKIE);
    assert.equal(res.status, 401, "ohne Sitzung ist die Portal-Route gesperrt");
    assert.equal(stripe.aufrufe.length, 0);
  });
});

for (const zustand of ["aktiv", "zahlung_offen", "beendet", "ohne_abo"]) {
  test(`Selbstbedienungszustand liefert subscription.zustand ${zustand}`, async () => {
    const stripe = stripeAttrappe();
    await mitApp({ zustand }, stripe, async (app) => {
      await app.accounts.setStatus(TENANT, "active");
      const res = await request("GET", `${app.base}/api/self-service/state`, { cookie: app.cookie });
      assert.equal(res.status, 200);
      assert.equal(JSON.parse(res.body).subscription.zustand, zustand, "der Zustand der Kopie steht in subscription.zustand");
    });
  });
}

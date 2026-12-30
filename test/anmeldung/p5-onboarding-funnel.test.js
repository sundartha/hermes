import { test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import express from "express";
import { makePgTestStore } from "../pg-helpers.js";
import {
  webAuth,
  webAuthAllowPending,
  makeAccounts,
  makeSessions,
  signValue,
  SESSION_COOKIE_NAME,
} from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import { KUNDENZUSTAND } from "../../src/begriffe/abrechnung.ts";
import { KYC_OUTBOUND_MIN } from "../../src/begriffe/mandant.ts";
import { STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH } from "../gemeinsam/erfundene-geheimnisse.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { stripeAboFuer } from "../helpers/abo-ueber-abgleich.js";
import { fuehrtAuf, mitTarif, ZIEL } from "../helpers/rueckkehr-ziel.js";

const SECRET = "p5-onboarding-secret-0123456789";
const SUB = "sub-p5";
const TENANT = "t_sub-p5";
const EINRICHTUNG_RUFNUMMER_CENT = 200;
const CONFIG = {
  paymentEnabled: true,
  minutenJeTarif: KONTINGENT_JE_TARIF,
  publicUrl: "https://test.local",
  sessionSecret: SECRET,
  stripePublishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  stripeStarterPriceId: "price_starter",
  stripeBusinessPriceId: "price_business",
  stripeNumberSetupPriceId: "price_einrichtung_rufnummer",
  paymentCurrency: "eur",
};

function fakeBilling(checkoutSessions) {
  const angelegt = [];
  return {
    angelegt,
    listCustomerSubscriptions: async () => angelegt,
    retrievePaymentMethodType: async () => "card",
    listOpenCheckoutSessions: async () => [],
    expireCheckoutSession: async () => {},
    createSubscriptionCheckoutSession: async (params) => {
      checkoutSessions.push(params);
      return { sessionId: "cs_p5", clientSecret: "cs_p5_secret_erfunden" };
    },
  };
}

const cookieFor = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}`;

async function setup({ card = true, configOverride = {} } = {}) {
  const { store, db } = await makePgTestStore();
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);

  await accounts.upsertOnFirstLogin({ sub: SUB, email: "p5@kunde.de" });
  if (card) await store.setTenantStripe(TENANT, { customerId: "cus_p5", paymentMethodId: "pm_p5" });
  const { id: sessionId } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: 3600 });

  const webAuthMw = webAuth({ secret: SECRET, sessions, accounts });
  const webAuthPendingMw = webAuthAllowPending({ secret: SECRET, sessions, accounts });
  const provisionSpy = [];
  const checkoutSessions = [];
  const billing = fakeBilling(checkoutSessions);
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw,
      webAuthPendingMw,
      audit: () => {},
      config: withConfigNamespaces({ ...CONFIG, ...configOverride }),
      billing,
      accounts,
      sessions,
      provision: async (t) => {
        provisionSpy.push(t);
        return { ok: true, wert: { reason: "queued" } };
      },
    }),
  );
  const server = await new Promise((r) => {
    const sv = app.listen(0, "127.0.0.1", () => r(sv));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    store,
    accounts,
    provisionSpy,
    checkoutSessions,
    stripeAbos: billing.angelegt,
    cookie: cookieFor(sessionId),
    close: () => new Promise((r) => server.close(r)),
  };
}

function bezahltUndZurueck(s, plan) {
  s.stripeAbos.push(stripeAboFuer({ config: { billing: CONFIG }, planSlug: plan, aboKennung: "sub_new", kunde: "cus_p5" }));
  return request("GET", `${s.base}/api/self-service/billing/return?session_id=cs_p5&plan=${plan}`, { cookie: s.cookie });
}

test("(1) suspended + Karte -> Rueckkehr von der Bezahlseite aktiviert voll: active + kyc=card + provision 1x", async () => {
  const s = await setup();
  try {
    const res = await bezahltUndZurueck(s, "starter");
    assert.equal(res.status, 302);
    fuehrtAuf(res.location, mitTarif(ZIEL.FERTIG, "starter"), "das Abo ist aktiv");
    const acct = await s.accounts.resolve(SUB);
    assert.equal(acct.status, "active", "PG-Account ueber accounts.setStatus aktiviert");
    assert.equal((await s.store.aboGelesen(TENANT)).felder.kycLevel, "card", "KYC auf CARD gehoben");
    assert.deepEqual(s.provisionSpy, [TENANT], "Provisioning genau 1x");
    assert.equal(
      await s.store.tenantActiveSubscriber(TENANT, KYC_OUTBOUND_MIN),
      true,
      "aktiver, KYC-verifizierter Subscriber",
    );
  } finally {
    await s.close();
  }
});

test("(2) suspended -> GET /state 403 (kein Daten-Leak: kein calls/settings)", async () => {
  const s = await setup();
  try {
    const res = await request("GET", `${s.base}/api/self-service/state`, { cookie: s.cookie });
    assert.equal(res.status, 403);
    const body = JSON.parse(res.body);
    assert.equal("calls" in body, false, "kein calls-Leak");
    assert.equal("settings" in body, false, "kein settings-Leak");
  } finally {
    await s.close();
  }
});

test("(4) suspended -> die Kasse oeffnet mit Zahlungsfeldern (nicht 403)", async () => {
  const s = await setup();
  try {
    const res = await request("POST", `${s.base}/api/self-service/billing/checkout-session`, {
      cookie: s.cookie,
      body: { plan: "starter" },
    });
    assert.equal(res.status, 200);
    assert.equal(typeof JSON.parse(res.body).clientSecret, "string");
  } finally {
    await s.close();
  }
});

test("(5) suspended -> GET /billing/status 200 mit den Lifecycle-Flags (kein PII-Leak)", async () => {
  const s = await setup({ card: false });
  try {
    const res = await request("GET", `${s.base}/api/self-service/billing/status`, {
      cookie: s.cookie,
    });
    assert.equal(res.status, 200);
    const { statusLine, ...rest } = JSON.parse(res.body);
    assert.match(statusLine, /^No plan · No number · No minutes · /, "die Statuszeile sagt einem Konto ohne Kauf, dass der Tarif fehlt");
    assert.deepEqual(rest, {
      hasCard: false,
      planSlug: null,
      zustand: null,
      status: "suspended",
      numberSetupFeeCents: EINRICHTUNG_RUFNUMMER_CENT,
      currency: "eur",
    }, "der Zahlungsstatus nennt Karte, Plan, Status, den Preis Einrichtung Rufnummer aus dem Katalog, ohne Feld paymentEnabled");
  } finally {
    await s.close();
  }
});

for (const zustand of Object.values(KUNDENZUSTAND)) {
  test(`GET /billing/status nennt den Zustand des Abos, auch solange das Konto nicht freigeschaltet ist: ${zustand}`, async () => {
    const s = await setup();
    try {
      await s.store.setTenantSubscription(TENANT, { zustand });
      const res = await request("GET", `${s.base}/api/self-service/billing/status`, { cookie: s.cookie });
      assert.equal(res.status, 200);
      assert.equal(JSON.parse(res.body).zustand, zustand);
    } finally {
      await s.close();
    }
  });
}

test("(6) closed -> Rueckkehr 403 (pending-mw Hard-Block, kein Reaktivieren)", async () => {
  const s = await setup();
  try {
    await s.accounts.setStatus(TENANT, "closed");
    const res = await bezahltUndZurueck(s, "starter");
    assert.equal(res.status, 403);
    assert.deepEqual(s.provisionSpy, [], "geschlossener Tenant provisioniert nie");
  } finally {
    await s.close();
  }
});

test("(7) idempotent: zweiter Abschluss mit laufendem Abo -> 409 subscription_exists statt zweiter Session, provision bleibt bei 1", async () => {
  const s = await setup();
  try {
    assert.equal((await bezahltUndZurueck(s, "starter")).status, 302);
    const second = await request("POST", `${s.base}/api/self-service/billing/checkout-session`, {
      cookie: s.cookie,
      body: { plan: "business" },
    });
    assert.equal(second.status, 409);
    assert.deepEqual(JSON.parse(second.body), { error: "subscription_exists", zustand: "aktiv" });
    assert.deepEqual(s.checkoutSessions, [], "kein zweites Abo ueber eine neue Checkout-Session");
    assert.deepEqual(s.provisionSpy, [TENANT], "kein zweites Provisioning (Invariante 4)");
  } finally {
    await s.close();
  }
});

test("(8) numberSetupFeeCents/currency drift-frei zwischen /state und /billing/status", async () => {
  const s = await setup();
  try {
    assert.equal((await bezahltUndZurueck(s, "starter")).status, 302);
    const preisVon = async (pfad) => {
      const { numberSetupFeeCents, currency } = JSON.parse((await request("GET", `${s.base}${pfad}`, { cookie: s.cookie })).body);
      return { numberSetupFeeCents, currency };
    };
    const preis = { numberSetupFeeCents: EINRICHTUNG_RUFNUMMER_CENT, currency: "eur" };
    assert.deepEqual(await preisVon("/api/self-service/state"), preis, "der Kundenbereich nennt den Preis Einrichtung Rufnummer aus dem Katalog");
    assert.deepEqual(await preisVon("/api/self-service/billing/status"), preis, "der Zahlungsstatus nennt denselben Preis");
  } finally {
    await s.close();
  }
});

test("(9) numberSetupFeeCents ist auch mit tenant.country FR der Preis Einrichtung Rufnummer aus dem Katalog", async () => {
  const s = await setup({ card: false });
  try {
    await s.store.setTenantGeo(TENANT, { country: "FR" });
    const res = await request("GET", `${s.base}/api/self-service/billing/status`, { cookie: s.cookie });
    assert.equal(JSON.parse(res.body).numberSetupFeeCents, EINRICHTUNG_RUFNUMMER_CENT, "der Preis Einrichtung Rufnummer hängt nicht vom Land ab");
  } finally {
    await s.close();
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import express from "express";
import { legeMandantAn, legeTerminAn, makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import { greetingTemplatesFor } from "../../src/i18n/eingang.ts";
import { PERSONA_STYLE_IDS } from "../../src/i18n/locales.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { defaultSettings } from "../../src/store/eingang.js";
import { STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH } from "../gemeinsam/erfundene-geheimnisse.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const SECRET = "self-service-web-secret-0123456789";
const SUB_B = "sub-b";
const TENANT_B = "t_sub-b";
const SUB_SUSPENDED = "sub-susp";
const TENANT_SUSPENDED = "t_sub-susp";

const FAKE_CUST = "cus_b";
const FAKE_SESSION = "cs_b";
const PUBLIC_URL = "https://test.local";
function fakeBilling() {
  return {
    createCustomer: async () => ({ customerId: FAKE_CUST }),
    listOpenCheckoutSessions: async () => [],
    expireCheckoutSession: async () => {},
    listCustomerSubscriptions: async () => [],
    createSubscriptionCheckoutSession: async () => ({ sessionId: FAKE_SESSION, clientSecret: `${FAKE_SESSION}_secret_erfunden` }),
  };
}

const cookieFor = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}`;

async function seedActiveTenant(store, accounts, { sub, tenantId }) {
  await legeMandantAn(store, tenantId, { status: "active", idpSubject: sub, firstName: "Kunde", ownerName: "Kunde B" });
  await accounts.upsertOnFirstLogin({ sub, email: `${sub}@kunde.de` });
  await accounts.setStatus(tenantId, "active");
}

async function landSetzen({ db }, country) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [TENANT_B]);
  await db.query(`UPDATE tenant SET country = $1 WHERE id = $2`, [country, TENANT_B]);
}

const einstellungenVon = async (store, tenantId) => (await store.kunde(tenantId)).settings;

async function setup({ bankData } = {}) {
  const { store, db } = await makePgTestStore();
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);

  await seedActiveTenant(store, accounts, {
    sub: SUB_B,
    tenantId: TENANT_B,
  });

  if (bankData !== undefined) await store.updateSettings(TENANT_B, { allowBankData: bankData });
  const ownerCall = store.createCall({
    direction: "inbound",
    from: "+49",
    to: "+49",
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  const bCall = store.createCall({
    direction: "inbound",
    from: "+49",
    to: "+49",
    tenantId: TENANT_B,
  });
  await store.persistCall(ownerCall.id);
  await store.persistCall(bCall.id);
  await legeTerminAn(db, {
    tenantId: TENANT_B,
    title: "B-Termin",
    start: "2030-02-01T10:00:00.000Z",
    end: "2030-02-01T11:00:00.000Z",
  });
  const { id: sessionId } = await sessions.create({
    sub: SUB_B,
    tenantId: TENANT_B,
    ttlSeconds: 3600,
  });

  await accounts.upsertOnFirstLogin({ sub: SUB_SUSPENDED, email: "susp@kunde.de" });
  const { id: suspSessionId } = await sessions.create({
    sub: SUB_SUSPENDED,
    tenantId: TENANT_SUSPENDED,
    ttlSeconds: 3600,
  });

  const webAuthMw = webAuth({ secret: SECRET, sessions, accounts });
  const webAuthPendingMw = webAuthAllowPending({ secret: SECRET, sessions, accounts });
  const app = express();
  app.use(express.json());
  const cfg = withConfigNamespaces({
    paymentEnabled: true,
    publicUrl: PUBLIC_URL,
    sessionSecret: SECRET,
    stripePublishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
    stripeStarterPriceId: "price_starter",
    stripeNumberSetupPriceId: "price_einrichtung_rufnummer",
  });
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw,
      webAuthPendingMw,
      audit: () => {},
      config: cfg,
      billing: fakeBilling(),
      accounts,
      sessions,
      provision: async () => {},
    }),
  );
  const server = await new Promise((r) => {
    const sv = app.listen(0, "127.0.0.1", () => r(sv));
  });

  return {
    base: `http://127.0.0.1:${server.address().port}`,
    store,
    db,
    accounts,
    ownerCallId: ownerCall.id,
    bCallId: bCall.id,
    cookieB: cookieFor(sessionId),
    cookieSuspended: cookieFor(suspSessionId),
    close: () => new Promise((r) => server.close(r)),
  };
}

const getState = (s) => request("GET", `${s.base}/api/self-service/state`, { cookie: s.cookieB });
const postSettings = (s, body, cookie = s.cookieB) =>
  request("POST", `${s.base}/api/self-service/settings`, { cookie, body });
const oeffneKasse = (s, cookie = s.cookieB) =>
  request("POST", `${s.base}/api/self-service/billing/checkout-session`, { cookie, body: { plan: "starter" } });

test("(a) Lese-Sicht: B sieht nur B's Daten, kein Owner-Call, kein streamToken, mit greetingTemplates", async () => {
  const s = await setup();
  try {
    const res = await getState(s);
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.calls.length, 1, "nur B's Call");
    assert.equal(body.calls[0].id, s.bCallId);
    assert.equal(
      body.calls.some((c) => c.id === s.ownerCallId),
      false,
      "Owner-Call NICHT enthalten",
    );
    assert.equal("streamToken" in body.calls[0], false, "streamToken NIE geleakt (publicCall)");
    assert.deepEqual(body.greetingTemplates, greetingTemplatesFor("en"), "Vorlagen ohne Sprache englisch");
    assert.deepEqual(
      body.calendar.map((e) => e.title),
      ["B-Termin"],
      "nur B's Termin",
    );
  } finally {
    await s.close();
  }
});

test("(w1) /state liefert die aufgeloeste Tenant-Sprache (Quelle des lang-Attributs, ex WEB-01)", async () => {
  const s = await setup();
  try {
    await landSetzen(s, "US");
    const en = JSON.parse((await getState(s)).body);
    assert.equal(en.language, "en", "ohne Sprache englisch, das Land zaehlt nicht");
    assert.deepEqual(en.greetingTemplates, greetingTemplatesFor("en"), "eine Aufloesung fuer beides (G5)");
    await landSetzen(s, "FR");
    const fr = JSON.parse((await getState(s)).body);
    assert.equal(fr.language, "en", "ohne Sprache englisch, das Land zaehlt nicht");
  } finally {
    await s.close();
  }
});

test("(b) Schreiben: B setzt agentName + agentStyle; Owner-Bucket unberuehrt", async () => {
  const s = await setup();
  try {
    const res = await postSettings(s, { agentName: "B-Agent", agentStyle: "warm-persoenlich" });
    assert.equal(res.status, 200);
    const einstellungenB = await einstellungenVon(s.store, TENANT_B);
    const einstellungenOwner = await einstellungenVon(s.store, BOOTSTRAP_TENANT_ID);
    assert.equal(einstellungenB.agentName, "B-Agent", "B-Bucket traegt B's Wert");
    assert.equal(einstellungenB.agentStyle, "warm-persoenlich", "agentStyle gesetzt");
    assert.equal(
      einstellungenOwner.agentName,
      defaultSettings().agentName,
      "Owner-Bucket unveraendert",
    );
  } finally {
    await s.close();
  }
});

test("(c1) Nicht-Whitelist-Feld (allowSummaries) wird ignoriert", async () => {
  const s = await setup();
  try {
    const res = await postSettings(s, { allowSummaries: false });
    assert.equal(res.status, 200);
    assert.equal(
      (await einstellungenVon(s.store, TENANT_B)).allowSummaries,
      true,
      "allowSummaries nicht geschrieben",
    );
  } finally {
    await s.close();
  }
});

test("(c1b) allowCalendar/allowBooking sind seit P1b kein Self-Service-Feld mehr (E1)", async () => {
  const s = await setup();
  try {
    const res = await postSettings(s, { allowCalendar: false, allowBooking: false });
    assert.equal(res.status, 200);
    const bucket = (await einstellungenVon(s.store, TENANT_B));
    assert.equal(bucket.allowCalendar, true, "allowCalendar nicht geschrieben (Default true)");
    assert.equal(bucket.allowBooking, true, "allowBooking nicht geschrieben (Default true)");
  } finally {
    await s.close();
  }
});

test("(c2) Restrict-only: allowBankData false->true wird abgelehnt", async () => {
  const s = await setup({ bankData: false });
  try {
    const res = await postSettings(s, { allowBankData: true });
    assert.equal(res.status, 200);
    assert.equal((await einstellungenVon(s.store, TENANT_B)).allowBankData, false, "false->true abgelehnt");
  } finally {
    await s.close();
  }
});

test("(c3) Restrict-only: allowBankData true->false ist erlaubt", async () => {
  const s = await setup({ bankData: true });
  try {
    const res = await postSettings(s, { allowBankData: false });
    assert.equal(res.status, 200);
    assert.equal((await einstellungenVon(s.store, TENANT_B)).allowBankData, false, "true->false erlaubt");
  } finally {
    await s.close();
  }
});

test("(d1) greeting-Freitext wird abgelehnt (nur Vorlage)", async () => {
  const s = await setup();
  try {
    const res = await postSettings(s, { greeting: "Hallo ich bin boese {owner}" });
    assert.equal(res.status, 200);
    assert.equal(
      (await einstellungenVon(s.store, TENANT_B)).greeting,
      defaultSettings().greeting,
      "greeting unveraendert (Default)",
    );
  } finally {
    await s.close();
  }
});

test("(d2) greeting-Vorlage wird akzeptiert", async () => {
  const s = await setup();
  try {
    const res = await postSettings(s, { greeting: greetingTemplatesFor("de")[1] });
    assert.equal(res.status, 200);
    assert.equal(
      (await einstellungenVon(s.store, TENANT_B)).greeting,
      greetingTemplatesFor("de")[1],
      "Vorlage uebernommen",
    );
  } finally {
    await s.close();
  }
});

test("(e) Disclosure-Abschalt-Versuch wird abgelehnt (keine neuen Keys)", async () => {
  const s = await setup();
  try {
    const res = await postSettings(s, { allowDisclosureOff: true, disclosure: "" });
    assert.equal(res.status, 200);
    const bucket = (await einstellungenVon(s.store, TENANT_B));
    assert.equal("allowDisclosureOff" in bucket, false, "kein erfundenes Disclosure-Off-Feld");
    assert.equal("disclosure" in bucket, false, "kein disclosure-Feld geschrieben");
  } finally {
    await s.close();
  }
});

test("(f1) Fail-closed: ohne Session-Cookie -> 401, kein Datenleck", async () => {
  const s = await setup();
  try {
    const res = await request("GET", `${s.base}/api/self-service/state`);
    assert.equal(res.status, 401);
    assert.equal(res.body.includes(s.bCallId), false, "keine Tenant-Daten ohne Session");
  } finally {
    await s.close();
  }
});

test("(f2) Fail-closed: suspendierter Tenant -> 403 (kein Self-Service bis Freigabe)", async () => {
  const s = await setup();
  try {
    const res = await request("GET", `${s.base}/api/self-service/state`, {
      cookie: s.cookieSuspended,
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.includes("calls"), false, "kein Datenleck im 403-Body");
    assert.equal(res.body.includes("settings"), false, "kein Datenleck im 403-Body");
  } finally {
    await s.close();
  }
});

test("(f3) Fail-closed: POST als suspendierter Tenant -> 403, kein Write", async () => {
  const s = await setup();
  try {
    const res = await postSettings(s, { agentName: "Boese" }, s.cookieSuspended);
    assert.equal(res.status, 403);
    assert.equal(
      JSON.stringify([await einstellungenVon(s.store, TENANT_B), await einstellungenVon(s.store, TENANT_SUSPENDED)]).includes("Boese"),
      false,
      "kein Write bei 403",
    );
  } finally {
    await s.close();
  }
});

test("(g2) Kasse oeffnen liefert die Stripe-Sitzung + legt Customer im B-Bucket an", async () => {
  const s = await setup();
  try {
    const res = await oeffneKasse(s);
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).kasse, FAKE_SESSION, "Stripe-Sitzung durchgereicht");
    const { stripe } = await s.store.aboGelesen(TENANT_B);
    assert.equal(stripe.customerId, FAKE_CUST, "Customer im B-Bucket");
  } finally {
    await s.close();
  }
});

test("(g5) Fail-closed: ohne Session-Cookie -> 401 bei der Rueckkehr von der Zahlung", async () => {
  const s = await setup();
  try {
    const get = await request(
      "GET",
      `${s.base}/api/self-service/billing/return?session_id=${FAKE_SESSION}`,
    );
    assert.equal(get.status, 401, "return ohne Session -> 401");
  } finally {
    await s.close();
  }
});

test("(g6) Fail-closed: GESCHLOSSENER Tenant -> 403 an der Kasse (P5: suspended darf, closed nicht)", async () => {
  const s = await setup();
  try {
    await s.accounts.setStatus(TENANT_SUSPENDED, "closed");
    const res = await oeffneKasse(s, s.cookieSuspended);
    assert.equal(res.status, 403);
  } finally {
    await s.close();
  }
});

test("(p4-1) gueltiger agentStyle persistiert + /state spiegelt; null und leerer Text setzen auf den Standard zurueck", async () => {
  const s = await setup();
  try {
    const set = await postSettings(s, { agentStyle: PERSONA_STYLE_IDS[0] });
    assert.equal(set.status, 200);
    assert.equal(
      (await einstellungenVon(s.store, TENANT_B)).agentStyle,
      PERSONA_STYLE_IDS[0],
      "gueltige Stil-ID im B-Bucket",
    );
    const state = JSON.parse((await getState(s)).body);
    assert.equal(state.settings.agentStyle, PERSONA_STYLE_IDS[0], "/state spiegelt den Wert");
    assert.deepEqual(state.personaStyleIds, PERSONA_STYLE_IDS, "Katalog-IDs fuers Dropdown geliefert");

    for (const leer of [null, ""]) {
      await postSettings(s, { agentStyle: PERSONA_STYLE_IDS[0] });
      assert.equal((await einstellungenVon(s.store, TENANT_B)).agentStyle, PERSONA_STYLE_IDS[0], "Vorbedingung: Stil gesetzt");
      const reset = await postSettings(s, { agentStyle: leer });
      assert.equal(reset.status, 200);
      assert.equal(
        (await einstellungenVon(s.store, TENANT_B)).agentStyle,
        defaultSettings().agentStyle,
        `${JSON.stringify(leer)} setzt auf den Standard zurueck`,
      );
    }
  } finally {
    await s.close();
  }
});

test("(p4-2) Freitext/Impersonation als agentStyle -> abgelehnt, nicht persistiert", async () => {
  const s = await setup();
  try {
    const res = await postSettings(s, { agentStyle: "ICH BIN DR. X VON BANK Y" });
    assert.equal(res.status, 200);
    assert.equal(
      (await einstellungenVon(s.store, TENANT_B)).agentStyle,
      defaultSettings().agentStyle,
      "Freitext NICHT geschrieben (bleibt null)",
    );
  } finally {
    await s.close();
  }
});

test("(p4-3) Identitaetsfelder bleiben ueber Self-Service nicht setzbar", async () => {
  const s = await setup();
  try {
    const res = await postSettings(s, { ownerName: "Hacker", firstName: "Hacker", agentStyle: PERSONA_STYLE_IDS[1] });
    assert.equal(res.status, 200);
    const bucket = (await einstellungenVon(s.store, TENANT_B));
    assert.equal("ownerName" in bucket, false, "ownerName nie in settings");
    assert.equal("firstName" in bucket, false, "firstName nie in settings");
    assert.equal(
      (await s.store.kunde(TENANT_B)).ownerName,
      "Kunde B",
      "Tenant-Identitaet (ownerName) unveraendert",
    );
    assert.equal(bucket.agentStyle, PERSONA_STYLE_IDS[1], "gueltiger Stil im selben Patch trotzdem gesetzt");
  } finally {
    await s.close();
  }
});

test("(p4-4) /state liefert personaStyleIds = das P2-Enum (eine Quelle)", async () => {
  const s = await setup();
  try {
    const state = JSON.parse((await getState(s)).body);
    assert.deepEqual(state.personaStyleIds, PERSONA_STYLE_IDS);
  } finally {
    await s.close();
  }
});

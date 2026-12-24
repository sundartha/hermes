import express from "express";

import { config } from "../../src/config.ts";
import { SESSION_COOKIE_NAME, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { STRIPE_GRUNDUMGEBUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { makeStripeStub } from "../helpers.js";
import { makePgTestStore } from "../pg-helpers.js";

export const KUNDE = Object.freeze({ sub: "sub-abo-verwalten", tenant: "t_sub-abo-verwalten", stripe: "cus_abo_verwalten", abo: "sub_abo_verwalten" });
export const PREIS_KENNUNG = Object.freeze({ starter: "price_starter_verwalten", business: "price_pro_verwalten" });

const LOKAL = "127.0.0.1";
const SITZUNG_DAUER_S = 3600;
const BASIS = webLoginBasisKonfiguration("https://api.workos.test");
const withStripeStub = makeStripeStub(config, STRIPE_GRUNDUMGEBUNG_SCHLUESSEL);

function konfiguration() {
  return {
    ...config,
    tenancy: { ...config.tenancy, selfServiceEnabled: true, multiTenant: true },
    auth: { ...config.auth, ...BASIS.auth, workosManagementApiKey: "" },
    server: { ...config.server, publicUrl: "https://abo-verwalten.test", webDistDir: "" },
    billing: {
      ...config.billing,
      paymentEnabled: true,
      stripeStarterPriceId: PREIS_KENNUNG.starter,
      stripeBusinessPriceId: PREIS_KENNUNG.business,
    },
    safety: { ...config.safety, ...BASIS.safety },
  };
}

async function anmelden(runner, kontoStatus) {
  const accounts = makeAccounts(runner);
  await accounts.upsertOnFirstLogin({ sub: KUNDE.sub, email: "kunde@abo-verwalten.invalid" });
  await accounts.setStatus(KUNDE.tenant, kontoStatus);
  const { id } = await makeSessions(runner).create({ sub: KUNDE.sub, tenantId: KUNDE.tenant, ttlSeconds: SITZUNG_DAUER_S });
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, BASIS.auth.sessionSecret))}`;
}

async function starten({ kundeBeiStripe, kontoStatus, kopie }) {
  const { store, runner } = await makePgTestStore();
  store.load().tenants.push({ id: KUNDE.tenant, status: "active", idpSubject: KUNDE.sub });
  store.save();
  await store.drainFlushes();
  if (kundeBeiStripe) await store.setTenantStripe(KUNDE.tenant, { customerId: KUNDE.stripe });
  await store.setTenantSubscription(KUNDE.tenant, kopie);
  const app = express();
  app.use(express.json());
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
  const cookie = await anmelden(runner, kontoStatus);
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  return { cookie, server, basis: `http://${LOKAL}:${server.address().port}` };
}

export async function mitAngemeldetemKunden({ stripe, kundeBeiStripe = true, kontoStatus = "active", kopie }, lauf) {
  const { cookie, server, basis } = await starten({ kundeBeiStripe, kontoStatus, kopie });
  const hole = async (pfad, optionen = { cookie }) => {
    const { status, body } = await request("GET", `${basis}${pfad}`, optionen);
    return { status, body: body.startsWith("{") ? JSON.parse(body) : body };
  };
  try {
    await withStripeStub(stripe.fetchAttrappe, () => lauf({ hole }));
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}

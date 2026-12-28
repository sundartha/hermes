import express from "express";

import {
  ERSATZ_OIDC_CLIENT_GEHEIMNIS,
  ERSATZ_STRIPE_TESTGEHEIMNIS,
  STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  WEB_SITZUNGS_GEHEIMNIS,
} from "./erfundene-geheimnisse.js";
import { starteNachbau } from "./nachbau.js";
import { PRO, STARTER, kennungenVon } from "./stripe-bestand.js";
import request from "./testserver-anfrage.mjs";
import { importNachUmgebung } from "./umgebung-import.js";

const LOKAL = "127.0.0.1";
const SITZUNG_DAUER_S = 3600;
const NUMMER_IN_ARBEIT = async () => ({ ok: true, wert: { reason: "queued" } });

const umgebung = (nachbau) => ({
  ...nachbau.umgebungFuerHermes,
  MULTI_TENANT: "true",
  SELF_SERVICE_ENABLED: "true",
  PUBLIC_URL: "https://abo-kunde.test",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  OIDC_CLIENT_ID: "client_abo_kunde",
  OIDC_CLIENT_SECRET: ERSATZ_OIDC_CLIENT_GEHEIMNIS,
  STRIPE_PUBLISHABLE_KEY: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  STRIPE_WEBHOOK_SECRET: ERSATZ_STRIPE_TESTGEHEIMNIS,
  STRIPE_STARTER_PRICE_ID: STARTER.id,
  STRIPE_BUSINESS_PRICE_ID: PRO.id,
  STRIPE_NUMBER_SETUP_PRICE_ID: "price_einrichtung_nachbau",
});

async function starteHermes(t, { config, wireWebLogin, store, runner }) {
  const app = express();
  app.use(express.json({ verify: (req, _res, rohtext) => Object.assign(req, { rawBody: rohtext }) }));
  await wireWebLogin({
    app,
    config,
    store,
    audit: () => {},
    provision: NUMMER_IN_ARBEIT,
    sendeAlarm: () => {},
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    zeitplan: { plane: async () => {} },
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  t.after(() => new Promise((fertig) => server.close(fertig)));
  return `http://${LOKAL}:${server.address().port}`;
}

export async function starteHermesMitNachbau(t) {
  const nachbau = await starteNachbau(t);
  const [{ config }, { wireWebLogin }, webAuth, { legeMandantAn, makePgTestStore }] = await importNachUmgebung(
    umgebung(nachbau),
    () => import("../../src/config.ts"),
    () => import("../../src/wiring/web-login.js"),
    () => import("../../src/kundenkonto/web-auth.js"),
    () => import("../pg-helpers.js"),
  );
  const { store, runner } = await makePgTestStore();
  const starte = (abrechnung = {}) => starteHermes(t, { config: { ...config, billing: { ...config.billing, ...abrechnung } }, wireWebLogin, store, runner });
  const adresse = await starte();

  const hole = async (pfad, { cookie, bei = adresse } = {}) => {
    const { status, body } = await request("GET", `${bei}${pfad}`, { cookie });
    return { status, body: JSON.parse(body) };
  };

  const meldeAn = async (name, { kontoStatus, beiStripe }) => {
    const [sub, tenant] = [`sub-${name}`, `t_sub-${name}`];
    await legeMandantAn(store, tenant, { idpSubject: sub });
    if (beiStripe) await store.setTenantStripe(tenant, { customerId: kennungenVon(name).kunde });
    const konten = webAuth.makeAccounts(runner);
    await konten.upsertOnFirstLogin({ sub, email: `${name}@abo-kunde.invalid` });
    await konten.setStatus(tenant, kontoStatus);
    const { id } = await webAuth.makeSessions(runner).create({ sub, tenantId: tenant, ttlSeconds: SITZUNG_DAUER_S });
    return `${webAuth.SESSION_COOKIE_NAME}=${encodeURIComponent(webAuth.signValue(id, WEB_SITZUNGS_GEHEIMNIS))}`;
  };

  return {
    nachbau,
    holeOhneAnmeldung: (pfad) => hole(pfad),
    weiteresHermes: starte,
    async angemeldeterKunde(name, bestand) {
      await nachbau.legeStripeBestandAn(bestand);
      const cookie = await meldeAn(name, { kontoStatus: "active", beiStripe: true });
      return { hole: (pfad, bei) => hole(pfad, { cookie, bei }) };
    },
    async angemeldeterBesucher(name) {
      const cookie = await meldeAn(name, { kontoStatus: "suspended", beiStripe: false });
      return { hole: (pfad) => hole(pfad, { cookie }) };
    },
  };
}

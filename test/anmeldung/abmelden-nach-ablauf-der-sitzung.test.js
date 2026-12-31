import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";

import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME } from "../../src/kundenkonto/web-auth.js";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { wireWebLogin } from "../../src/wiring/web-login.js";

const WORKOS = "https://api.workos.test";
const WORKOS_SITZUNG = "session_max_bei_workos";
const LOKAL = "127.0.0.1";
const ABO_STAND = "/api/self-service/billing/subscription";
const MS_JE_SEKUNDE = 1000;
const STUNDE_MS = 3_600_000;
const ZWEI_STUNDEN_MS = 2 * STUNDE_MS;
const VIER_WOCHEN_MS = 28 * 24 * STUNDE_MS;
const EINUNDDREISSIG_TAGE_MS = 31 * 24 * STUNDE_MS;

let vergangenMs = 0;
function zeitVergeht(ms) {
  vergangenMs += ms;
  steuereTestUhr({ art: "vorstellen", ms });
}

const echtesFetch = globalThis.fetch;
beforeEach(() => {
  steuereTestUhr({ art: "anhalten" });
  globalThis.fetch = async (ziel) => {
    assert.equal(String(ziel), `${WORKOS}/user_management/authenticate`, "nur WorkOS wird gefragt, und nur beim Anmelden");
    const angaben = Buffer.from(JSON.stringify({ sid: WORKOS_SITZUNG })).toString("base64url");
    return Response.json({
      user: { id: "user_max", email: "max@kunde.example", email_verified: true },
      access_token: `kopf.${angaben}.unterschrift`,
    });
  };
});
afterEach(() => {
  zeitVergeht(-vergangenMs);
  globalThis.fetch = echtesFetch;
});

async function hermesStarten() {
  const { store, runner } = await makePgTestStore();
  const basis = webLoginBasisKonfiguration(WORKOS);
  const app = express();
  app.use(express.json());
  await wireWebLogin({
    app,
    config: {
      ...basis,
      auth: { ...basis.auth, sessionTtlSeconds: STUNDE_MS / MS_JE_SEKUNDE },
      tenancy: { selfServiceEnabled: true, multiTenant: true },
    },
    store,
    audit: () => {},
    provision: async () => ({}),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    sendeAlarm: () => {},
    zeitplan: { plane: async () => {} },
  });
  const server = await new Promise((bereit) => {
    const laufend = app.listen(0, LOKAL, () => bereit(laufend));
  });
  after(() => new Promise((zu) => server.close(zu)));
  return `http://${LOKAL}:${server.address().port}`;
}

const hermes = await hermesStarten();

function neuerBrowser() {
  const cookies = new Map();
  const lebende = () => [...cookies].filter(([, { endet }]) => endet > jetztMs());

  async function sende(methode, pfad) {
    const cookie = lebende().map(([name, { wert }]) => `${name}=${wert}`).join("; ");
    const antwort = await request(methode, `${hermes}${pfad}`, { cookie });
    for (const zeile of antwort.cookies ?? []) {
      const [, name, wert] = /^([^=]+)=([^;]*)/.exec(zeile);
      const sekunden = Number(/; Max-Age=(\d+)/.exec(zeile)[1]);
      cookies.set(name, { wert, endet: jetztMs() + sekunden * MS_JE_SEKUNDE });
    }
    return antwort;
  }

  return {
    oeffne: (pfad) => sende("GET", pfad),
    meldeAb: () => sende("POST", "/auth/logout"),
    kenntSitzung: () => lebende().some(([name]) => name === SESSION_COOKIE_NAME),
  };
}

async function angemeldeterBrowser() {
  const browser = neuerBrowser();
  const start = await browser.oeffne("/auth/login");
  const state = new URL(start.location).searchParams.get("state");
  await browser.oeffne(`/auth/callback?code=code_max&state=${encodeURIComponent(state)}`);
  assert.equal((await browser.oeffne(ABO_STAND)).status, 200, "Ausgangslage: der Kunde ist angemeldet");
  return browser;
}

for (const { wann, ms } of [
  { wann: "zwei Stunden", ms: ZWEI_STUNDEN_MS },
  { wann: "vier Wochen", ms: VIER_WOCHEN_MS },
]) {
  test(`Klickt ein Kunde ${wann} nach der Anmeldung auf Abmelden, führt Hermes ihn auch zur Abmeldung bei WorkOS, obwohl seine Hermes-Sitzung nur eine Stunde galt`, async () => {
    const browser = await angemeldeterBrowser();
    zeitVergeht(ms);

    const antwort = await browser.meldeAb();

    assert.equal(antwort.status, 200, "die Antwort nennt die Abmeldung bei WorkOS; 204 heißt, Hermes kennt die WorkOS-Sitzung nicht mehr");
    const ziel = new URL(JSON.parse(antwort.body).logoutUrl);
    assert.equal(`${ziel.origin}${ziel.pathname}`, `${WORKOS}/user_management/sessions/logout`);
    assert.equal(ziel.searchParams.get("session_id"), WORKOS_SITZUNG);
  });
}

test("Zwei Stunden nach der Anmeldung öffnet die abgelaufene Sitzung das Konto nicht mehr", async () => {
  const browser = await angemeldeterBrowser();
  zeitVergeht(ZWEI_STUNDEN_MS);

  assert.equal((await browser.oeffne(ABO_STAND)).status, 401);
});

test("Meldet sich ein Kunde nach Ablauf seiner Sitzung ab, bleibt im Browser kein Sitzungs-Cookie zurück", async () => {
  const browser = await angemeldeterBrowser();
  zeitVergeht(ZWEI_STUNDEN_MS);
  assert.equal(browser.kenntSitzung(), true, "vor dem Abmelden kennt der Browser die abgelaufene Sitzung noch, sonst kann Hermes sie WorkOS nicht zuordnen");

  await browser.meldeAb();

  assert.equal(browser.kenntSitzung(), false);
});

test("31 Tage nach der Anmeldung hat der Browser eines Kunden, der sich nie abgemeldet hat, das Sitzungs-Cookie vergessen", async () => {
  const browser = await angemeldeterBrowser();
  zeitVergeht(EINUNDDREISSIG_TAGE_MS);

  assert.equal(browser.kenntSitzung(), false, "true heißt, das Cookie bleibt auf dem Gerät, obwohl Hermes die Sitzung nur 30 Tage nach ihrem Ablauf aufbewahrt");
});

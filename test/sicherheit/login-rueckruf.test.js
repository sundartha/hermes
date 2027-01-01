import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import express from "express";

import { LOGIN_ROUTE, SESSION_COOKIE_NAME, makeOidc, makeWebAuthRoutes } from "../../src/kundenkonto/eingang.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { OIDC_KAUF_ECHT_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";

const HTTP_FOUND = 302;
const HTTP_BAD_REQUEST = 400;
const SESSION_SECONDS = 3600;
const AFTER_LOGIN = "/app";
const CODE_EXCHANGE = Object.freeze({ methode: "POST", pfad: "/user_management/authenticate" });
const FOREIGN_TARGET = "https://boese.sg04.test/";

const login = { sessions: [] };
const nachbau = await starteNachbau({ after });

function loginRoutes() {
  return makeWebAuthRoutes({
    secret: "sg04-signatur-geheimnis-fuer-login-cookies",
    redirectUri: "https://agent.test/auth/callback",
    ttlSeconds: SESSION_SECONDS,
    postLoginPath: AFTER_LOGIN,
    oidc: makeOidc({
      auth: { workosApiBase: nachbau.umgebungFuerHermes.WORKOS_API_BASE, oidcClientId: "sg04-client", oidcClientSecret: OIDC_KAUF_ECHT_GEHEIMNIS },
    }),
    accounts: {
      upsertOnFirstLogin: async () => ({ tenantId: "t_sg04", status: "active", role: "member" }),
    },
    sessions: {
      create: async (session) => {
        login.sessions.push(session);
        return { id: `sess-sg04-${login.sessions.length}` };
      },
    },
    applyTenantIdentity: async () => {},
    audit: { record: async () => {} },
  });
}

before(async () => {
  const app = express();
  app.use(loginRoutes());
  login.server = await new Promise((listening) => {
    const server = app.listen(0, "127.0.0.1", () => listening(server));
  });
});

after(() => {
  login.server?.close();
});

function visit(path, cookies = "") {
  const url = `http://127.0.0.1:${login.server.address().port}${path}`;
  return abrufMitFrist(url, { redirect: "manual", headers: { cookie: cookies } });
}

const cookiePairs = (res) => res.headers.getSetCookie().map((cookie) => cookie.split(";")[0]);
const callback = (params) => `/auth/callback?${new URLSearchParams(params)}`;

async function signIn(email) {
  const started = await visit(LOGIN_ROUTE);
  const authorize = new URL(started.headers.get("location"));
  authorize.searchParams.set("login_hint", email);
  const signedIn = await abrufMitFrist(authorize, { redirect: "manual" });
  const { code, state } = Object.fromEntries(new URL(signedIn.headers.get("location")).searchParams);
  return { cookies: cookiePairs(started).join("; "), code, state };
}

const exchangedCodes = async () => (await nachbau.anfragen(CODE_EXCHANGE)).map((request) => JSON.parse(request.inhalt).code);

test("SG-04 Login-Rückruf mit fremdem state wird abgelehnt", async () => {
  const attacker = await signIn("angreifer@boese.test");
  const victim = await signIn("sg04@kunde.test");

  const smuggled = await visit(callback({ code: attacker.code, state: attacker.state }), victim.cookies);
  assert.equal(smuggled.status, HTTP_BAD_REQUEST);
  assert.deepEqual(await exchangedCodes(), []);
  assert.deepEqual(login.sessions, []);
  assert.equal(cookiePairs(smuggled).some((pair) => pair.startsWith(SESSION_COOKIE_NAME)), false);

  const own = await visit(callback({ code: victim.code, state: victim.state, next: FOREIGN_TARGET }), victim.cookies);
  assert.equal(own.status, HTTP_FOUND);
  assert.equal(own.headers.get("location"), AFTER_LOGIN);
  assert.deepEqual(await exchangedCodes(), [victim.code]);
  assert.equal(cookiePairs(own).some((pair) => pair.startsWith(SESSION_COOKIE_NAME)), true);
});

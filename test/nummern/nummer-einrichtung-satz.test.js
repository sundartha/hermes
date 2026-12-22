import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore } from "../pg-helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/self-service-routes.js";
import { makeReadRoutes } from "../../src/routes/api-read.ts";
import { registerTools } from "../../src/mcp-tools.js";
import { registerTenant, requestNumber, failNumber } from "../../src/store.js";

const SECRET = "nummer-satz-web-secret-0123456789";
const SUB = "sub-nummer-satz";
const TENANT = "t_sub-nummer-satz";
const HOHE_GRENZE = 999;
const SITZUNG_SEKUNDEN = 3600;
const HTTP_OK = 200;

const SATZ = Object.freeze({
  wirdEingerichtet: {
    de: "Deine Nummer wird eingerichtet.",
    en: "Your number is being set up.",
  },
  gescheitert: {
    de: "Wir konnten deine Nummer nicht einrichten. Wir kümmern uns darum und melden uns bei dir.",
    en: "We couldn't set up your number. We're on it and will get back to you.",
  },
});

const ZUSTAND_DER_NUMMER = Object.freeze({
  wirdEingerichtet: () => undefined,
  gescheitert: (state, numberId) => failNumber(state, numberId),
});

const cookieFuer = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}`;

async function starteServer(app) {
  return new Promise((fertig) => {
    const listener = app.listen(0, "127.0.0.1", () => fertig(listener));
  });
}

function mandantMitNummer(store, nummerSetzen) {
  const state = store.load();
  registerTenant(state, TENANT, { firstName: "Kunde", lastName: "Satz" });
  const tenant = state.tenants.find((row) => row.id === TENANT);
  tenant.status = "active";
  tenant.idpSubject = SUB;
  if (!nummerSetzen) return;
  const { number } = requestNumber(state, { tenantId: TENANT, maxNumbers: HOHE_GRENZE, maxNumbersPerTenant: HOHE_GRENZE }).wert;
  nummerSetzen(state, number.id);
}

async function aufbau(nummerSetzen) {
  const { store, db } = await makePgTestStore();
  const runner = {
    withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
  };
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  mandantMitNummer(store, nummerSetzen);
  await accounts.upsertOnFirstLogin({ sub: SUB, email: "satz@kunde.de" });
  await accounts.setStatus(TENANT, "active");
  const { id: sessionId } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: SITZUNG_SEKUNDEN });

  const config = withConfigNamespaces({
    paymentEnabled: false,
    minutenJeTarif: KONTINGENT_JE_TARIF,
    claudeModel: "claude-haiku-4-5",
    voiceEngine: "budget",
  });
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw: webAuth({ secret: SECRET, sessions, accounts }),
      webAuthPendingMw: webAuthAllowPending({ secret: SECRET, sessions, accounts }),
      audit: () => {},
      config,
      billing: {},
      accounts,
      provision: async () => {},
    }),
  );
  app.use(
    makeReadRoutes({
      store,
      config,
      audit: () => {},
      tenant: {
        requestTenant: (req) => req.get("x-internal-tenant"),
        requireTenant: (req) => req.get("x-internal-tenant"),
        tenantOwnsCall: () => true,
      },
    }),
  );
  const server = await starteServer(app);
  const base = `http://127.0.0.1:${server.address().port}`;
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = base;
  return {
    base,
    cookie: cookieFuer(sessionId),
    close: async () => {
      if (vorher === undefined) delete process.env.GATEWAY_URL;
      else process.env.GATEWAY_URL = vorher;
      await new Promise((fertig) => server.close(fertig));
    },
  };
}

async function selbstbedienung(ctx, sprache) {
  const res = await request("GET", `${ctx.base}/api/self-service/state?sprache=${sprache}`, { cookie: ctx.cookie });
  assert.equal(res.status, HTTP_OK);
  return JSON.parse(res.body).agent;
}

function werkzeug(name, sprache) {
  const handler = new Map();
  registerTools(
    { registerTool: (werkzeugName, _konfig, fn) => handler.set(werkzeugName, fn), registerResource() {} },
    mitTexterzeugung({ identity: null, scopedTenant: TENANT, language: sprache }),
  );
  return handler.get(name)({ language: sprache });
}

async function pruefeAlleStellen(ctx, sprache, erwartet) {
  const agent = await selbstbedienung(ctx, sprache);
  assert.equal(agent.numberStatusText, erwartet, `${sprache}: /api/self-service/state liefert agent.numberStatusText "${erwartet}"`);
  for (const name of ["get_agent_number", "get_agent_status"]) {
    const ergebnis = await werkzeug(name, sprache);
    assert.equal(
      ergebnis.structuredContent.numberStatusText,
      erwartet,
      `${sprache}: ${name} liefert numberStatusText "${erwartet}"`,
    );
    const [textteil] = ergebnis.content;
    assert.ok(textteil.text.includes(erwartet), `${sprache}: ${name} nennt "${erwartet}" im Text`);
  }
}

test("Nummer wird eingerichtet: Web und MCP sagen „Deine Nummer wird eingerichtet.“ bzw. englisch", async () => {
  const ctx = await aufbau(ZUSTAND_DER_NUMMER.wirdEingerichtet);
  try {
    for (const sprache of ["de", "en"]) {
      await pruefeAlleStellen(ctx, sprache, SATZ.wirdEingerichtet[sprache]);
      const agent = await selbstbedienung(ctx, sprache);
      assert.equal(agent.numberStatus, "provisioning", "eine angeforderte Nummer wird sofort als provisioning angezeigt");
    }
  } finally {
    await ctx.close();
  }
});

test("Nummer gescheitert: Web und MCP nennen den ehrlichen Satz, ohne Grund und ohne Karten-Hinweis", async () => {
  const ctx = await aufbau(ZUSTAND_DER_NUMMER.gescheitert);
  try {
    for (const sprache of ["de", "en"]) {
      await pruefeAlleStellen(ctx, sprache, SATZ.gescheitert[sprache]);
      const agent = await selbstbedienung(ctx, sprache);
      assert.equal(agent.numberStatus, "failed");
      assert.equal("numberStatusReason" in agent, false, "es gibt kein numberStatusReason mehr");
      assert.doesNotMatch(JSON.stringify(agent), /Karte|card/i, "kein Hinweis „Karte deckt Gebühr nicht“");
    }
  } finally {
    await ctx.close();
  }
});

test("Ohne Nummer im Kauf bleibt numberStatusText leer", async () => {
  const ctx = await aufbau(null);
  try {
    const agent = await selbstbedienung(ctx, "de");
    assert.equal(agent.numberStatus, "none");
    assert.equal(agent.numberStatusText, "", "ohne Nummer im Kauf gibt es keinen Satz zur Nummer");
    const ergebnis = await werkzeug("get_agent_number", "de");
    assert.equal(ergebnis.structuredContent.numberStatusText, "", "get_agent_number liefert ohne Kauf einen leeren Satz");
  } finally {
    await ctx.close();
  }
});

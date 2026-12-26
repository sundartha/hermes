import assert from "node:assert/strict";
import { after, test } from "node:test";
import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { legeMandantAn, legeNummernAn, makePgTestStore } from "../pg-helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { NUMBER_DISPLAY_STATUS } from "../../src/begriffe/eingang.ts";
import { nummerStatusText } from "../../src/i18n/eingang.ts";
import { registerTools } from "../../src/mcp/mcp-tools.js";

const SECRET = "nummer-satz-web-secret-0123456789";
const SITZUNG_SEKUNDEN = 3600;
const HTTP_OK = 200;
const SPRACHEN = ["de", "en"];
const { PROVISIONING, FAILED, NONE } = NUMBER_DISPLAY_STATUS;
const FEHLER_DES_ANBIETERS = "anbieter-fehler-card-declined";

const kunde = (name) => Object.freeze({ sub: `sub-nummer-${name}`, tenantId: `t_sub-nummer-${name}` });
const KUNDE_IN_EINRICHTUNG = kunde("in-einrichtung");
const KUNDE_GESCHEITERT = kunde("gescheitert");
const KUNDE_OHNE_KAUF = kunde("ohne-kauf");

const cookieFuer = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}`;

async function starteServer(app) {
  return new Promise((fertig) => {
    const listener = app.listen(0, "127.0.0.1", () => fertig(listener));
  });
}

async function aufbau() {
  const { store, db } = await makePgTestStore();
  const runner = {
    withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
  };
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  const cookies = new Map();
  for (const { sub, tenantId } of [KUNDE_IN_EINRICHTUNG, KUNDE_GESCHEITERT, KUNDE_OHNE_KAUF]) {
    await legeMandantAn(store, tenantId, { status: "active", idpSubject: sub, firstName: "Kunde", ownerName: "Kunde Satz" });
    await accounts.upsertOnFirstLogin({ sub, email: `${sub}@kunde.invalid` });
    await accounts.setStatus(tenantId, "active");
    const { id } = await sessions.create({ sub, tenantId, ttlSeconds: SITZUNG_SEKUNDEN });
    cookies.set(tenantId, cookieFuer(id));
  }
  await legeNummernAn(db, {
    numbers: [
      { id: "num_in_einrichtung", tenantId: KUNDE_IN_EINRICHTUNG.tenantId, e164: null, status: "provisioning" },
      { id: "num_gescheitert", tenantId: KUNDE_GESCHEITERT.tenantId, e164: null, status: "failed" },
    ],
    provisioningJobs: [
      { id: "job_gescheitert", numberId: "num_gescheitert", tenantId: KUNDE_GESCHEITERT.tenantId, status: "failed", lastError: FEHLER_DES_ANBIETERS },
    ],
  });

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
  process.env.GATEWAY_URL = base;
  return { base, cookies, close: () => new Promise((fertig) => server.close(fertig)) };
}

const hermes = await aufbau();
after(hermes.close);

async function selbstbedienung({ tenantId }, sprache) {
  const res = await request("GET", `${hermes.base}/api/self-service/state?sprache=${sprache}`, { cookie: hermes.cookies.get(tenantId) });
  assert.equal(res.status, HTTP_OK);
  return JSON.parse(res.body).agent;
}

function werkzeug({ tenantId }, name, sprache) {
  const handler = new Map();
  registerTools(
    { registerTool: (werkzeugName, _konfig, fn) => handler.set(werkzeugName, fn), registerResource() {} },
    mitTexterzeugung({ identity: null, scopedTenant: tenantId, language: sprache }),
  );
  return handler.get(name)({ language: sprache });
}

async function pruefeAlleStellen(wer, sprache, status) {
  const satz = nummerStatusText(sprache, status);
  const agent = await selbstbedienung(wer, sprache);
  assert.equal(agent.numberStatus, status, `${sprache}: die Selbstbedienung meldet den Zustand der Nummer`);
  const antworten = [["Selbstbedienung", agent]];
  for (const name of ["get_agent_number", "get_agent_status"]) {
    const { structuredContent, content } = await werkzeug(wer, name, sprache);
    antworten.push([name, structuredContent]);
    assert.ok(content[0].text.includes(satz), `${sprache}: ${name} nennt den Satz zur Nummer auch im Text`);
  }
  for (const [stelle, antwort] of antworten) {
    assert.equal(antwort.numberStatusText, satz, `${sprache}: ${stelle} nennt den Satz zum Zustand der Nummer`);
    assert.ok(!JSON.stringify(antwort).includes(FEHLER_DES_ANBIETERS), `${sprache}: ${stelle} verraet den Fehler des Anbieters nicht`);
  }
}

test("Der Textkatalog hat fuer eine Nummer in Einrichtung und eine gescheiterte je Sprache einen eigenen Satz", () => {
  const saetze = SPRACHEN.flatMap((sprache) => [PROVISIONING, FAILED].map((status) => nummerStatusText(sprache, status)));
  assert.ok(saetze.every((satz) => satz.trim().length > 0), "kein Satz ist leer");
  assert.equal(new Set(saetze).size, saetze.length, "Sprachen und Zustaende haben verschiedene Saetze");
});

for (const sprache of SPRACHEN) {
  test(`Wird die Nummer eingerichtet, sagen Selbstbedienung und MCP das dem Kunden (${sprache})`, async () => {
    await pruefeAlleStellen(KUNDE_IN_EINRICHTUNG, sprache, PROVISIONING);
  });

  test(`Ist die Einrichtung der Nummer gescheitert, sagen Selbstbedienung und MCP das dem Kunden, ohne den Fehler des Anbieters (${sprache})`, async () => {
    await pruefeAlleStellen(KUNDE_GESCHEITERT, sprache, FAILED);
  });
}

test("Ohne Nummer im Kauf gibt es keinen Satz zur Nummer", async () => {
  const agent = await selbstbedienung(KUNDE_OHNE_KAUF, "de");
  assert.equal(agent.numberStatus, NONE);
  assert.equal(agent.numberStatusText, "");
  const { structuredContent } = await werkzeug(KUNDE_OHNE_KAUF, "get_agent_number", "de");
  assert.equal(structuredContent.numberStatusText, "");
});

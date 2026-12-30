import assert from "node:assert/strict";
import { test } from "node:test";

import { HTTP_OK, aufbau, mitServer } from "../helpers/ausgehende-sperren.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mcpPost, readToolResult, seedState, toolCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank, makePgTestStore } from "../pg-helpers.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import express from "express";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const HTTP_SERVER_ERROR = 500;
const NAME = "sicht";
const MANDANT = `t-${NAME}`;
const ERSTE_NUMMER = "+4930555000451";
const ERSATZNUMMER = "+4930555000452";

const NUMMER_IM_KAUF_SQL = "INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ('num-sicht', $1, NULL, 'telnyx', 'provisioning')";
const NUMMER_AKTIV_SQL = "UPDATE number SET status = 'active', e164 = $2, provider_agent_phone_number_id = 'phnum-sicht' WHERE id = 'num-sicht' AND tenant_id = $1";
const ERSATZ_SQL = `INSERT INTO number (id, tenant_id, e164, provider, status, provider_agent_phone_number_id)
  VALUES ('num-sicht-ersatz', $1, $2, 'telnyx', 'active', 'phnum-sicht-ersatz')`;
const TAUSCH_SQL = `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts)
  VALUES ('job-sicht-tausch', $1, 'num-sicht-ersatz', 'number_swap', 'done', 'tausch_num-sicht', 1)`;
const FREIGEBEN_SQL = "UPDATE number SET status = 'released', e164 = NULL, provider_agent_phone_number_id = NULL WHERE tenant_id = $1";
const KAUF_AUFGEGEBEN_SQL = "INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ('num-sicht-fehl', $1, NULL, 'telnyx', 'failed')";
const NUMMER_NICHT_LESBAR_SQL = "REVOKE SELECT ON number FROM hermes_dienst";

const SCHRITTE = Object.freeze([
  { schritt: "Kauf begonnen", sql: NUMMER_IM_KAUF_SQL, werte: [], erwartet: { number: null, numberStatus: "provisioning" } },
  { schritt: "aktiviert", sql: NUMMER_AKTIV_SQL, werte: [ERSTE_NUMMER], erwartet: { number: ERSTE_NUMMER, numberStatus: "active" } },
  { schritt: "getauscht", sql: ERSATZ_SQL, werte: [ERSATZNUMMER], danach: TAUSCH_SQL, erwartet: { number: ERSATZNUMMER, numberStatus: "active" } },
  { schritt: "freigegeben", sql: FREIGEBEN_SQL, werte: [], erwartet: { number: null, numberStatus: "none" } },
  { schritt: "Kauf aufgegeben", sql: KAUF_AUFGEGEBEN_SQL, werte: [], erwartet: { number: null, numberStatus: "failed" } },
]);

const ERWARTETER_VERLAUF = SCHRITTE.map(({ schritt, erwartet }) => ({ schritt, ...erwartet }));

const sichtbar = (schritt, agent) => ({ schritt, number: agent.number || null, numberStatus: agent.numberStatus });

async function leseApiZustand(srv) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/state`, { headers: { "X-Internal-Identity": `sub-${NAME}` } });
  return { status: res.status, body: await res.json() };
}

async function durchlaufe(mandant, schreibe, lese) {
  const verlauf = [];
  for (const { schritt, sql, werte, danach } of SCHRITTE) {
    await schreibe(sql, [mandant, ...werte]);
    if (danach) await schreibe(danach, [mandant]);
    const agent = await lese();
    verlauf.push(sichtbar(schritt, agent));
  }
  return verlauf;
}

test("Kriterium 1: /api/state zeigt Nummer und Nummernzustand so, wie eine andere Instanz sie gerade in die Datenbank geschrieben hat", async () => {
  await mitServer({ seed: aufbau([{ name: NAME, nr: null, tenant: kontingentSaat() }]) }, async (srv) => {
    const vorher = await leseApiZustand(srv);
    assert.equal(vorher.status, HTTP_OK, JSON.stringify(vorher.body));
    assert.equal(vorher.body.agent.numberStatus, "none", "Ausgangslage: der Mandant startet ohne Nummer");

    const verlauf = await durchlaufe(
      MANDANT,
      (sql, werte) => srv.sql(sql, werte),
      async () => {
        const { status, body } = await leseApiZustand(srv);
        assert.equal(status, HTTP_OK, JSON.stringify(body));
        return body.agent;
      },
    );

    assert.deepEqual(verlauf, ERWARTETER_VERLAUF, "jede Änderung in der Datenbank ist beim nächsten Lesen sichtbar");
  });
});

test("Kriterium 1: die Statuszeile in /api/state nennt die Nummer, die eine andere Instanz gerade aktiviert hat", async () => {
  await mitServer({ seed: aufbau([{ name: NAME, nr: null, tenant: kontingentSaat() }]) }, async (srv) => {
    await srv.sql(NUMMER_IM_KAUF_SQL, [MANDANT]);
    await srv.sql(NUMMER_AKTIV_SQL, [MANDANT, ERSTE_NUMMER]);

    const { status, body } = await leseApiZustand(srv);

    assert.equal(status, HTTP_OK, JSON.stringify(body));
    assert.ok(body.statusLine.includes(ERSTE_NUMMER), `Statuszeile ohne die neue Nummer: ${body.statusLine}`);
  });
});

test("Kriterium 1: ist die Nummer nicht lesbar, antwortet /api/state mit einem Fehler statt mit einem veralteten Stand", async () => {
  await mitServer({ seed: aufbau([{ name: NAME, tenant: kontingentSaat() }]) }, async (srv) => {
    const vorher = await leseApiZustand(srv);
    assert.equal(vorher.body.agent.numberStatus, "active", "Ausgangslage: der Mandant hat beim Start eine aktive Nummer");
    await srv.sql(NUMMER_NICHT_LESBAR_SQL);

    const { status, body } = await leseApiZustand(srv);

    assert.equal(status, HTTP_SERVER_ERROR, `erwartet Fehler, erhalten ${status}: ${JSON.stringify(body)}`);
    assert.equal(body.error, "internal_error");
  });
});

const MCP_NEUE_NUMMER = "+4930555000454";
const MCP_SEED = () => seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Sicht Kunde", kycLevel: "card" }] });
const MCP_NEU_SQL = `INSERT INTO number (id, tenant_id, e164, provider, status, provider_agent_phone_number_id)
  VALUES ('num-mcp-neu', $1, $2, 'telnyx', 'active', 'phnum-mcp-neu')`;

async function agentNummerUeberMcp(srv) {
  const ergebnis = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("get_agent_number", { language: "de" })));
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  return ergebnis.structuredContent;
}

const MCP_TAUSCH_SQL = `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts)
  VALUES ('job-mcp-tausch', $1, 'num-mcp-neu', 'number_swap', 'done', $2, 1)`;

test("Kriterium 1: get_agent_number über MCP nennt die Ersatznummer, die eine andere Instanz nach dem Start eingetauscht hat", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]) }, seed: MCP_SEED() });
  try {
    const { rows } = await srv.sql("SELECT id FROM number WHERE tenant_id = $1 AND status = 'active'", [BOOTSTRAP_TENANT_ID]);
    assert.equal(rows.length, 1, "Ausgangslage: der Mandant hat beim Start genau eine aktive Nummer");
    assert.notEqual((await agentNummerUeberMcp(srv)).number, MCP_NEUE_NUMMER);

    await srv.sql(MCP_NEU_SQL, [BOOTSTRAP_TENANT_ID, MCP_NEUE_NUMMER]);
    await srv.sql(MCP_TAUSCH_SQL, [BOOTSTRAP_TENANT_ID, `tausch_${rows[0].id}`]);
    const danach = await agentNummerUeberMcp(srv);

    assert.equal(danach.number, MCP_NEUE_NUMMER, `get_agent_number nennt die Ersatznummer nicht: ${JSON.stringify(danach)}`);
  } finally {
    await srv.stop();
  }
});

const SITZUNG_GEHEIMNIS = "nummernsicht-web-secret-0123456789";
const SITZUNG_S = 3600;
const SB_SUB = `sub-${NAME}`;
const SB_MANDANT = `t_${SB_SUB}`;

async function selbstbedienung() {
  const { store, db, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  await store.ensureTenant(SB_MANDANT);
  await accounts.upsertOnFirstLogin({ sub: SB_SUB, email: `${SB_SUB}@kunde.de` });
  await accounts.setStatus(SB_MANDANT, "active");
  const { id } = await sessions.create({ sub: SB_SUB, tenantId: SB_MANDANT, ttlSeconds: SITZUNG_S });
  const cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SITZUNG_GEHEIMNIS))}`;
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw: webAuth({ secret: SITZUNG_GEHEIMNIS, sessions, accounts }),
      webAuthPendingMw: webAuthAllowPending({ secret: SITZUNG_GEHEIMNIS, sessions, accounts }),
      audit: () => {},
      config: withConfigNamespaces({ paymentEnabled: false }),
      billing: {},
      accounts,
      provision: async () => {},
    }),
  );
  const server = await new Promise((fertig) => {
    const lauscher = app.listen(0, "127.0.0.1", () => fertig(lauscher));
  });
  const basis = `http://127.0.0.1:${server.address().port}`;
  return {
    db,
    lese: async () => {
      const res = await request("GET", `${basis}/api/self-service/state`, { cookie });
      assert.equal(res.status, HTTP_OK, res.body);
      return JSON.parse(res.body);
    },
    schliesse: () => new Promise((fertig) => server.close(fertig)),
  };
}

test("Kriterium 1: die Selbstbedienung zeigt Nummer und Nummernzustand so, wie eine andere Instanz sie gerade in die Datenbank geschrieben hat", async () => {
  const sb = await selbstbedienung();
  try {
    assert.equal((await sb.lese()).agent.numberStatus, "none", "Ausgangslage: der Mandant startet ohne Nummer");

    const statuszeilen = [];
    const verlauf = await durchlaufe(
      SB_MANDANT,
      (sql, werte) => sb.db.query(sql, werte),
      async () => {
        const zustand = await sb.lese();
        statuszeilen.push(zustand.statusLine);
        return zustand.agent;
      },
    );

    assert.deepEqual(verlauf, ERWARTETER_VERLAUF, "jede Änderung in der Datenbank ist beim nächsten Lesen sichtbar");
    assert.ok(statuszeilen[1].includes(ERSTE_NUMMER), `Statuszeile nach der Aktivierung ohne die Nummer: ${statuszeilen[1]}`);
  } finally {
    await sb.schliesse();
  }
});

const KUNDE_AUS_FRANKREICH_SQL = "UPDATE tenant SET country = 'FR' WHERE id = $1 RETURNING country";
const NUMMER_MIT_LAND_SQL = `INSERT INTO number (id, tenant_id, e164, provider, status, country, provider_agent_phone_number_id)
  VALUES ($2, $1, $3, 'telnyx', $4, $5, $6)`;
const NUMMER_ALT = "+14155550123";
const NUMMER_NEU = "+14165550123";
const TAUSCH_FERTIG_SQL = `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts)
  VALUES ('job-land-tausch', $1, 'num-land-neu', 'number_swap', 'done', 'tausch_num-land-alt', 1)`;

const nummerMitLand = ({ id = "num-land-alt", e164 = NUMMER_ALT, status = "active", land }) =>
  [NUMMER_MIT_LAND_SQL, [id, e164, status, land, e164 && `phnum-${id}`]];

const LAND_DER_NUMMER = [
  { fall: "US-Nummer", schreibe: [nummerMitLand({ land: "US" })], erwartet: { number: NUMMER_ALT, numberCountry: "US" } },
  { fall: "kanadische Nummer", schreibe: [nummerMitLand({ e164: NUMMER_NEU, land: "CA" })], erwartet: { number: NUMMER_NEU, numberCountry: "CA" } },
  {
    fall: "US-Nummer gegen kanadische getauscht, beide noch aktiv",
    schreibe: [nummerMitLand({ land: "US" }), nummerMitLand({ id: "num-land-neu", e164: NUMMER_NEU, land: "CA" }), [TAUSCH_FERTIG_SQL, []]],
    erwartet: { number: NUMMER_NEU, numberCountry: "CA" },
  },
  { fall: "aktive Nummer ohne gespeichertes Land", schreibe: [nummerMitLand({ land: null })], erwartet: { number: NUMMER_ALT, numberCountry: null } },
  { fall: "Nummer wird noch eingerichtet", schreibe: [nummerMitLand({ e164: null, status: "provisioning", land: "US" })], erwartet: { number: "", numberCountry: null } },
  { fall: "Einrichtung gescheitert", schreibe: [nummerMitLand({ e164: null, status: "failed", land: "US" })], erwartet: { number: "", numberCountry: null } },
  { fall: "keine Nummer", schreibe: [], erwartet: { number: "", numberCountry: null } },
];

for (const { fall, schreibe, erwartet } of LAND_DER_NUMMER) {
  test(`Ein Kunde aus Frankreich bekommt in der Selbstbedienung das Land seiner Nummer genannt, nicht sein eigenes (${fall})`, async () => {
    const sb = await selbstbedienung();
    try {
      const { rows } = await sb.db.query(KUNDE_AUS_FRANKREICH_SQL, [SB_MANDANT]);
      assert.deepEqual(rows, [{ country: "FR" }], "Ausgangslage: der Kunde kommt aus Frankreich");
      for (const [sql, werte] of schreibe) await sb.db.query(sql, [SB_MANDANT, ...werte]);

      const { number, numberCountry } = (await sb.lese()).agent;

      assert.deepEqual({ number, numberCountry }, erwartet);
    } finally {
      await sb.schliesse();
    }
  });
}

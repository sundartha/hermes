import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  seedState,
  seedCall,
  startIdp,
  mcpPost,
  toolCall,
  MCP_AUDIENCE,
  readToolResult,
} from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "./kontingent-saat.js";
import { starteAbbrechendeAttrappe, vorspannSeedNummer } from "./vorspann-fahrzeug.js";
import { makePgTestStore, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const PROFILE_LESEN = `SELECT tenant_id, data FROM profile`;
const alsProfilMap = ({ rows }) => Object.fromEntries(rows.map((zeile) => [zeile.tenant_id, zeile.data]));
const profileImDienst = async (srv) => alsProfilMap(await srv.sql(PROFILE_LESEN));
const profileInDerDatenbank = async (db) => alsProfilMap(await db.query(PROFILE_LESEN));

const hinweiseZu = (text, name) => text.split("\n").filter((zeile) => zeile.includes(name));

const HTTP_OK = 200;
const abbrechend = await starteAbbrechendeAttrappe("profil", [BOOTSTRAP_TENANT_ID, "t_alice", "t_bob", "t_fresh", "t_persist", "t_prod"]);
after(() => abbrechend.close());
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY_REQUESTS = 429;

const HTTP_SERVER_ERROR = 500;

const postCall = (url, to, identity) =>
  abrufMitFrist(`${url}/api/calls`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(identity ? { "X-Internal-Identity": identity } : {}),
    },
    body: JSON.stringify({ to, objective: "Test", opening_sentence: "Here's what I'm calling about: Test.", language: "en" }),
  });

const subTenant = (id, idpSubject, extra = {}) => ({
  id,
  status: "active",
  idpSubject,
  ownerName: `${id} Owner`,
  kycLevel: "card",
  ...extra,
});
const activeNum = (id, e164, tenantId) => vorspannSeedNummer({ tenantId, nummer: e164, id });

test("(b) Identitaet nur vom localhost-Header, extern ignoriert (kein Spoof)", async (ctx) => {
  const callByTo = async (srv, to) => (await srv.leseSpeicher()).calls.find((call) => call.to === to);
  const TO_HDR = "+4915777777771",
    TO_BODY = "+4915777777772",
    TO_EXT = "+4915777777773";
  const srv = await starteHermesAufTestdatenbank({
    env: { ...abbrechend.env, ALLOWED_NUMBERS: "", ALLOWED_COUNTRY_CODES: "+49", OWNER_IDP_SUBJECT: "evil@x" },
    seed: seedState({}),
  });
  try {
    await ctx.test("localhost: Header setzt die Identitaet -> requestedBy=evil@x", async () => {
      const res = await postCall(srv.localUrl, TO_HDR, "evil@x");
      assert.equal(res.status, HTTP_SERVER_ERROR, "passiert die Gates (bis Originate)");
      assert.equal((await callByTo(srv, TO_HDR)).requestedBy, "evil@x", "Identitaet kommt aus dem Header");
    });

    await ctx.test(
      "localhost: Body-Felder (requestedBy/email) gelten NICHT als Identitaet -> requestedBy=owner",
      async () => {
        const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            to: TO_BODY,
            objective: "Test",
            opening_sentence: "Es geht um Folgendes: Test.",
            requestedBy: "evil@x",
            email: "evil@x",
          }),
        });
        assert.equal(res.status, HTTP_SERVER_ERROR);
        assert.equal(
          (await callByTo(srv, TO_BODY)).requestedBy,
          "owner",
          "Identitaet darf nie aus dem Body kommen -> fail-closed Owner",
        );
      },
    );

    await ctx.test(
      "extern: kein Tenant -> 403, gar kein Call (kein Spoof)",
      { skip: !srv.externalUrl && "keine externe Interface-IP" },
      async () => {
        const res = await postCall(srv.externalUrl, TO_EXT, "evil@x");
        assert.equal(res.status, HTTP_FORBIDDEN);
        assert.equal(
          await callByTo(srv, TO_EXT),
          undefined,
          "extern entsteht gar kein Call mehr (tenant_reject vor resolve_identity's Originate)",
        );
      },
    );
  } finally {
    await srv.stop();
  }
});

test("(c) Erlaubt ein Profil alle Länder, Hermes aber nur +49, wird ein Anruf in die USA abgelehnt", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: { ...abbrechend.env, MULTI_TENANT: "true", ALLOWED_NUMBERS: "", ALLOWED_COUNTRY_CODES: "+49" },
    seed: seedState({
      tenants: [subTenant("t_alice", "alice@team.test", kontingentSaat())],
      numbers: [activeNum("num_alice", "+4915110000011", "t_alice")],
      profiles: { t_alice: { unrestricted: true, allowedCountryCodes: ["*"], maxCallsPerHour: null } },
    }),
  });
  try {
    const res = await postCall(srv.localUrl, "+12025550123", "alice@team.test");
    assert.equal(res.status, HTTP_FORBIDDEN);
    assert.equal((await res.json()).error, "land", "error ist die Kennung land, kein Satz");
  } finally {
    await srv.stop();
  }
});

test("(d) Config-Limit deckelt ein hoeheres Profil-Limit -> 429", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: { ...abbrechend.env, MULTI_TENANT: "true", ALLOWED_NUMBERS: "", ALLOWED_COUNTRY_CODES: "*", MAX_CALLS_PER_HOUR: "1" },
    seed: seedState({
      calls: [seedCall({ id: "g1", tenantId: "t_fresh" })],
      tenants: [subTenant("t_fresh", "fresh@team.test")],
      numbers: [activeNum("num_fresh", "+4915110000021", "t_fresh")],
      profiles: { t_fresh: { unrestricted: true, maxCallsPerHour: 100 } },
    }),
  });
  try {
    const res = await postCall(srv.localUrl, "+4915999999999", "fresh@team.test");
    assert.equal(res.status, HTTP_TOO_MANY_REQUESTS);
    assert.equal((await res.json()).error, "stundenlimit", "error ist die Kennung stundenlimit, kein Satz");
  } finally {
    await srv.stop();
  }
});

test("pro-Nutzer-Stundenlimit: Profil kann nur senken (min global/profil)", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: { ...abbrechend.env, MULTI_TENANT: "true", ALLOWED_NUMBERS: "", ALLOWED_COUNTRY_CODES: "*", MAX_CALLS_PER_HOUR: "100" },
    seed: seedState({
      calls: [seedCall({ id: "u1", requestedBy: "bob@team.test", tenantId: "t_bob" })],
      tenants: [subTenant("t_bob", "bob@team.test")],
      numbers: [activeNum("num_bob", "+4915110000031", "t_bob")],
      profiles: { t_bob: { unrestricted: true, maxCallsPerHour: 1 } },
    }),
  });
  try {
    const res = await postCall(srv.localUrl, "+4915111111111", "bob@team.test");
    assert.equal(res.status, HTTP_TOO_MANY_REQUESTS);
  } finally {
    await srv.stop();
  }
});

test("(e) updateSettings({profiles}) aendert die Profile nicht", async () => {
  const { store, db } = await makePgTestStore();
  await db.query(`INSERT INTO profile (tenant_id, data) VALUES ($1, $2)`, [BOOTSTRAP_TENANT_ID, JSON.stringify({ unrestricted: false })]);
  const { changed } = await store.updateSettings(BOOTSTRAP_TENANT_ID, {
    profiles: { "evil@x": { unrestricted: true } },
    evil: "x",
  });
  assert.equal(changed.includes("profiles"), false, "settings darf keinen profiles-Key uebernehmen");
  const profile = await profileInDerDatenbank(db);
  assert.equal("evil@x" in profile, false, "settings darf kein Profil anlegen");
  assert.deepEqual(profile, { [BOOTSTRAP_TENANT_ID]: { unrestricted: false } });
});

test("PROFILES_JSON seedet Profile beim Start", async (ctx) => {
  const inhaltDesWerts = "inhalt-aus-profiles-json";
  const srv = await starteHermesAufTestdatenbank({
    env: { ...abbrechend.env,
      MULTI_TENANT: "true",
      PROFILES_JSON: JSON.stringify({ t_persist: { unrestricted: true, maxCallsPerHour: null, evil: inhaltDesWerts } }),
      ALLOWED_NUMBERS: "",
      ALLOWED_COUNTRY_CODES: "*",
    },
    seed: seedState({
      tenants: [subTenant("t_persist", "persist-sub")],
      numbers: [activeNum("num_persist", "+4915110000041", "t_persist")],
    }),
  });
  try {
    await ctx.test("Profilspeicher bleibt leer: PROFILES_JSON legt kein Profil fuer t_persist an", async () => {
      const profiles = await profileImDienst(srv);
      assert.equal(profiles.t_persist, undefined, "PROFILES_JSON darf kein Profil fuer t_persist anlegen");
      assert.deepEqual(profiles, {}, "der Profilspeicher ist leer wie ohne PROFILES_JSON");
    });

    await ctx.test("Start schreibt genau einen Hinweis, dass PROFILES_JSON nicht mehr gelesen wird, ohne den Wert", () => {
      const hinweise = hinweiseZu(srv.stdout, "PROFILES_JSON");
      assert.equal(hinweise.length, 1, `genau eine Hinweiszeile zu PROFILES_JSON erwartet, gefunden:\n${hinweise.join("\n")}`);
      assert.match(hinweise[0], /nicht mehr gelesen/, "der Hinweis sagt, dass PROFILES_JSON nicht mehr gelesen wird");
      assert.equal(srv.stdout.includes(inhaltDesWerts), false, "der Hinweis gibt den Wert von PROFILES_JSON nicht aus");
    });
  } finally {
    await srv.stop();
  }
});

test("PROFILES_JSON kaputt -> Start crasht nicht, Store bleibt leer", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { ...abbrechend.env, PROFILES_JSON: "{kein json" } });
  try {
    assert.deepEqual(await profileImDienst(srv), {});
    const hinweise = hinweiseZu(srv.stdout, "PROFILES_JSON");
    assert.equal(hinweise.length, 1, `genau eine Hinweiszeile zu PROFILES_JSON erwartet, gefunden:\n${hinweise.join("\n")}`);
    assert.match(hinweise[0], /nicht mehr gelesen/, "auch bei kaputtem JSON sagt der Start, dass PROFILES_JSON nicht mehr gelesen wird");
    assert.equal(srv.stdout.includes("{kein json"), false, "der Hinweis gibt den Wert von PROFILES_JSON nicht aus");
  } finally {
    await srv.stop();
  }
});

test("ohne PROFILES_JSON schreibt der Start keinen Hinweis dazu", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { ...abbrechend.env, PROFILES_JSON: "" } });
  try {
    assert.deepEqual(hinweiseZu(srv.stdout, "PROFILES_JSON"), [], "ohne Wert erscheint kein Hinweis zu PROFILES_JSON");
  } finally {
    await srv.stop();
  }
});

async function anruferNachAnrufUeberMcp(srv, token, to) {
  const auftrag = { to, objective: "Termin", opening_sentence: "Es geht um Folgendes: Termin.", language: "de" };
  const res = await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("place_call", auftrag));
  assert.equal(res.status, HTTP_OK);
  await readToolResult(res);
  const { calls } = await srv.leseSpeicher();
  return calls.filter((call) => call.to === to).map(({ tenantId, requestedBy }) => ({ tenantId, requestedBy }));
}

test("Ein Anruf über den KI-Assistenten trägt den Kunden und die Identität aus dessen Token", async (ctx) => {
  const idp = await startIdp();
  const srv = await starteHermesAufTestdatenbank({
    env: { ...abbrechend.env,
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
      OAUTH_AUDIENCE: MCP_AUDIENCE,
      MULTI_TENANT: "true",
      ALLOWED_NUMBERS: "",
      ALLOWED_COUNTRY_CODES: "*",
    },
    seed: seedState({
      tenants: [subTenant("t_alice", "alice-sub", kontingentSaat()), subTenant("t_prod", "user_01PROD", kontingentSaat())],
      numbers: [
        activeNum("num_alice", "+4915110000051", "t_alice"),
        activeNum("num_prod", "+4915110000052", "t_prod"),
      ],
      profiles: {
        t_alice: { unrestricted: true, maxCallsPerHour: null },
        t_prod: { unrestricted: true, maxCallsPerHour: null },
      },
    }),
  });
  try {
    await ctx.test("Token mit E-Mail: der Anruf nennt die E-Mail", async () => {
      const token = await idp.sign({ sub: "alice-sub", email: "alice@team.test" });
      assert.deepEqual(await anruferNachAnrufUeberMcp(srv, token, "+4915123123123"), [
        { tenantId: "t_alice", requestedBy: "alice@team.test" },
      ]);
    });

    await ctx.test("Token ohne E-Mail: der Anruf nennt die Kennung des Kontos", async () => {
      const token = await idp.sign({ sub: "user_01PROD" });
      assert.deepEqual(await anruferNachAnrufUeberMcp(srv, token, "+4915123123126"), [
        { tenantId: "t_prod", requestedBy: "user_01PROD" },
      ]);
    });
  } finally {
    await srv.stop();
    await idp.close();
  }
});

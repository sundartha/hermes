import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  seedState,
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
const profileInDerDatenbank = async (db) => alsProfilMap(await db.query(PROFILE_LESEN));

const HTTP_OK = 200;
const abbrechend = await starteAbbrechendeAttrappe("profil", [BOOTSTRAP_TENANT_ID, "t_alice", "t_prod"]);
after(() => abbrechend.close());
const HTTP_FORBIDDEN = 403;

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

test("Wer einen Anruf auslöst, bestimmt nur der Kopf einer Anfrage vom selben Rechner", async (ctx) => {
  const callByTo = async (srv, to) => (await srv.leseSpeicher()).calls.find((call) => call.to === to);
  const TO_HDR = "+4915777777771",
    TO_BODY = "+4915777777772",
    TO_EXT = "+4915777777773";
  const srv = await starteHermesAufTestdatenbank({
    env: { ...abbrechend.env, ALLOWED_NUMBERS: "", ALLOWED_COUNTRY_CODES: "+49", OWNER_IDP_SUBJECT: "evil@x" },
    seed: seedState({}),
  });
  try {
    await ctx.test("Eine Anfrage vom selben Rechner löst den Anruf im Namen der Kennung aus ihrem Kopf aus", async () => {
      const res = await postCall(srv.localUrl, TO_HDR, "evil@x");
      assert.equal(res.status, HTTP_SERVER_ERROR, "passiert die Gates (bis Originate)");
      assert.equal((await callByTo(srv, TO_HDR)).requestedBy, "evil@x", "Identitaet kommt aus dem Header");
    });

    await ctx.test(
      "Nennt nur der Inhalt der Anfrage einen Namen, läuft der Anruf auf den Betreiber",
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
      "Eine Anfrage von außen mit demselben Kopf wird mit 403 abgelehnt und legt keinen Anruf an",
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

test("Eine Änderung der Einstellungen legt kein Profil an und ändert keines", async () => {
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

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import {
  TENANT_TOKEN_VERDICT,
  elevenlabsOutbound,
  tenantTokenVerdict,
} from "../../src/elevenlabs/registry.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mandantenTokenFuer } from "../gemeinsam/mandanten-token.js";
import { pinCallMitZeile, pinConfig, sendeAnrufstart } from "../helpers/elevenlabs-anrufstart-attrappe.mjs";

const ZEITGRENZE_MS = 120_000;

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;

const LOOKUP_PATH = "/webhooks/elevenlabs/lookup";
const CONSULT_PATH = "/webhooks/elevenlabs/consult";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = "sec-p4-plattform-geheim";

const INVENTED_CONVERSATION_ID = "conv_p4_erfunden";

const QUERY = "opening hours of the town hall in Bremen";
const QUESTION = "Darf ich den Termin am Donnerstag zusagen?";
const FACT_TEXT = "Open Monday to Friday, 8am to 6pm";

const kunde = (name, ziel) =>
  Object.freeze({
    mandant: `tenant_p4_${name}`,
    anruf: `call_p4_${name}`,
    gespraech: `conv_p4_${name}`,
    ziel,
    token: mandantenTokenFuer({ geheimnis: TOOL_TOKEN, mandant: `tenant_p4_${name}` }),
  });

const OHNE_SUCHE = kunde("ohne_suche", "+4915112345601");
const RUECKFRAGE_A = kunde("rueckfrage_a", "+4915112345609");
const RUECKFRAGE_B = kunde("rueckfrage_b", "+4915112345610");
const KUNDEN = [OHNE_SUCHE, RUECKFRAGE_A, RUECKFRAGE_B];

const P4_ENV = Object.freeze({
  EXA_API_KEY: "exa-test-key",
  ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
  MULTI_TENANT: "true",
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  CONSULT_WAIT_MS: "200",
  CONSULT_OPEN_MS: "1500",
  EL_CONSULT_DELIVERY_MS: "400",
  EL_CONSULT_ACK_MS: "400",
  EL_CONSULT_ANSWER_MS: "1500",
});

const p4Seed = () =>
  seedState({
    tenants: KUNDEN.map(({ mandant }) => ({ id: mandant, status: "active", ownerName: mandant })),
    calls: KUNDEN.map(({ mandant, anruf, gespraech, ziel }) =>
      seedCall({ id: anruf, tenantId: mandant, to: ziel, elevenlabsConversationId: gespraech, status: "active", maxDurationS: 300 }),
    ),
    profiles: Object.fromEntries(KUNDEN.map(({ mandant }) => [mandant, { allowConsult: true, maxCallsPerHour: null }])),
  });

async function startExaFake() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      requests.push(JSON.parse(raw || "{}"));
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          results: [{ title: "Rathaus", url: "https://x.invalid", highlights: [FACT_TEXT] }],
        }),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const aufraeumen = [];
let ohneSuchschluessel;
let riegelAn;

async function starte(env) {
  const exa = await startExaFake();
  aufraeumen.push(exa.close);
  const start = starteHermesAufTestdatenbank({ env: { ...P4_ENV, EXA_API_BASE: exa.url, ...env }, seed: p4Seed() });
  aufraeumen.push(() => start.then((srv) => srv.stop(), () => undefined));
  return { srv: await start, exa };
}

before(async () => {
  [ohneSuchschluessel, riegelAn] = await Promise.all([
    starte({ EXA_API_KEY: "" }),
    starte({ ELEVENLABS_TENANT_TOKEN_REQUIRED: "true" }),
  ]);
});

after(async () => {
  for (const beenden of aufraeumen.reverse()) await beenden();
});

const werkzeugAufruf = (srv, pfad, body) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [TOOL_TOKEN_HEADER]: TOOL_TOKEN },
    body: JSON.stringify(body),
  });

const lookupBody = (conversationId, tenantToken) => ({
  conversation_id: conversationId,
  query: QUERY,
  tenant_token: tenantToken,
});

const consultBody = (conversationId, tenantToken) => ({
  conversation_id: conversationId,
  question: QUESTION,
  tenant_token: tenantToken,
});

async function schlageNach({ srv, exa }, gespraech, tenantToken) {
  const vorher = exa.requests.length;
  const res = await werkzeugAufruf(srv, LOOKUP_PATH, lookupBody(gespraech, tenantToken));
  return { status: res.status, body: await res.json(), suchen: exa.requests.length - vorher };
}

const KEIN_ANRUF = Object.freeze({ status: HTTP_NOT_FOUND, body: { error: "kein_laufender_anruf" }, suchen: 0 });

async function logSchranke(t, srv) {
  const res = await abrufMitFrist(`${srv.localUrl}/voice/status`, { method: "POST" });
  assert.equal(res.status, HTTP_FORBIDDEN, "Log-Schranke: /voice/status ohne Signatur = 403");
  await srv.warteBis(t, () => /\[voice-signature\][^\n]*provider=unknown/.test(srv.stdout));
}

test("SEC-P4-1: erfundene Kennung und GEBUNDENER Anruf ohne freigegebenes Nachschlagen sind in Status UND Rumpf ununterscheidbar", async () => {
  const erfunden = await schlageNach(ohneSuchschluessel, INVENTED_CONVERSATION_ID);
  const gebunden = await schlageNach(ohneSuchschluessel, OHNE_SUCHE.gespraech);

  assert.deepEqual(erfunden, KEIN_ANRUF);
  assert.deepEqual(gebunden, KEIN_ANRUF);
  const { usage = {} } = await ohneSuchschluessel.srv.leseSpeicher();
  assert.equal(usage[OHNE_SUCHE.mandant]?.costCents ?? 0, 0, "dem Kunden wird nichts gebucht");
});

for (const { fall, gespraech } of [
  { fall: "am Anruf eines fremden Kunden", gespraech: RUECKFRAGE_B.gespraech },
  { fall: "mit erfundener Gespraechskennung", gespraech: INVENTED_CONVERSATION_ID },
]) {
  test(`SEC-P4-7: eine Rueckfrage ${fall} mit dem Token von Mandant A bekommt 404 kein_laufender_anruf`, async () => {
    const res = await werkzeugAufruf(riegelAn.srv, CONSULT_PATH, consultBody(gespraech, RUECKFRAGE_A.token));
    assert.equal(res.status, HTTP_NOT_FOUND);
    assert.deepEqual(await res.json(), { error: "kein_laufender_anruf" });
  });
}

test("SEC-P4-7: eine Rueckfrage am eigenen Anruf mit eigenem Token wird dem Kunden gestellt, weder Token noch Geheimnis stehen im Protokoll", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv } = riegelAn;
  const res = await werkzeugAufruf(srv, CONSULT_PATH, consultBody(RUECKFRAGE_A.gespraech, RUECKFRAGE_A.token));
  assert.equal(res.status, HTTP_OK);
  const { calls } = await srv.leseSpeicher();
  const { consults } = calls.find(({ id }) => id === RUECKFRAGE_A.anruf);
  assert.deepEqual(consults.map(({ questions }) => questions), [[QUESTION]]);

  await logSchranke(t, srv);
  const geheim = [TOOL_TOKEN, ...KUNDEN.map(({ token }) => token)];
  assert.equal(geheim.filter((wert) => srv.stdout.includes(wert)).length, 0, "ein Token oder das Geheimnis steht im Protokoll");
});

const PIN_SECRET = "s";
const PIN_TENANT = "t";
const PIN_ANDERER_TENANT = "t2";
const PIN_TOKEN = "86e46dc5249308799605ff9fbb05ed0060d1832bdcbbc1080e61015e7361629a";

async function nachweisAmAnrufstart({ geheimnis, mandant }) {
  const config = pinConfig();
  config.voice.elevenLabsToolToken = geheimnis;
  const { makeElevenLabsOutbound } = elevenlabsOutbound();
  const variablen = await sendeAnrufstart({ makeElevenLabsOutbound, config, call: { ...pinCallMitZeile(), tenantId: mandant } });
  return variablen.tenant_token;
}

test("SEC-P4-8: der Mandanten-Nachweis ist gepinnt, mandanten-trennend und fail-closed", async (ctx) => {
  await ctx.test("der ausgehende Anruf bekommt den gepinnten Nachweis seines Mandanten mit", async () => {
    assert.equal(await nachweisAmAnrufstart({ geheimnis: PIN_SECRET, mandant: PIN_TENANT }), PIN_TOKEN);
    assert.equal(
      await nachweisAmAnrufstart({ geheimnis: PIN_SECRET, mandant: PIN_ANDERER_TENANT }),
      mandantenTokenFuer({ geheimnis: PIN_SECRET, mandant: PIN_ANDERER_TENANT }),
    );
  });

  await ctx.test("ohne Werkzeug-Geheimnis bekommt der ausgehende Anruf einen leeren Nachweis", async () => {
    for (const geheimnis of ["", undefined]) assert.equal(await nachweisAmAnrufstart({ geheimnis, mandant: PIN_TENANT }), "");
  });

  await ctx.test("ohne Geheimnis oder Mandant passt auch der Wert nicht, den ein Angreifer dafuer selbst ausrechnet", () => {
    const faelle = [
      { secret: "", tenantId: PIN_TENANT },
      { secret: PIN_SECRET, tenantId: "" },
      { secret: PIN_SECRET, tenantId: null },
    ];
    for (const { secret, tenantId } of faelle) {
      const presented = mandantenTokenFuer({ geheimnis: secret, mandant: tenantId });
      assert.equal(tenantTokenVerdict({ secret, tenantId, presented }), TENANT_TOKEN_VERDICT.FREMD, JSON.stringify({ secret, tenantId }));
    }
  });

  await ctx.test("ohne vorgelegten Wert lautet das Urteil fehlt, auch ohne Mandant", () => {
    assert.equal(
      tenantTokenVerdict({ secret: PIN_SECRET, tenantId: "", presented: "" }),
      TENANT_TOKEN_VERDICT.FEHLT,
    );
  });

  await ctx.test("passend nur fuer den eigenen Mandanten", () => {
    assert.equal(
      tenantTokenVerdict({ secret: PIN_SECRET, tenantId: PIN_TENANT, presented: PIN_TOKEN }),
      TENANT_TOKEN_VERDICT.PASSEND,
    );
    assert.equal(
      tenantTokenVerdict({ secret: PIN_SECRET, tenantId: PIN_ANDERER_TENANT, presented: PIN_TOKEN }),
      TENANT_TOKEN_VERDICT.FREMD,
    );
  });
});

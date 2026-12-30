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
const HEUTIGE_FORM = kunde("heutige_form", "+4915112345602");
const RIEGEL_A = kunde("riegel_a", "+4915112345603");
const RIEGEL_B = kunde("riegel_b", "+4915112345604");
const OHNE_RIEGEL = kunde("ohne_riegel", "+4915112345605");
const EIGENER_ANRUF = kunde("eigener_anruf", "+4915112345606");
const OHNE_TOKEN = kunde("ohne_token", "+4915112345607");
const FALSCHER_WERT = kunde("falscher_wert", "+4915112345608");
const RUECKFRAGE_A = kunde("rueckfrage_a", "+4915112345609");
const RUECKFRAGE_B = kunde("rueckfrage_b", "+4915112345610");
const KUNDEN = [
  OHNE_SUCHE, HEUTIGE_FORM, RIEGEL_A, RIEGEL_B, OHNE_RIEGEL,
  EIGENER_ANRUF, OHNE_TOKEN, FALSCHER_WERT, RUECKFRAGE_A, RUECKFRAGE_B,
];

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
let riegelAus;
let riegelAn;

async function starte(env) {
  const exa = await startExaFake();
  aufraeumen.push(exa.close);
  const start = starteHermesAufTestdatenbank({ env: { ...P4_ENV, EXA_API_BASE: exa.url, ...env }, seed: p4Seed() });
  aufraeumen.push(() => start.then((srv) => srv.stop(), () => undefined));
  return { srv: await start, exa };
}

before(async () => {
  [ohneSuchschluessel, riegelAus, riegelAn] = await Promise.all([
    starte({ EXA_API_KEY: "" }),
    starte({}),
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

const abgelehnt = ({ srv }, { tag, grund, anruf }) =>
  srv.stdout.split("\n").some((zeile) => zeile.includes(`[${tag}] abgelehnt grund=${grund}`) && zeile.includes(anruf));

const KEIN_ANRUF = Object.freeze({ status: HTTP_NOT_FOUND, body: { error: "kein_laufender_anruf" }, suchen: 0 });

async function logSchranke(t, srv) {
  const res = await abrufMitFrist(`${srv.localUrl}/voice/status`, { method: "POST" });
  assert.equal(res.status, HTTP_FORBIDDEN, "Log-Schranke: /voice/status ohne Signatur = 403");
  await srv.warteBis(t, () => /\[voice-signature\][^\n]*provider=unknown/.test(srv.stdout));
}

test("SEC-P4-1: erfundene Kennung und GEBUNDENER Anruf ohne freigegebenes Nachschlagen sind in Status UND Rumpf ununterscheidbar", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv } = ohneSuchschluessel;
  const erfunden = await schlageNach(ohneSuchschluessel, INVENTED_CONVERSATION_ID);
  const gebunden = await schlageNach(ohneSuchschluessel, OHNE_SUCHE.gespraech);

  assert.deepEqual(gebunden, erfunden);
  assert.deepEqual(erfunden, KEIN_ANRUF, "keiner der beiden Aufrufe erreicht den Suchdienst");
  const { usage = {} } = await srv.leseSpeicher();
  assert.equal(usage[OHNE_SUCHE.mandant]?.costCents ?? 0, 0, "dem Kunden wird nichts gebucht");
  await srv.warteBis(t, () => abgelehnt(ohneSuchschluessel, { tag: "el-lookup", grund: "kanal_nicht_freigegeben", anruf: OHNE_SUCHE.anruf }));
});

test("SEC-P4-2: die HEUTIGE Anbieter-Form ohne tenant_token laeuft am berechtigten Anruf durch", async () => {
  const { status, body, suchen } = await schlageNach(riegelAus, HEUTIGE_FORM.gespraech);
  assert.equal(status, HTTP_OK);
  assert.equal(body.status, "ok");
  assert.ok(body.answer.includes(FACT_TEXT), `Auskunft traegt den Fakt: ${body.answer}`);
  assert.equal(suchen, 1, "genau EIN Suchdienst-Aufruf");
});

test("SEC-P4-3: mit Riegel scheitert der Aufruf fuer Mandant A am Anruf des FAEHIGEN Mandanten B - an der Bindung, nicht an dessen Konfiguration", { timeout: ZEITGRENZE_MS }, async (t) => {
  const antwort = await schlageNach(riegelAn, RIEGEL_B.gespraech, RIEGEL_A.token);
  assert.deepEqual(antwort, KEIN_ANRUF, "die Query hat den Server NIE verlassen");

  const ablehnung = { tag: "el-lookup", anruf: RIEGEL_B.anruf };
  await riegelAn.srv.warteBis(t, () => abgelehnt(riegelAn, { ...ablehnung, grund: "mandant_fremd" }));
  assert.ok(
    !abgelehnt(riegelAn, { ...ablehnung, grund: "kanal_nicht_freigegeben" }),
    "der Aufruf ist an der BINDUNG gescheitert, nicht an der Faehigkeit des Opfers",
  );
});

test("SEC-P4-3b (ROTPROBE): im HEUTIGEN Zustand ist derselbe fremde Anruf ansprechbar", async () => {
  const { status, suchen } = await schlageNach(riegelAus, OHNE_RIEGEL.gespraech);
  assert.equal(status, HTTP_OK, "ohne den Riegel ist der fremde Anruf ansprechbar");
  assert.equal(suchen, 1, "und der Suchdienst laeuft auf fremde Rechnung");
});

test("SEC-P4-4: mit Riegel laeuft der Aufruf am EIGENEN Anruf des Mandanten durch (Positiv-Kontrolle)", async () => {
  const { status, body, suchen } = await schlageNach(riegelAn, EIGENER_ANRUF.gespraech, EIGENER_ANRUF.token);
  assert.equal(status, HTTP_OK);
  assert.equal(body.status, "ok");
  assert.equal(suchen, 1);
});

test("SEC-P4-5: mit Riegel wird ein Aufruf GANZ OHNE tenant_token abgelehnt (fail-closed)", { timeout: ZEITGRENZE_MS }, async (t) => {
  assert.deepEqual(await schlageNach(riegelAn, OHNE_TOKEN.gespraech), KEIN_ANRUF);
  await riegelAn.srv.warteBis(t, () => abgelehnt(riegelAn, { tag: "el-lookup", grund: "mandant_fehlt", anruf: OHNE_TOKEN.anruf }));
});

test("SEC-P4-6: ein VORGELEGTER falscher Wert wird auch bei AUSgeschaltetem Riegel abgelehnt", async () => {
  assert.deepEqual(await schlageNach(riegelAus, FALSCHER_WERT.gespraech, "voellig-anderer-wert"), KEIN_ANRUF);
});

test("SEC-P4-7: der Rueckfrage-Webhook bindet ueber dieselbe Funktion - gleiche Ergebnisse", { timeout: ZEITGRENZE_MS }, async (ctx) => {
  const { srv } = riegelAn;
  await ctx.test("fremder Anruf mit dem Token von Mandant A -> 404 uniform", { timeout: ZEITGRENZE_MS }, async (t) => {
    const res = await werkzeugAufruf(
      srv,
      CONSULT_PATH,
      consultBody(RUECKFRAGE_B.gespraech, RUECKFRAGE_A.token),
    );
    assert.equal(res.status, HTTP_NOT_FOUND);
    assert.deepEqual(await res.json(), { error: "kein_laufender_anruf" });
    await srv.warteBis(t, () => abgelehnt(riegelAn, { tag: "el-consult", grund: "mandant_fremd", anruf: RUECKFRAGE_B.anruf }));
  });

  await ctx.test("erfundene Kennung -> derselbe Rumpf", async () => {
    const res = await werkzeugAufruf(
      srv,
      CONSULT_PATH,
      consultBody(INVENTED_CONVERSATION_ID, RUECKFRAGE_A.token),
    );
    assert.equal(res.status, HTTP_NOT_FOUND);
    assert.deepEqual(await res.json(), { error: "kein_laufender_anruf" });
  });

  await ctx.test("eigener Anruf mit eigenem Token passiert die Bindung", { timeout: ZEITGRENZE_MS }, async (t) => {
    const res = await werkzeugAufruf(
      srv,
      CONSULT_PATH,
      consultBody(RUECKFRAGE_A.gespraech, RUECKFRAGE_A.token),
    );
    assert.notEqual(res.status, HTTP_NOT_FOUND);
    await srv.warteBis(t, () => new RegExp(`\\[el-consult\\] call=${RUECKFRAGE_A.anruf} ergebnis=`).test(srv.stdout));
  });

  await ctx.test("keine Protokollzeile traegt den abgeleiteten Wert oder das Geheimnis", { timeout: ZEITGRENZE_MS }, async (t) => {
    await logSchranke(t, srv);
    for (const { mandant, token } of KUNDEN) assert.ok(!srv.stdout.includes(token), `abgeleiteter Token von ${mandant} im Log`);
    assert.ok(!srv.stdout.includes(TOOL_TOKEN), "Plattform-Geheimnis im Log");
  });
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

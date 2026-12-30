import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, begruessungszeile, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { EXA_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const AGENT_ID = "agent_nachschlagen_schluessel";
const TOOL_TOKEN = "el-tool-token-nachschlagen-schluessel";
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const LOOKUP_PATH = "/webhooks/elevenlabs/lookup";
const CALL_ID = "call_nachschlagen_schluessel";
const CONVERSATION_ID = "conv_nachschlagen_schluessel";
const ABGENOMMEN_UM = new Date("2026-01-01T00:00:00Z").toISOString();
const BINDUNG = "7".padStart(32, "0");
const ABSENDER = "+15005550006";
const ANGERUFENER = "+491737250000";
const OBJECTIVE = "Oeffnungszeiten erfragen";
const QUERY = "opening hours Grove Street Auto Repair Portland";
const FACT_TEXT = "Open Monday to Friday, 8am to 6pm";
const GEBUEHR_JE_SUCHE_CENTS = 1;
const ZEILE_AN = /^\s*In-Call-Nachschlag: AKTIV \(EXA_API_KEY gesetzt\)$/m;
const ZEILE_AUS = /^\s*In-Call-Nachschlag: aus \(EXA_API_KEY fehlt\)$/m;

async function startExaFake() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      requests.push(JSON.parse(raw || "{}"));
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify({ results: [{ title: "Grove Street Auto Repair", url: "https://x.invalid", highlights: [FACT_TEXT] }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const ausgehenderAnruf = () =>
  seedCall({
    id: CALL_ID,
    direction: "outbound",
    status: "active",
    from: ABSENDER,
    to: ANGERUFENER,
    goal: OBJECTIVE,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt: ABGENOMMEN_UM,
    streamToken: BINDUNG,
    ...begruessungszeile(`Es geht um Folgendes: ${OBJECTIVE}.`),
  });

const postJson = (srv, { path, headers, body }) =>
  abrufMitFrist(`${srv.localUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

async function anrufstart(srv) {
  const res = await postJson(srv, {
    path: ELEVENLABS_INIT_PATH,
    headers: { [INIT_TOKEN_HEADER]: INIT_TOKEN },
    body: {
      agent_id: AGENT_ID,
      conversation_id: CONVERSATION_ID,
      called_number: ABSENDER,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: BINDUNG },
    },
  });
  const text = await res.text();
  assert.equal(res.status, HTTP_OK, `Anrufstart muss gelingen: ${text}`);
  return JSON.parse(text).dynamic_variables;
}

const suche = (srv, tenantToken) =>
  postJson(srv, {
    path: LOOKUP_PATH,
    headers: { "x-hermes-tool-token": TOOL_TOKEN },
    body: { conversation_id: CONVERSATION_ID, query: QUERY, tenant_token: tenantToken },
  });

async function gebuchtBeiMandant(srv) {
  const { usage } = await srv.leseSpeicher();
  return usage?.[BOOTSTRAP_TENANT_ID]?.costCents ?? 0;
}

async function mitServer(env, run) {
  const exa = await startExaFake();
  try {
    const srv = await starteHermesAufTestdatenbank({
      env: { ...elInboundInitSpawnEnv(AGENT_ID), ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN, EXA_API_BASE: exa.url, ...env },
      seed: seedState({ calls: [ausgehenderAnruf()] }),
    });
    try {
      return await run({ srv, exa });
    } finally {
      await srv.stop();
    }
  } finally {
    await exa.close();
  }
}

async function nachschlagenLaeuft(env) {
  await mitServer(env, async ({ srv, exa }) => {
    const variablen = await anrufstart(srv);
    assert.equal(variablen.lookup_available, "available", "der Agent erfaehrt am Anrufstart, dass er nachschlagen kann");
    const res = await suche(srv, variablen.tenant_token);
    const text = await res.text();
    assert.equal(res.status, HTTP_OK, `die Suche muss Treffer liefern: ${text}`);
    const antwort = JSON.parse(text);
    assert.equal(antwort.status, "ok");
    assert.ok(antwort.answer.includes(FACT_TEXT), `Antwort traegt den Treffer: ${antwort.answer}`);
    assert.equal(exa.requests.length, 1, "genau eine Anfrage beim Suchdienst");
    assert.equal(await gebuchtBeiMandant(srv), GEBUEHR_JE_SUCHE_CENTS, "genau 1 Cent beim Mandanten gebucht");
    assert.match(srv.stdout, ZEILE_AN);
    assert.doesNotMatch(srv.stdout, ZEILE_AUS);
    assert.ok(!srv.stdout.includes(EXA_SCHLUESSEL_BEISPIEL), "der Exa-Schluessel steht nie im Protokoll");
  });
}

test("Nachschlagen (#8549) K1: Exa-Schluessel gesetzt, kein weiterer Schalter -> lookup_available=available, die Suche liefert Treffer und kostet 1 Cent, Boot-Log meldet AKTIV", async () => {
  await nachschlagenLaeuft({ EXA_API_KEY: EXA_SCHLUESSEL_BEISPIEL });
});

test("Nachschlagen (#8549) K2: ein altes LOOKUP_ENABLED=false in der Umgebung schaltet nichts mehr ab", async () => {
  await nachschlagenLaeuft({ EXA_API_KEY: EXA_SCHLUESSEL_BEISPIEL, LOOKUP_ENABLED: "false" });
});

test("Nachschlagen (#8549) K3: ohne Exa-Schluessel -> lookup_available=unavailable, Webhook 404 kein_laufender_anruf, nichts beim Suchdienst, nichts gebucht, Boot-Log meldet aus", async () => {
  await mitServer({ EXA_API_KEY: "" }, async ({ srv, exa }) => {
    const variablen = await anrufstart(srv);
    assert.equal(variablen.lookup_available, "unavailable");
    const res = await suche(srv, variablen.tenant_token);
    assert.equal(res.status, HTTP_NOT_FOUND);
    assert.deepEqual(await res.json(), { error: "kein_laufender_anruf" });
    assert.equal(exa.requests.length, 0, "beim Suchdienst kommt nichts an");
    assert.equal(await gebuchtBeiMandant(srv), 0, "es wird nichts gebucht");
    assert.match(srv.stdout, ZEILE_AUS);
    assert.doesNotMatch(srv.stdout, ZEILE_AN);
  });
});

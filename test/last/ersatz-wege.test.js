import assert from "node:assert/strict";
import test from "node:test";

import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_NICHT_BERECHTIGT = 401;
const HTTP_NICHT_UMGESETZT = 501;

const VOLLER_ZUGANG = Object.freeze({ ...ZUGANGS_KOPF, "xi-api-key": ERSATZ_ZUGANG_TESTWERT, "x-api-key": "erfunden" });
const NACHRICHT = JSON.stringify({ model: "claude-haiku-4-5", max_tokens: 64, messages: [{ role: "user", content: "Hallo" }] });

const MIT_ZUGANG = true;
const OHNE_ZUGANG = false;

const BEANTWORTETE_WEGE = Object.freeze([
  ["telnyx", "GET", "/ersatz/telnyx-schluessel", OHNE_ZUGANG],
  ["telnyx", "POST", "/ersatz/eingehend", MIT_ZUGANG],
  ["telnyx", "POST", "/v2/calls", MIT_ZUGANG],
  ["telnyx", "POST", "/v2/calls/cc_callee_wege/actions/hangup", MIT_ZUGANG],
  ["telnyx", "POST", "/v2/calls/cc_el_wege/actions/playback_start", MIT_ZUGANG],
  ["telnyx", "POST", "/v2/calls/cc_callee_wege/actions/bridge", MIT_ZUGANG],
  ["telnyx", "POST", "/v2/texml/Accounts/konto_wege/Calls/sid_wege", MIT_ZUGANG],
  ["telnyx", "GET", "/v2/available_phone_numbers", MIT_ZUGANG],
  ["telnyx", "GET", "/v2/number_orders", MIT_ZUGANG],
  ["telnyx", "POST", "/v2/number_orders", MIT_ZUGANG],
  ["telnyx", "GET", "/v2/phone_numbers", MIT_ZUGANG],
  ["telnyx", "DELETE", "/v2/phone_numbers/nummer_wege", MIT_ZUGANG],
  ["telnyx", "GET", "/v2/detail_records", MIT_ZUGANG],
  ["telnyx", "GET", "/v2/invoices", MIT_ZUGANG],
  ["telnyx", "POST", "/v2/messages", MIT_ZUGANG],
  ["elevenlabs", "POST", "/v1/text-to-speech/stimme_wege/stream", OHNE_ZUGANG],
  ["elevenlabs", "GET", "/v1/convai/conversations", OHNE_ZUGANG],
  ["elevenlabs", "GET", "/v1/convai/conversations/conv_wege", OHNE_ZUGANG],
  ["elevenlabs", "DELETE", "/v1/convai/conversations/conv_wege", MIT_ZUGANG],
  ["elevenlabs", "GET", "/v1/convai/phone-numbers", OHNE_ZUGANG],
  ["elevenlabs", "POST", "/v1/convai/phone-numbers", MIT_ZUGANG],
  ["elevenlabs", "GET", "/v1/convai/phone-numbers/nummer_wege", OHNE_ZUGANG],
  ["elevenlabs", "PATCH", "/v1/convai/phone-numbers/nummer_wege", MIT_ZUGANG],
  ["elevenlabs", "DELETE", "/v1/convai/phone-numbers/nummer_wege", MIT_ZUGANG],
  ["elevenlabs", "GET", "/v1/convai/settings", OHNE_ZUGANG],
  ["elevenlabs", "PATCH", "/v1/convai/settings", MIT_ZUGANG],
  ["elevenlabs", "GET", "/v1/convai/secrets", OHNE_ZUGANG],
  ["elevenlabs", "POST", "/v1/convai/secrets", MIT_ZUGANG],
  ["elevenlabs", "PATCH", "/v1/convai/secrets/geheimnis_wege", MIT_ZUGANG],
  ["elevenlabs", "GET", "/v1/convai/agents/agent_wege", OHNE_ZUGANG],
  ["anthropic", "POST", "/v1/messages", OHNE_ZUGANG],
  ["workos", "GET", "/user_management/authorize", OHNE_ZUGANG],
  ["workos", "POST", "/user_management/authenticate", OHNE_ZUGANG],
  ["workos", "GET", "/user_management/sessions/logout", OHNE_ZUGANG],
  ["workos", "GET", "/user_management/users/nutzer_wege", OHNE_ZUGANG],
  ["workos", "GET", "/.well-known/openid-configuration", OHNE_ZUGANG],
  ["workos", "GET", "/.well-known/oauth-authorization-server", OHNE_ZUGANG],
  ["workos", "GET", "/jwks", OHNE_ZUGANG],
  ["workos", "GET", "/oauth/authorize", OHNE_ZUGANG],
  ["workos", "POST", "/oauth/token", OHNE_ZUGANG],
  ["stripe", "POST", "/v1/customers", MIT_ZUGANG],
  ["stripe", "POST", "/v1/checkout/sessions", MIT_ZUGANG],
  ["stripe", "POST", "/v1/billing_portal/sessions", MIT_ZUGANG],
  ["stripe", "GET", "/v1/subscriptions", MIT_ZUGANG],
  ["stripe", "GET", "/v1/subscriptions/sub_wege", MIT_ZUGANG],
  ["stripe", "GET", "/v1/events", MIT_ZUGANG],
  ["stripe", "GET", "/v1/payment_methods/pm_wege", MIT_ZUGANG],
  ["stripe", "GET", "/v1/prices/price_wege", MIT_ZUGANG],
  ["exa", "POST", "/search", OHNE_ZUGANG],
]);

const FEHLGRIFFE = Object.freeze([
  ["POST", "/v2/calls/cc_callee_wege/actions/transfer"],
  ["POST", "/v2/calls/fremd/actions/hangup"],
  ["GET", "/v2/calls"],
  ["PUT", "/v1/customers"],
  ["POST", "/v1/convai/agents/agent_wege"],
]);

const koerperFuer = (methode, pfad) => {
  if (methode === "GET" || methode === "DELETE") return undefined;
  return pfad === "/v1/messages" ? NACHRICHT : "{}";
};

async function rufe(ersatz, { methode, pfad, kopf }) {
  const antwort = await ersatz.hole(pfad, { method: methode, headers: { "content-type": "application/json", ...kopf }, body: koerperFuer(methode, pfad), redirect: "manual" });
  await antwort.arrayBuffer();
  return antwort.status;
}

test("ERSATZ-WEGE-1: jeder Weg, den der Ersatz beantwortet, antwortet mit Zugang und Fehlerquote 0 nicht 501 und steht nicht unter unbekanntePfade", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  for (const [dienst, methode, pfad] of BEANTWORTETE_WEGE) {
    const status = await rufe(ersatz, { methode, pfad, kopf: VOLLER_ZUGANG });
    assert.notEqual(status, HTTP_NICHT_UMGESETZT, `${dienst} ${methode} ${pfad} wird vom Ersatz beantwortet und antwortet nicht 501`);
  }
  assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "kein beantworteter Weg erscheint unter unbekanntePfade von GET /status");
});

test("ERSATZ-WEGE-2: Fehlgriffe neben den Wegen des Ersatzes antworten mit Zugang und Fehlerquote 0 weiter 501 und stehen je einmal unter unbekanntePfade", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  for (const [methode, pfad] of FEHLGRIFFE) {
    assert.equal(await rufe(ersatz, { methode, pfad, kopf: VOLLER_ZUGANG }), HTTP_NICHT_UMGESETZT, `${methode} ${pfad} setzt der Ersatz nicht um und antwortet 501`);
  }
  const erwartet = FEHLGRIFFE.map(([methode, pfad]) => ({ methode, pfad, anzahl: 1 }));
  assert.deepEqual((await ersatz.status()).unbekanntePfade, erwartet, "jeder Fehlgriff steht mit Methode, Pfad und Anzahl 1 unter unbekanntePfade von GET /status");
});

test("ERSATZ-WEGE-3: jeder Weg mit Zugangspruefung antwortet ohne Zugang 401 und zaehlt nicht unter unbekanntePfade", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  for (const [dienst, methode, pfad] of BEANTWORTETE_WEGE.filter(([, , , zugang]) => zugang)) {
    assert.equal(await rufe(ersatz, { methode, pfad, kopf: {} }), HTTP_NICHT_BERECHTIGT, `${dienst} ${methode} ${pfad} verlangt Zugang und antwortet ohne ihn 401`);
  }
  assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "Anfragen ohne Zugang auf beantwortete Wege erscheinen nicht unter unbekanntePfade");
});

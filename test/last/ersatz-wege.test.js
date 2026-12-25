import assert from "node:assert/strict";
import test from "node:test";

import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_UNGUELTIG = 400;
const HTTP_NICHT_BERECHTIGT = 401;
const HTTP_NICHT_GEFUNDEN = 404;
const HTTP_NICHT_VERARBEITBAR = 422;
const HTTP_NICHT_UMGESETZT = 501;
const GEHALTENE_TELNYX_WARTEZEIT_MS = 600_000;
const UNBEKANNTER_TELNYX_PFAD = "/v2/gibt-es-nicht";

const VOLLER_ZUGANG = Object.freeze({ ...ZUGANGS_KOPF, "xi-api-key": ERSATZ_ZUGANG_TESTWERT, "x-api-key": "erfunden" });
const OHNE_ZUGANG = Object.freeze({});
const NACHRICHT = JSON.stringify({ model: "claude-haiku-4-5", max_tokens: 64, messages: [{ role: "user", content: "Hallo" }] });
const ZUGANG_FEHLT = "Zugang fehlt oder ist falsch";
const NICHT_UMGESETZT = "vom Ersatz nicht umgesetzt";

const feld = (zeiger, wert) => ({ zeiger, wert });
const inhaltstyp = (art) => ({ art });
const OHNE_KOERPER = Object.freeze({ ohneKoerper: true });
const TELNYX_LEERE_SEITE = feld("/meta/total_results", 0);
const TELNYX_AKTION_OK = feld("/data/result", "ok");
const TELNYX_LEITUNG_UNBEKANNT = feld("/errors/0/code", "90015");
const TEXML_ANRUF_UNBEKANNT = feld("/errors/0/detail", /\S/);
const ELEVENLABS_UNBEKANNT = feld("/detail", "unbekannt");
const STRIPE_FEHLT = feld("/error/code", "resource_missing");

const BEANTWORTETE_WEGE = Object.freeze([
  ["telnyx", "GET", "/ersatz/telnyx-schluessel", HTTP_OK, inhaltstyp("text/plain"), HTTP_OK],
  ["telnyx", "POST", "/ersatz/eingehend", HTTP_UNGUELTIG, feld("/errors/0/title", "from und to fehlen"), HTTP_NICHT_BERECHTIGT],
  ["telnyx", "POST", "/ersatz/gespraechsdauer", HTTP_UNGUELTIG, inhaltstyp("application/json"), HTTP_NICHT_BERECHTIGT],
  ["telnyx", "POST", "/v2/calls", HTTP_UNGUELTIG, feld("/errors/0/title", "command_id fehlt"), HTTP_NICHT_BERECHTIGT],
  ["telnyx", "GET", "/v2/calls/cc_callee_wege", HTTP_NICHT_VERARBEITBAR, TELNYX_LEITUNG_UNBEKANNT, HTTP_NICHT_BERECHTIGT],
  ["telnyx", "GET", "/v2/calls/fremd", HTTP_NICHT_VERARBEITBAR, TELNYX_LEITUNG_UNBEKANNT, HTTP_NICHT_BERECHTIGT],
  ["telnyx", "POST", "/v2/calls/cc_callee_wege/actions/hangup", HTTP_NICHT_VERARBEITBAR, TELNYX_LEITUNG_UNBEKANNT, HTTP_NICHT_BERECHTIGT],
  ["telnyx", "POST", "/v2/calls/fremd/actions/hangup", HTTP_NICHT_VERARBEITBAR, TELNYX_LEITUNG_UNBEKANNT, HTTP_NICHT_BERECHTIGT],
  ["telnyx", "POST", "/v2/calls/cc_el_wege/actions/playback_start", HTTP_OK, TELNYX_AKTION_OK, HTTP_NICHT_BERECHTIGT],
  ["telnyx", "POST", "/v2/calls/cc_callee_wege/actions/bridge", HTTP_OK, TELNYX_AKTION_OK, HTTP_NICHT_BERECHTIGT],
  ["telnyx", "GET", "/v2/texml/Accounts/konto_wege/Calls/sid_wege", HTTP_NICHT_GEFUNDEN, TEXML_ANRUF_UNBEKANNT, HTTP_NICHT_BERECHTIGT],
  ["telnyx", "POST", "/v2/texml/Accounts/konto_wege/Calls/sid_wege", HTTP_OK, feld("/sid", "sid_wege"), HTTP_NICHT_BERECHTIGT],
  ["telnyx", "GET", "/v2/available_phone_numbers", HTTP_OK, feld("/data/0/record_type", "available_phone_number"), HTTP_NICHT_BERECHTIGT],
  ["telnyx", "GET", "/v2/number_orders", HTTP_OK, TELNYX_LEERE_SEITE, HTTP_NICHT_BERECHTIGT],
  ["telnyx", "POST", "/v2/number_orders", HTTP_UNGUELTIG, feld("/errors/0/title", "phone_numbers fehlt"), HTTP_NICHT_BERECHTIGT],
  ["telnyx", "GET", "/v2/phone_numbers", HTTP_OK, TELNYX_LEERE_SEITE, HTTP_NICHT_BERECHTIGT],
  ["telnyx", "DELETE", "/v2/phone_numbers/nummer_wege", HTTP_NICHT_GEFUNDEN, feld("/errors/0/title", "Nummer unbekannt"), HTTP_NICHT_BERECHTIGT],
  ["telnyx", "GET", "/v2/detail_records", HTTP_OK, TELNYX_LEERE_SEITE, HTTP_NICHT_BERECHTIGT],
  ["telnyx", "GET", "/v2/invoices", HTTP_OK, TELNYX_LEERE_SEITE, HTTP_NICHT_BERECHTIGT],
  ["telnyx", "POST", "/v2/messages", HTTP_OK, feld("/data/record_type", "message"), HTTP_NICHT_BERECHTIGT],
  ["elevenlabs", "POST", "/v1/text-to-speech/stimme_wege/stream", HTTP_OK, inhaltstyp("audio/mpeg"), HTTP_OK],
  ["elevenlabs", "GET", "/v1/convai/conversations", HTTP_OK, feld("/has_more", false), HTTP_OK],
  ["elevenlabs", "GET", "/v1/convai/conversations/conv_wege", HTTP_NICHT_GEFUNDEN, feld("/detail", "unbekanntes Gespraech"), HTTP_NICHT_GEFUNDEN],
  ["elevenlabs", "DELETE", "/v1/convai/conversations/conv_wege", HTTP_NICHT_GEFUNDEN, feld("/detail", "unbekanntes Gespraech"), HTTP_NICHT_BERECHTIGT],
  ["elevenlabs", "GET", "/v1/convai/phone-numbers", HTTP_OK, feld("/length", 0), HTTP_OK],
  ["elevenlabs", "POST", "/v1/convai/phone-numbers", HTTP_OK, feld("/phone_number_id", /^phnum_/), HTTP_NICHT_BERECHTIGT],
  ["elevenlabs", "GET", "/v1/convai/phone-numbers/nummer_wege", HTTP_NICHT_GEFUNDEN, ELEVENLABS_UNBEKANNT, HTTP_NICHT_GEFUNDEN],
  ["elevenlabs", "PATCH", "/v1/convai/phone-numbers/nummer_wege", HTTP_NICHT_GEFUNDEN, ELEVENLABS_UNBEKANNT, HTTP_NICHT_BERECHTIGT],
  ["elevenlabs", "DELETE", "/v1/convai/phone-numbers/nummer_wege", HTTP_NICHT_GEFUNDEN, ELEVENLABS_UNBEKANNT, HTTP_NICHT_BERECHTIGT],
  ["elevenlabs", "GET", "/v1/convai/settings", HTTP_OK, inhaltstyp("application/json"), HTTP_OK],
  ["elevenlabs", "GET", "/v1/convai/secrets", HTTP_OK, feld("/secrets/length", 0), HTTP_OK],
  ["elevenlabs", "POST", "/v1/convai/secrets", HTTP_OK, feld("/secret_id", /^secret_/), HTTP_NICHT_BERECHTIGT],
  ["elevenlabs", "PATCH", "/v1/convai/secrets/geheimnis_wege", HTTP_NICHT_GEFUNDEN, ELEVENLABS_UNBEKANNT, HTTP_NICHT_BERECHTIGT],
  ["elevenlabs", "GET", "/v1/convai/agents/agent_wege", HTTP_OK, feld("/agent_id", "agent_wege"), HTTP_OK],
  ["elevenlabs", "PATCH", "/v1/convai/agents/agent_wege", HTTP_OK, feld("/agent_id", "agent_wege"), HTTP_NICHT_BERECHTIGT],
  ["anthropic", "POST", "/v1/messages", HTTP_OK, feld("/type", "message"), HTTP_OK],
  ["workos", "GET", "/user_management/authorize", HTTP_UNGUELTIG, feld("/fehler", "redirect_uri fehlt"), HTTP_UNGUELTIG],
  ["workos", "POST", "/user_management/authenticate", HTTP_UNGUELTIG, feld("/fehler", "invalid_grant"), HTTP_UNGUELTIG],
  ["workos", "GET", "/user_management/sessions/logout", HTTP_OK, OHNE_KOERPER, HTTP_OK],
  ["workos", "GET", "/user_management/users/nutzer_wege", HTTP_NICHT_GEFUNDEN, feld("/fehler", "Nutzer unbekannt"), HTTP_NICHT_GEFUNDEN],
  ["workos", "PUT", "/user_management/users/nutzer_wege", HTTP_NICHT_GEFUNDEN, feld("/fehler", "Nutzer unbekannt"), HTTP_NICHT_GEFUNDEN],
  ["workos", "GET", "/user_management/users", HTTP_OK, feld("/object", "list"), HTTP_OK],
  ["workos", "POST", "/user_management/users", HTTP_NICHT_VERARBEITBAR, feld("/code", "invalid_request_parameters"), HTTP_NICHT_VERARBEITBAR],
  ["workos", "GET", "/user_management/users/external_id/cus_wege", HTTP_NICHT_GEFUNDEN, feld("/fehler", "Nutzer unbekannt"), HTTP_NICHT_GEFUNDEN],
  ["workos", "GET", "/.well-known/openid-configuration", HTTP_OK, feld("/response_types_supported/0", "code"), HTTP_OK],
  ["workos", "GET", "/.well-known/oauth-authorization-server", HTTP_OK, feld("/response_types_supported/0", "code"), HTTP_OK],
  ["workos", "GET", "/jwks", HTTP_OK, feld("/keys/0/kty", "RSA"), HTTP_OK],
  ["workos", "GET", "/oauth/authorize", HTTP_UNGUELTIG, feld("/error", "invalid_request"), HTTP_UNGUELTIG],
  ["workos", "POST", "/oauth/token", HTTP_UNGUELTIG, feld("/error", "invalid_grant"), HTTP_UNGUELTIG],
  ["stripe", "POST", "/v1/customers", HTTP_OK, feld("/object", "customer"), HTTP_NICHT_BERECHTIGT],
  ["stripe", "POST", "/v1/customers/cus_wege", HTTP_NICHT_GEFUNDEN, STRIPE_FEHLT, HTTP_NICHT_BERECHTIGT],
  ["stripe", "POST", "/ersatz/kasse-bezahlen", HTTP_UNGUELTIG, inhaltstyp("application/json"), HTTP_NICHT_BERECHTIGT],
  ["stripe", "POST", "/v1/checkout/sessions", HTTP_UNGUELTIG, feld("/error/message", "Kunde fehlt oder Speicher voll"), HTTP_NICHT_BERECHTIGT],
  ["stripe", "GET", "/v1/checkout/sessions", HTTP_OK, feld("/object", "list"), HTTP_NICHT_BERECHTIGT],
  ["stripe", "GET", "/v1/checkout/sessions/cs_wege", HTTP_NICHT_GEFUNDEN, STRIPE_FEHLT, HTTP_NICHT_BERECHTIGT],
  ["stripe", "POST", "/v1/checkout/sessions/cs_wege", HTTP_NICHT_GEFUNDEN, STRIPE_FEHLT, HTTP_NICHT_BERECHTIGT],
  ["stripe", "POST", "/v1/checkout/sessions/cs_wege/expire", HTTP_UNGUELTIG, inhaltstyp("application/json"), HTTP_NICHT_BERECHTIGT],
  ["stripe", "POST", "/v1/billing_portal/sessions", HTTP_OK, feld("/object", "billing_portal.session"), HTTP_NICHT_BERECHTIGT],
  ["stripe", "GET", "/v1/subscriptions", HTTP_OK, feld("/object", "list"), HTTP_NICHT_BERECHTIGT],
  ["stripe", "GET", "/v1/subscriptions/sub_wege", HTTP_NICHT_GEFUNDEN, STRIPE_FEHLT, HTTP_NICHT_BERECHTIGT],
  ["stripe", "GET", "/v1/events", HTTP_OK, feld("/object", "list"), HTTP_NICHT_BERECHTIGT],
  ["stripe", "GET", "/v1/payment_methods/pm_wege", HTTP_NICHT_GEFUNDEN, STRIPE_FEHLT, HTTP_NICHT_BERECHTIGT],
  ["stripe", "GET", "/v1/prices/price_wege", HTTP_OK, feld("/object", "price"), HTTP_NICHT_BERECHTIGT],
  ["exa", "POST", "/search", HTTP_OK, feld("/results/0/url", "https://exa.ersatz.invalid/oeffnungszeiten"), HTTP_OK],
]);

const FEHLGRIFFE = Object.freeze([
  ["POST", "/v2/calls/cc_callee_wege/actions/transfer", HTTP_NICHT_UMGESETZT],
  ["POST", "/v2/calls/cc_callee_a/b/actions/transfer", HTTP_NICHT_UMGESETZT],
  ["POST", "/v2/calls/cc_callee_a/b/actions/hangup", HTTP_NICHT_UMGESETZT],
  ["POST", "/v2/calls/fremd/actions/playback_start", HTTP_NICHT_BERECHTIGT],
  ["GET", "/v2/calls", HTTP_NICHT_UMGESETZT],
  ["PUT", "/v1/customers", HTTP_NICHT_UMGESETZT],
  ["POST", "/v1/convai/agents/agent_wege", HTTP_NICHT_UMGESETZT],
  ["PATCH", "/v1/convai/settings", HTTP_NICHT_UMGESETZT],
]);

const koerperFuer = (methode, pfad) => {
  if (methode === "GET" || methode === "DELETE") return undefined;
  return pfad === "/v1/messages" ? NACHRICHT : "{}";
};

const zeigerWert = (wert, zeiger) => zeiger.split("/").slice(1).reduce((stelle, schluessel) => stelle?.[schluessel], wert);

async function rufe(ersatz, { methode, pfad, kopf }) {
  const antwort = await ersatz.hole(pfad, { method: methode, headers: { "content-type": "application/json", ...kopf }, body: koerperFuer(methode, pfad), redirect: "manual" });
  const text = await antwort.text();
  const kopfzeile = antwort.headers.get("content-type") ?? "";
  const art = kopfzeile.split(";")[0].trim();
  return { status: antwort.status, art, koerper: art === "application/json" ? JSON.parse(text) : text };
}

function pruefeMerkmal(weg, antwort, merkmal) {
  if (merkmal.ohneKoerper) {
    assert.equal(antwort.art, "", `${weg} antwortet ohne content-type, weil die Beschreibung des Anbieters keinen Koerper nennt`);
    assert.equal(antwort.koerper, "", `${weg} antwortet ohne Koerper, weil die Beschreibung des Anbieters keinen nennt`);
    return;
  }
  if (merkmal.art) {
    assert.equal(antwort.art, merkmal.art, `${weg} antwortet mit content-type ${merkmal.art} wie in der Liste`);
    return;
  }
  const wert = zeigerWert(antwort.koerper, merkmal.zeiger);
  if (merkmal.wert instanceof RegExp) assert.match(String(wert), merkmal.wert, `${weg} liefert unter ${merkmal.zeiger} einen Wert der Form ${merkmal.wert} wie in der Liste`);
  else assert.deepEqual(wert, merkmal.wert, `${weg} liefert unter ${merkmal.zeiger} den Wert ${JSON.stringify(merkmal.wert)} wie in der Liste`);
}

test("ERSATZ-WEGE-1: jeder Weg, den der Ersatz beantwortet, antwortet mit Zugang und Fehlerquote 0 mit dem Status und der Koerperform aus der Liste und steht nicht unter unbekanntePfade", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  for (const [dienst, methode, pfad, status, merkmal] of BEANTWORTETE_WEGE) {
    const weg = `${dienst} ${methode} ${pfad}`;
    const antwort = await rufe(ersatz, { methode, pfad, kopf: VOLLER_ZUGANG });
    assert.equal(antwort.status, status, `${weg} antwortet mit Zugang ${status} wie in der Liste`);
    pruefeMerkmal(weg, antwort, merkmal);
  }
  assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "kein beantworteter Weg erscheint unter unbekanntePfade von GET /status");
});

test("ERSATZ-WEGE-2: Fehlgriffe neben den Wegen der Liste (auch eine Telnyx-Aktion mit Schraegstrich in der Kennung) antworten mit Zugang und Fehlerquote 0 mit 501 und stehen je einmal unter unbekanntePfade", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  for (const [methode, pfad] of FEHLGRIFFE) {
    const antwort = await rufe(ersatz, { methode, pfad, kopf: VOLLER_ZUGANG });
    assert.equal(antwort.status, HTTP_NICHT_UMGESETZT, `${methode} ${pfad} setzt der Ersatz nicht um und antwortet 501`);
    assert.equal(antwort.koerper.fehler, NICHT_UMGESETZT, `${methode} ${pfad} nennt im Koerper, dass der Ersatz ihn nicht umsetzt`);
  }
  const erwartet = FEHLGRIFFE.map(([methode, pfad]) => ({ methode, pfad, anzahl: 1 }));
  assert.deepEqual((await ersatz.status()).unbekanntePfade, erwartet, "jeder Fehlgriff steht mit Methode, Pfad und Anzahl 1 unter unbekanntePfade von GET /status");
});

test("ERSATZ-WEGE-3: ohne Zugang antwortet jeder Weg mit dem Status aus der Liste, und unter unbekanntePfade steht nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  for (const [dienst, methode, pfad, , , statusOhneZugang] of BEANTWORTETE_WEGE) {
    const antwort = await rufe(ersatz, { methode, pfad, kopf: OHNE_ZUGANG });
    assert.equal(antwort.status, statusOhneZugang, `${dienst} ${methode} ${pfad} antwortet ohne Zugang ${statusOhneZugang} wie in der Liste`);
    if (statusOhneZugang === HTTP_NICHT_BERECHTIGT) assert.equal(antwort.koerper.fehler, ZUGANG_FEHLT, `${dienst} ${methode} ${pfad} nennt ohne Zugang den fehlenden Zugang`);
  }
  assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "Anfragen ohne Zugang auf beantwortete Wege erscheinen nicht unter unbekanntePfade");
});

test("ERSATZ-WEGE-4: Fehlgriffe ohne Zugang, Weiche nur aus der Liste: was zu keinem Weg der Liste passt, antwortet 501 mit Eintrag unter unbekanntePfade, eine Telnyx-Aktion der Liste mit fremder Kennung 401 ohne Eintrag", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  for (const [methode, pfad, statusOhneZugang] of FEHLGRIFFE) {
    const antwort = await rufe(ersatz, { methode, pfad, kopf: OHNE_ZUGANG });
    assert.equal(antwort.status, statusOhneZugang, `${methode} ${pfad} antwortet ohne Zugang ${statusOhneZugang}, weil die Weiche nur aus der Liste der Wege entscheidet`);
    const fehler = statusOhneZugang === HTTP_NICHT_BERECHTIGT ? ZUGANG_FEHLT : NICHT_UMGESETZT;
    assert.equal(antwort.koerper.fehler, fehler, `${methode} ${pfad} nennt ohne Zugang im Koerper: ${fehler}`);
  }
  const erwartet = FEHLGRIFFE.filter(([, , status]) => status === HTTP_NICHT_UMGESETZT).map(([methode, pfad]) => ({ methode, pfad, anzahl: 1 }));
  assert.deepEqual((await ersatz.status()).unbekanntePfade, erwartet, "ohne Zugang stehen nur die Fehlgriffe, die zu keinem Weg der Liste passen, je einmal unter unbekanntePfade, die Telnyx-Aktion mit fremder Kennung (401) nicht");
});

test("ERSATZ-WEGE-5: ein Pfad unter /v2, der zu keinem Weg der Liste passt, antwortet ohne Zugang 501 ohne die Wartezeit von Telnyx und steht unter unbekanntePfade", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t, { ERSATZ_WARTEZEIT_MS_TELNYX: String(GEHALTENE_TELNYX_WARTEZEIT_MS) });
  const antwort = await rufe(ersatz, { methode: "GET", pfad: UNBEKANNTER_TELNYX_PFAD, kopf: OHNE_ZUGANG }).catch((fehler) =>
    assert.fail(`GET ${UNBEKANNTER_TELNYX_PFAD} antwortet sofort mit 501, nicht erst nach der Wartezeit von Telnyx (${GEHALTENE_TELNYX_WARTEZEIT_MS} ms); bekam ${fehler.message}`),
  );
  assert.equal(antwort.status, HTTP_NICHT_UMGESETZT, `GET ${UNBEKANNTER_TELNYX_PFAD} antwortet ohne Zugang 501 ohne Zugangspruefung`);
  assert.equal(antwort.koerper.fehler, NICHT_UMGESETZT, `GET ${UNBEKANNTER_TELNYX_PFAD} nennt im Koerper, dass der Ersatz ihn nicht umsetzt`);
  assert.deepEqual((await ersatz.status()).unbekanntePfade, [{ methode: "GET", pfad: UNBEKANNTER_TELNYX_PFAD, anzahl: 1 }], `GET ${UNBEKANNTER_TELNYX_PFAD} steht einmal unter unbekanntePfade`);
});

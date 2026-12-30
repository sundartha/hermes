import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import {
  ELEVENLABS_MELDUNGEN_GEHEIMNIS,
  ERSATZ_OIDC_CLIENT_GEHEIMNIS,
  ERSATZ_SIP_PASSWORT,
  ERSATZ_STRIPE_TESTGEHEIMNIS,
  ERSATZ_WERKZEUG_TOKEN,
  ERSATZ_ZUGANG_TESTWERT,
  STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { BASE_ENV, mcpPost, PLAN_PRICE_BOOT_ENV, readRpcMessage, toolCall } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { ZUGANGS_KOPF } from "./ersatz-starten.js";
import { KASSE_BEREIT, KASSE_BEZAHLEN, KASSE_OEFFNEN, KASSE_RUECKKEHR } from "./kasse-attrappe.mjs";

export const HTTP_OK = 200;
export const HTTP_WEITERLEITUNG = 302;
const PKCE_BYTES = 32;
export const KURZE_GESPRAECHE = Object.freeze({ gespraechMs: 1000 });
const ERGEBNIS_ABFRAGE_MS = "200";

export const CLIENT_ID = "client_ersatz_kundenweg";
const AGENT_ID = "agent_ersatz_kundenweg";
const TARIF = "starter";
const EINRICHTUNG_PREIS = "price_test_einrichtung_kundenweg";
const ZIEL = "+4915112340888";
const AUFTRAG = "Ich möchte einen Tisch für zwei Personen am Freitagabend reservieren";
export const SPRACHE = "de";
export const RUECKRUF = "http://127.0.0.1:9/mcp-rueckruf";
const MCP_SCOPES = "openid email offline_access";
const MCP_RESSOURCE = `${BASE_ENV.PUBLIC_URL}/mcp`;

const NUMMER_AKTIV = "active";
const SITZUNGS_COOKIE = "__Host-session";
const LOGIN_PFAD = "/auth/login";
const ZUSTAND_PFAD = "/api/self-service/state";
const DISCOVERY_PFAD = "/.well-known/openid-configuration";

export function hermesUmgebung(ersatz, telnyxSchluessel) {
  return {
    MULTI_TENANT: "true",
    SELF_SERVICE_ENABLED: "true",
    DEV_LOGIN_ENABLED: "false",
    SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
    OIDC_CLIENT_ID: CLIENT_ID,
    OIDC_CLIENT_SECRET: ERSATZ_OIDC_CLIENT_GEHEIMNIS,
    WORKOS_API_BASE: ersatz.url,
    MCP_AUTH: "oauth",
    OAUTH_ISSUER_URL: ersatz.url,
    STRIPE_API_BASE: ersatz.url,
    STRIPE_SECRET_KEY: ERSATZ_ZUGANG_TESTWERT,
    STRIPE_PUBLISHABLE_KEY: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
    STRIPE_WEBHOOK_SECRET: ERSATZ_STRIPE_TESTGEHEIMNIS,
    ...PLAN_PRICE_BOOT_ENV,
    STRIPE_NUMBER_SETUP_PRICE_ID: EINRICHTUNG_PREIS,
    PROVISIONING_ENABLED: "true",
    TELNYX_API_BASE: ersatz.url,
    TELNYX_API_KEY: ERSATZ_ZUGANG_TESTWERT,
    TELNYX_PUBLIC_KEY: telnyxSchluessel,
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_kundenweg",
    TELNYX_CONNECTION_ID: "conn_kundenweg",
    TELNYX_ACCOUNT_SID: "acct_kundenweg",
    TELNYX_SIP_TRUNK_USERNAME: "sip-kundenweg",
    TELNYX_SIP_TRUNK_PASSWORD: ERSATZ_SIP_PASSWORT,
    ELEVENLABS_API_BASE: ersatz.url,
    ELEVENLABS_API_KEY: ERSATZ_ZUGANG_TESTWERT,
    ELEVENLABS_AGENT_ID: AGENT_ID,
    ELEVENLABS_TOOL_TOKEN: ERSATZ_WERKZEUG_TOKEN,
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    ELEVENLABS_NUMBER_REGISTRATION_ENABLED: "true",
    ELEVENLABS_RESULT_POLL_MS: ERGEBNIS_ABFRAGE_MS,
    ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS,
    ANTHROPIC_BASE_URL: ersatz.url,
    EXA_API_BASE: ersatz.url,
  };
}

export function ersatzUmgebung(hermesAdresse) {
  return {
    HERMES_ADRESSE: hermesAdresse,
    ELEVENLABS_AGENT_ID: AGENT_ID,
    ELEVENLABS_INIT_WEBHOOK_TOKEN: BASE_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN,
    ELEVENLABS_TOOL_TOKEN: ERSATZ_WERKZEUG_TOKEN,
    ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS,
  };
}

const cookiePaare = (antwort) => antwort.headers.getSetCookie().map((eintrag) => eintrag.split(";")[0]);
export const nichtLeer = (text) => typeof text === "string" && text.trim().length > 0;

export async function meldeBeiHermesAn(hermes, ersatz, email) {
  const start = await hermes(LOGIN_PFAD);
  await start.arrayBuffer();
  assert.equal(start.status, HTTP_WEITERLEITUNG, "der Login-Eingang von Hermes leitet zum WorkOS-Ersatz weiter");
  const zumErsatz = new URL(start.headers.get("location"));
  assert.equal(zumErsatz.origin, ersatz.url, "Hermes leitet auf den Ersatz unter WORKOS_API_BASE");
  zumErsatz.searchParams.set("login_hint", email);
  const vomErsatz = await abrufMitFrist(zumErsatz, { redirect: "manual" });
  await vomErsatz.arrayBuffer();
  assert.equal(vomErsatz.status, HTTP_WEITERLEITUNG, "der Ersatz leitet sofort zurück zu Hermes");
  const zurueck = new URL(vomErsatz.headers.get("location"));
  const rueckruf = await hermes(`${zurueck.pathname}${zurueck.search}`, { headers: { cookie: cookiePaare(start).join("; ") } });
  await rueckruf.arrayBuffer();
  const sitzung = cookiePaare(rueckruf).find((paar) => paar.startsWith(`${SITZUNGS_COOKIE}=`) && paar.length > SITZUNGS_COOKIE.length + 1);
  assert.ok(sitzung, "nach Login über WorkOS und Rückleitung ist das Sitzungs-Cookie gesetzt");
  return sitzung;
}

async function gelesen(antwort, status, schritt) {
  const text = await antwort.text();
  assert.equal(antwort.status, status, `${schritt} soll ${status} antworten, war ${antwort.status}: ${text.slice(0, 200)}`);
  return text;
}

export async function bezahleUeberStripe(hermes, ersatz, sitzung) {
  const alsJson = (koerper, kopf) => ({ method: "POST", headers: { "content-type": "application/json", ...kopf }, body: JSON.stringify(koerper) });
  const geoeffnet = await hermes(KASSE_OEFFNEN, alsJson({ plan: TARIF, sprache: SPRACHE }, { cookie: sitzung }));
  const { kasse, zustimmung } = JSON.parse(await gelesen(geoeffnet, HTTP_OK, "die Kasse auf unserer Seite öffnen"));
  const cookie = [sitzung, ...cookiePaare(geoeffnet)].join("; ");
  const freigabe = await hermes(KASSE_BEREIT, alsJson({ kasse, sprache: SPRACHE, zustimmung: { fassung: zustimmung.fassung } }, { cookie }));
  await gelesen(freigabe, HTTP_OK, "der Bestellknopf");
  await gelesen(await ersatz.hole(KASSE_BEZAHLEN, alsJson({ kasse }, ZUGANGS_KOPF)), HTTP_OK, "das Bezahlen beim Stripe-Ersatz");
  const rueckkehr = await hermes(`${KASSE_RUECKKEHR}?${new URLSearchParams({ session_id: kasse, plan: TARIF })}`, { headers: { cookie } });
  await gelesen(rueckkehr, HTTP_WEITERLEITUNG, "die Rückkehr vom Bezahlen");
}

export async function zustand(hermes, sitzung) {
  const antwort = await hermes(ZUSTAND_PFAD, { headers: { cookie: sitzung } });
  const text = await antwort.text();
  return antwort.status === HTTP_OK ? JSON.parse(text) : null;
}

const b64url = (puffer) => puffer.toString("base64url");

export function neuesPkce() {
  const pruefwert = b64url(randomBytes(PKCE_BYTES));
  return { pruefwert, herausforderung: b64url(createHash("sha256").update(pruefwert).digest()) };
}

const lokalerPfad = (adresse) => {
  const url = new URL(adresse);
  return `${url.pathname}${url.search}`;
};

export async function meldeMcpClientAn(ersatz, email, ressource = MCP_RESSOURCE) {
  const dokument = await (await ersatz.hole(DISCOVERY_PFAD)).json();
  const pkce = neuesPkce();
  const abfrage = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: RUECKRUF,
    code_challenge: pkce.herausforderung,
    code_challenge_method: "S256",
    state: "zustand-kundenweg",
    scope: MCP_SCOPES,
    resource: ressource,
    login_hint: email,
  });
  const weiter = await ersatz.hole(`${new URL(dokument.authorization_endpoint).pathname}?${abfrage}`, { redirect: "manual" });
  await weiter.arrayBuffer();
  assert.equal(weiter.status, HTTP_WEITERLEITUNG, "der authorization_endpoint des Ausstellers leitet sofort mit Code weiter");
  const ziel = new URL(weiter.headers.get("location"));
  const code = ziel.searchParams.get("code");
  const antwort = await ersatz.hole(lokalerPfad(dokument.token_endpoint), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: pkce.pruefwert, redirect_uri: RUECKRUF, client_id: CLIENT_ID, resource: ressource }),
  });
  assert.equal(antwort.status, HTTP_OK, "der token_endpoint gibt dem MCP-Client ein Token");
  return (await antwort.json()).access_token;
}

const inhaltsText = (ergebnis) => (ergebnis?.content ?? []).map((teil) => teil.text).join("\n");

export async function werkzeug({ srv, token }, name, argumente) {
  const rpc = await readRpcMessage(await mcpPost(`${srv.localUrl}/mcp`, token, toolCall(name, argumente)));
  const text = rpc.error ? rpc.error.message : inhaltsText(rpc.result);
  return { fehler: Boolean(rpc.error) || rpc.result?.isError === true, text, daten: rpc.result?.structuredContent };
}

const ANRUF_ARGUMENTE = Object.freeze({ to: ZIEL, objective: `${AUFTRAG}.`, opening_sentence: satzAusAuftrag(AUFTRAG), language: SPRACHE });

export async function warteAufNummer(t, quellen, { hermes, sitzung }) {
  return warteBis(t, quellen, async () => {
    const stand = await zustand(hermes, sitzung);
    return stand?.agent?.numberStatus === NUMMER_AKTIV && nichtLeer(stand.agent.number) ? stand : null;
  });
}

export async function rufeAnBisErgebnis(t, quellen, mcp) {
  const start = await werkzeug(mcp, "place_call", ANRUF_ARGUMENTE);
  assert.equal(start.fehler, false, `place_call über MCP startet den Anruf: ${start.text}`);
  const callId = start.daten?.call_id;
  assert.ok(nichtLeer(callId), `place_call liefert eine call_id: ${start.text}`);
  return { callId, ergebnis: await warteAufErgebnis(t, quellen, { mcp, callId }) };
}

export async function warteAufErgebnis(t, quellen, { mcp, callId }) {
  const ergebnis = await warteBis(t, quellen, async () => {
    const antwort = await werkzeug(mcp, "get_call_result", { call_id: callId, language: SPRACHE });
    return !antwort.fehler && antwort.daten && !antwort.daten.result_pending ? antwort : null;
  });
  assert.ok(nichtLeer(ergebnis.daten.result_summary), `das Ergebnis kommt über MCP mit nicht leerer Zusammenfassung: ${ergebnis.text}`);
  return ergebnis;
}

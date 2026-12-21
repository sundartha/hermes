import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";

import { postgresAenderungen, postgresVorhanden, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import {
  ERSATZ_OIDC_CLIENT_GEHEIMNIS,
  ERSATZ_SIP_PASSWORT,
  ERSATZ_STRIPE_TESTGEHEIMNIS,
  ERSATZ_WERKZEUG_TOKEN,
  ERSATZ_ZUGANG_TESTWERT,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { BASE_ENV, mcpPost, PLAN_PRICE_BOOT_ENV, readRpcMessage, toolCall } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { starteDurchleitung, starteErsatz } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const ABGELEHNT = new Set([401, 403]);
const PKCE_BYTES = 32;
const GESPRAECH_MS = 1000;
const ERGEBNIS_ABFRAGE_MS = "200";

const CLIENT_ID = "client_ersatz_kundenweg";
const KUNDEN_MAIL = "kundin.kundenweg@last.invalid";
const AGENT_ID = "agent_ersatz_kundenweg";
const TARIF = "starter";
const EINRICHTUNG_PREIS = "price_test_einrichtung_kundenweg";
const ZIEL = "+4915112340888";
const AUFTRAG = "Ich möchte einen Tisch für zwei Personen am Freitagabend reservieren";
const SPRACHE = "de";
const RUECKRUF = "http://127.0.0.1:9/mcp-rueckruf";
const MCP_SCOPES = "openid email offline_access";
const MCP_RESSOURCE = `${BASE_ENV.PUBLIC_URL}/mcp`;

const SITZUNGS_COOKIE = "__Host-session";
const LOGIN_PFAD = "/auth/login";
const ZUSTAND_PFAD = "/api/self-service/state";
const CHECKOUT_START_PFAD = "/api/self-service/billing/setup-checkout";
const DISCOVERY_PFAD = "/.well-known/openid-configuration";
const STRIPE_MELDUNG_PFAD = "/webhooks/stripe";
const NUMMER_AKTIV = "active";
const WORKOS_AUTHORIZE_PFAD = "/user_management/authorize";
const WORKOS_AUTHENTICATE_PFAD = "/user_management/authenticate";
const WORKOS_NUTZER_PFAD = "/user_management/users";
const ERSATZ_KUNDENNAME = "Erika Lastkunde";

function hermesUmgebung(ersatz, telnyxSchluessel) {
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
    ANTHROPIC_BASE_URL: ersatz.url,
    EXA_API_BASE: ersatz.url,
  };
}

function ersatzUmgebung(hermesAdresse) {
  return {
    HERMES_ADRESSE: hermesAdresse,
    ELEVENLABS_AGENT_ID: AGENT_ID,
    ELEVENLABS_INIT_WEBHOOK_TOKEN: BASE_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN,
    ELEVENLABS_TOOL_TOKEN: ERSATZ_WERKZEUG_TOKEN,
    ERSATZ_GESPRAECH_MS: String(GESPRAECH_MS),
  };
}

const cookiePaare = (antwort) => antwort.headers.getSetCookie().map((eintrag) => eintrag.split(";")[0]);
const nichtLeer = (text) => typeof text === "string" && text.trim().length > 0;

async function meldeBeiHermesAn(hermes, ersatz) {
  const start = await hermes(LOGIN_PFAD);
  await start.arrayBuffer();
  assert.equal(start.status, HTTP_WEITERLEITUNG, "der Login-Eingang von Hermes leitet zum WorkOS-Ersatz weiter");
  const zumErsatz = new URL(start.headers.get("location"));
  assert.equal(zumErsatz.origin, ersatz.url, "Hermes leitet auf den Ersatz unter WORKOS_API_BASE");
  zumErsatz.searchParams.set("login_hint", KUNDEN_MAIL);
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

async function bezahleUeberStripe(hermes, sitzung) {
  const checkout = await hermes(CHECKOUT_START_PFAD, {
    method: "POST",
    headers: { cookie: sitzung, "content-type": "application/json" },
    body: JSON.stringify({ plan: TARIF }),
  });
  const text = await checkout.text();
  assert.equal(checkout.status, HTTP_OK, `${CHECKOUT_START_PFAD} soll über den Stripe-Ersatz 200 antworten, war ${checkout.status}: ${text.slice(0, 200)}`);
}

async function zustand(hermes, sitzung) {
  const antwort = await hermes(ZUSTAND_PFAD, { headers: { cookie: sitzung } });
  const text = await antwort.text();
  return antwort.status === HTTP_OK ? JSON.parse(text) : null;
}

const b64url = (puffer) => puffer.toString("base64url");

function neuesPkce() {
  const pruefwert = b64url(randomBytes(PKCE_BYTES));
  return { pruefwert, herausforderung: b64url(createHash("sha256").update(pruefwert).digest()) };
}

const lokalerPfad = (adresse) => {
  const url = new URL(adresse);
  return `${url.pathname}${url.search}`;
};

async function meldeMcpClientAn(ersatz) {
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
    resource: MCP_RESSOURCE,
    login_hint: KUNDEN_MAIL,
  });
  const weiter = await ersatz.hole(`${new URL(dokument.authorization_endpoint).pathname}?${abfrage}`, { redirect: "manual" });
  await weiter.arrayBuffer();
  assert.equal(weiter.status, HTTP_WEITERLEITUNG, "der authorization_endpoint des Ausstellers leitet sofort mit Code weiter");
  const ziel = new URL(weiter.headers.get("location"));
  const code = ziel.searchParams.get("code");
  const antwort = await ersatz.hole(lokalerPfad(dokument.token_endpoint), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: pkce.pruefwert, redirect_uri: RUECKRUF, client_id: CLIENT_ID, resource: MCP_RESSOURCE }),
  });
  assert.equal(antwort.status, HTTP_OK, "der token_endpoint gibt dem MCP-Client ein Token");
  return (await antwort.json()).access_token;
}

const inhaltsText = (ergebnis) => (ergebnis?.content ?? []).map((teil) => teil.text).join("\n");

async function werkzeug({ srv, token }, name, argumente) {
  const rpc = await readRpcMessage(await mcpPost(`${srv.localUrl}/mcp`, token, toolCall(name, argumente)));
  const text = rpc.error ? rpc.error.message : inhaltsText(rpc.result);
  return { fehler: Boolean(rpc.error) || rpc.result?.isError === true, text, daten: rpc.result?.structuredContent };
}

const ANRUF_ARGUMENTE = Object.freeze({ to: ZIEL, objective: `${AUFTRAG}.`, opening_sentence: satzAusAuftrag(AUFTRAG), language: SPRACHE });

test("ERSATZ-KUNDENWEG-1: ein neuer Kunde kommt gegen den Ersatz vom Login über WorkOS, Checkout, Nummernkauf und MCP-Anmeldung bis zum Anrufergebnis mit Zusammenfassung über MCP, ohne unbekannten Pfad", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const durchleitung = await starteDurchleitung(t);
  const ersatz = await starteErsatz(t, ersatzUmgebung(durchleitung.url));
  const telnyxSchluessel = (await (await ersatz.hole("/ersatz/telnyx-schluessel")).text()).trim();
  const db = await echteDatenbankMitRolle(t);
  const srv = await starteHermesAufEchtemPostgres(db.adresse, hermesUmgebung(ersatz, telnyxSchluessel));
  try {
    const aenderungen = await postgresAenderungen(t, db.adresse);
    durchleitung.zeigeAuf(srv.localUrl);
    const quellen = { quellen: [aenderungen, durchleitung.quelle], kind: srv.child, ausgabe: () => srv.stdout };
    const hermes = (pfad, optionen = {}) => abrufMitFrist(`${srv.localUrl}${pfad}`, { redirect: "manual", ...optionen });

    const sitzung = await meldeBeiHermesAn(hermes, ersatz);
    await bezahleUeberStripe(hermes, sitzung);
    const meldung = await warteBis(t, quellen, () => durchleitung.meldungen().find((eintrag) => eintrag.pfad === STRIPE_MELDUNG_PFAD && eintrag.status !== null));
    assert.equal(meldung.status, HTTP_OK, `Hermes nimmt die Checkout-Meldung des Ersatzes mit 200 an, war ${meldung.status}`);

    const mitNummer = await warteBis(t, quellen, async () => {
      const stand = await zustand(hermes, sitzung);
      return stand?.agent?.numberStatus === NUMMER_AKTIV && nichtLeer(stand.agent.number) ? stand : null;
    });
    const nummer = mitNummer.agent.number;
    assert.equal(mitNummer.agent.owner, ERSATZ_KUNDENNAME, "Hermes übernimmt beim Login über WorkOS den festen Vor- und Nachnamen des Ersatz-Nutzers als Namen des Kunden");

    const mcp = { srv, token: await meldeMcpClientAn(ersatz) };
    const start = await werkzeug(mcp, "place_call", ANRUF_ARGUMENTE);
    assert.equal(start.fehler, false, `place_call über MCP startet den Anruf: ${start.text}`);
    const callId = start.daten?.call_id;
    assert.ok(nichtLeer(callId), `place_call liefert eine call_id: ${start.text}`);

    const ergebnis = await warteBis(t, quellen, async () => {
      const antwort = await werkzeug(mcp, "get_call_result", { call_id: callId, language: SPRACHE });
      return !antwort.fehler && antwort.daten && !antwort.daten.result_pending ? antwort : null;
    });
    assert.ok(nichtLeer(ergebnis.daten.result_summary), `das Ergebnis kommt über MCP mit nicht leerer Zusammenfassung: ${ergebnis.text}`);

    const anrufe = await werkzeug(mcp, "list_calls", { language: SPRACHE });
    const eigener = (anrufe.daten?.calls ?? []).find((anruf) => anruf.id === callId);
    assert.ok(eigener, `der Anruf steht in der Anrufliste desselben Kunden über MCP: ${anrufe.text}`);

    const nachher = await zustand(hermes, sitzung);
    assert.equal(nachher?.agent?.number, nummer, "die Web-Sitzung aus dem WorkOS-Login gehört zum selben Kunden mit der gekauften Nummer");

    assert.deepEqual(durchleitung.meldungen().filter((eintrag) => ABGELEHNT.has(eintrag.status)), [], "Hermes lehnt keine Meldung des Ersatzes mit 401 oder 403 ab");
    assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "während des ganzen Kundenwegs ruft Hermes keinen Pfad auf, den der Ersatz nicht kennt");
  } finally {
    await srv.stop();
  }
});

async function workosLoginAmErsatz(ersatz) {
  const pkce = neuesPkce();
  const abfrage = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: RUECKRUF,
    provider: "authkit",
    code_challenge: pkce.herausforderung,
    code_challenge_method: "S256",
    state: "zustand-name",
    login_hint: KUNDEN_MAIL,
  });
  const weiter = await ersatz.hole(`${WORKOS_AUTHORIZE_PFAD}?${abfrage}`, { redirect: "manual" });
  await weiter.arrayBuffer();
  assert.equal(weiter.status, HTTP_WEITERLEITUNG, "authorize leitet sofort mit Code weiter");
  const ziel = new URL(weiter.headers.get("location"));
  const code = ziel.searchParams.get("code");
  const antwort = await ersatz.hole(WORKOS_AUTHENTICATE_PFAD, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ grant_type: "authorization_code", code, code_verifier: pkce.pruefwert, client_id: CLIENT_ID, client_secret: ERSATZ_OIDC_CLIENT_GEHEIMNIS }),
  });
  assert.equal(antwort.status, HTTP_OK, "authenticate mit dem Code aus authorize antwortet 200");
  return (await antwort.json()).user;
}

test("ERSATZ-KUNDENWEG-2: authenticate und users/{id} des WorkOS-Ersatzes liefern denselben festen, nicht leeren Vor- und Nachnamen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const angemeldet = await workosLoginAmErsatz(ersatz);
  assert.ok(nichtLeer(angemeldet?.first_name), `authenticate liefert einen nicht leeren first_name, war ${JSON.stringify(angemeldet?.first_name)}`);
  assert.ok(nichtLeer(angemeldet?.last_name), `authenticate liefert einen nicht leeren last_name, war ${JSON.stringify(angemeldet?.last_name)}`);
  const nachgeschlagen = await ersatz.hole(`${WORKOS_NUTZER_PFAD}/${encodeURIComponent(angemeldet.id)}`);
  assert.equal(nachgeschlagen.status, HTTP_OK, "users/{id} kennt den angemeldeten Nutzer");
  const nutzer = await nachgeschlagen.json();
  assert.equal(nutzer.first_name, angemeldet.first_name, "users/{id} liefert denselben first_name wie authenticate");
  assert.equal(nutzer.last_name, angemeldet.last_name, "users/{id} liefert denselben last_name wie authenticate");
});

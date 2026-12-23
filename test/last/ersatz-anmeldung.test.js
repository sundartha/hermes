import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import test from "node:test";

import { createLocalJWKSet, decodeJwt, generateKeyPair, jwtVerify, SignJWT } from "jose";

import { postgresVorhanden, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist, mitAntwortfrist } from "../gemeinsam/antwortfrist.mjs";
import { ERSATZ_OIDC_CLIENT_GEHEIMNIS, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { BASE_ENV, mcpPost } from "../helpers.js";
import { starteErsatz } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 60_000;
const HERMES_ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_UNGUELTIG = 400;
const HTTP_NICHT_ANGEMELDET = 401;
const PKCE_BYTES = 32;

const AUTHORIZE_PFAD = "/user_management/authorize";
const AUTHENTICATE_PFAD = "/user_management/authenticate";
const NUTZER_PFAD = "/user_management/users";
const DISCOVERY_PFADE = ["/.well-known/openid-configuration", "/.well-known/oauth-authorization-server"];
const OEFFENTLICHE_ADRESSE = "https://ersatz.example.test";
const CLIENT_ID = "client_ersatz_anmeldung";
const RUECKRUF = "http://127.0.0.1:9/rueckruf";
const KUNDEN_MAIL = "kundin.anmeldung@last.invalid";
const MCP_SCOPES = "openid email offline_access";
const MCP_RESSOURCE = `${BASE_ENV.PUBLIC_URL}/mcp`;
const HERMES_LOGIN_PFAD = "/auth/login";
const BILLING_STATUS_PFAD = "/api/self-service/billing/status";
const SITZUNGS_COOKIE = "__Host-session";
const FREMDER_HOST = "fremd.example.invalid";

const b64url = (puffer) => puffer.toString("base64url");

function neuesPkce() {
  const pruefwert = b64url(randomBytes(PKCE_BYTES));
  return { pruefwert, herausforderung: b64url(createHash("sha256").update(pruefwert).digest()) };
}

const lokal = (ersatz, adresse) => {
  const url = new URL(adresse);
  return `${ersatz.url}${url.pathname}${url.search}`;
};

async function discovery(ersatz, pfad = DISCOVERY_PFADE[0]) {
  const antwort = await ersatz.hole(pfad);
  assert.equal(antwort.status, HTTP_OK, `GET ${pfad} antwortet 200`);
  return antwort.json();
}

async function workosLogin(ersatz, { email = KUNDEN_MAIL, state = "zustand-workos-1" } = {}) {
  const pkce = neuesPkce();
  const abfrage = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: RUECKRUF,
    provider: "authkit",
    code_challenge: pkce.herausforderung,
    code_challenge_method: "S256",
    state,
    login_hint: email,
  });
  const weiter = await ersatz.hole(`${AUTHORIZE_PFAD}?${abfrage}`, { redirect: "manual" });
  await weiter.arrayBuffer();
  assert.equal(weiter.status, HTTP_WEITERLEITUNG, "authorize leitet sofort mit 302 weiter");
  const ziel = new URL(weiter.headers.get("location"));
  const code = ziel.searchParams.get("code");
  const antwort = await ersatz.hole(AUTHENTICATE_PFAD, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ grant_type: "authorization_code", code, code_verifier: pkce.pruefwert, client_id: CLIENT_ID, client_secret: ERSATZ_OIDC_CLIENT_GEHEIMNIS }),
  });
  assert.equal(antwort.status, HTTP_OK, "authenticate mit dem Code aus authorize antwortet 200");
  return { ziel, state, daten: await antwort.json() };
}

async function holeMcpCode(ersatz, dokument, { email = KUNDEN_MAIL, pkce = neuesPkce(), state = "zustand-mcp-1", ressource = MCP_RESSOURCE } = {}) {
  const abfrage = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: RUECKRUF,
    code_challenge: pkce.herausforderung,
    code_challenge_method: "S256",
    state,
    scope: MCP_SCOPES,
    resource: ressource,
    login_hint: email,
  });
  const weiter = await ersatz.hole(`${new URL(lokal(ersatz, dokument.authorization_endpoint)).pathname}?${abfrage}`, { redirect: "manual" });
  await weiter.arrayBuffer();
  assert.equal(weiter.status, HTTP_WEITERLEITUNG, "authorization_endpoint leitet sofort mit 302 weiter");
  const ziel = new URL(weiter.headers.get("location"));
  assert.equal(ziel.searchParams.get("state"), state, "authorization_endpoint gibt state unverändert zurück");
  return { code: ziel.searchParams.get("code"), pkce };
}

function loeseCodeEin(ersatz, dokument, { code, pruefwert, ressource = MCP_RESSOURCE }) {
  return ersatz.hole(new URL(lokal(ersatz, dokument.token_endpoint)).pathname, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: pruefwert, redirect_uri: RUECKRUF, client_id: CLIENT_ID, resource: ressource }),
  });
}

async function mcpToken(ersatz, optionen = {}) {
  const dokument = await discovery(ersatz);
  const { code, pkce } = await holeMcpCode(ersatz, dokument, optionen);
  const antwort = await loeseCodeEin(ersatz, dokument, { code, pruefwert: pkce.pruefwert, ressource: optionen.ressource });
  assert.equal(antwort.status, HTTP_OK, "token_endpoint gibt für Code und passenden PKCE-Prüfwert ein Token aus");
  const daten = await antwort.json();
  assert.equal(typeof daten.access_token, "string", "token_endpoint liefert access_token");
  return daten.access_token;
}

function holeMitFremdemHost(ersatz, pfad) {
  return new Promise((fertig, fehlschlag) => {
    const anfrage = mitAntwortfrist(
      http.request(`${ersatz.url}${pfad}`, { headers: { host: FREMDER_HOST, "x-forwarded-host": FREMDER_HOST, "x-forwarded-proto": "http" } }),
    );
    anfrage.once("response", (antwort) => {
      const teile = [];
      antwort.on("data", (teil) => teile.push(teil));
      antwort.on("end", () => fertig({ status: antwort.statusCode, daten: JSON.parse(Buffer.concat(teile).toString()) }));
    });
    anfrage.on("error", fehlschlag);
    anfrage.end();
  });
}

test("ERSATZ-WORKOS-1: authorize leitet mit code und unverändertem state auf redirect_uri, authenticate liefert den verifizierten Nutzer und ein access_token mit sid", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const { ziel, state, daten } = await workosLogin(ersatz, { state: "zustand mit/sonder&zeichen" });
  assert.equal(`${ziel.origin}${ziel.pathname}`, RUECKRUF, "authorize leitet auf die redirect_uri der Anfrage");
  assert.ok(ziel.searchParams.get("code"), "die Weiterleitung trägt einen code");
  assert.equal(ziel.searchParams.get("state"), state, "die Weiterleitung trägt den state unverändert");
  assert.equal(typeof daten.user?.id, "string", "authenticate liefert user.id");
  assert.ok(daten.user.id.length > 0, "user.id ist nicht leer");
  assert.equal(daten.user.email, KUNDEN_MAIL, "authenticate liefert die E-Mail aus login_hint");
  assert.equal(daten.user.email_verified, true, "authenticate liefert email_verified: true");
  const sid = decodeJwt(daten.access_token).sid;
  assert.equal(typeof sid, "string", "access_token trägt das Feld sid");
  assert.ok(sid.length > 0, "sid ist nicht leer");
});

test("ERSATZ-WORKOS-2: GET /user_management/users/{id} liefert denselben Nutzer, auch nach einem Neustart des Ersatzes", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersterLauf = await starteErsatz(t);
  const { daten } = await workosLogin(ersterLauf);
  const vorher = await ersterLauf.hole(`${NUTZER_PFAD}/${encodeURIComponent(daten.user.id)}`);
  assert.equal(vorher.status, HTTP_OK, "users/{id} kennt den angemeldeten Nutzer");
  const nutzerVorher = await vorher.json();
  assert.equal(nutzerVorher.id, daten.user.id);
  assert.equal(nutzerVorher.email, KUNDEN_MAIL);
  await ersterLauf.stoppe();

  const zweiterLauf = await starteErsatz(t);
  const nachher = await zweiterLauf.hole(`${NUTZER_PFAD}/${encodeURIComponent(daten.user.id)}`);
  assert.equal(nachher.status, HTTP_OK, "users/{id} kennt den Nutzer auch nach einem Neustart (ein 404 hieße für Hermes: Nutzer gelöscht)");
  const nutzerNachher = await nachher.json();
  assert.equal(nutzerNachher.id, daten.user.id);
  assert.equal(nutzerNachher.email, KUNDEN_MAIL);
});

test("ERSATZ-OAUTH-1: beide Discovery-Dokumente nennen issuer, jwks_uri, authorization_endpoint und token_endpoint, /jwks liefert einen RS256-Schlüssel", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  for (const pfad of DISCOVERY_PFADE) {
    const dokument = await discovery(ersatz, pfad);
    for (const feld of ["issuer", "jwks_uri", "authorization_endpoint", "token_endpoint"]) {
      assert.equal(typeof dokument[feld], "string", `${pfad} nennt ${feld}`);
      assert.ok(dokument[feld].length > 0, `${pfad}: ${feld} ist nicht leer`);
    }
  }
  const antwort = await ersatz.hole("/jwks");
  assert.equal(antwort.status, HTTP_OK, "GET /jwks antwortet 200");
  const { keys } = await antwort.json();
  assert.ok(Array.isArray(keys) && keys.some((schluessel) => schluessel.kty === "RSA" && schluessel.alg === "RS256"), "/jwks enthält einen RSA-Schlüssel mit alg RS256");
});

test("ERSATZ-OAUTH-2: mit ERSATZ_ADRESSE stehen issuer und alle Endpunkte unter dieser Adresse und das Token trägt sie als iss, gleich welcher Host angefragt wird", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t, { ERSATZ_ADRESSE: OEFFENTLICHE_ADRESSE });
  for (const pfad of DISCOVERY_PFADE) {
    const { status, daten } = await holeMitFremdemHost(ersatz, pfad);
    assert.equal(status, HTTP_OK, `GET ${pfad} mit fremdem Host antwortet 200`);
    assert.equal(daten.issuer, OEFFENTLICHE_ADRESSE, `${pfad}: issuer ist genau ERSATZ_ADRESSE, nicht Host oder Protokoll der Anfrage`);
    for (const feld of ["jwks_uri", "authorization_endpoint", "token_endpoint"]) {
      assert.ok(daten[feld].startsWith(`${OEFFENTLICHE_ADRESSE}/`), `${pfad}: ${feld} liegt unter ERSATZ_ADRESSE, ist ${daten[feld]}`);
    }
  }
  const token = await mcpToken(ersatz);
  assert.equal(decodeJwt(token).iss, OEFFENTLICHE_ADRESSE, "das MCP-Token trägt ERSATZ_ADRESSE als iss");
});

test("ERSATZ-OAUTH-6: mit PORT=0 und ohne ERSATZ_ADRESSE ist der issuer genau http://127.0.0.1:<wirklicher Port>, jwks_uri und token_endpoint sind dort erreichbar und das Token trägt ihn als iss", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t, { PORT: "0", ERSATZ_ADRESSE: undefined });
  for (const pfad of DISCOVERY_PFADE) {
    const dokument = await discovery(ersatz, pfad);
    assert.equal(dokument.issuer, ersatz.url, `${pfad}: issuer nennt den Port, auf dem der Ersatz wirklich lauscht`);
    for (const feld of ["jwks_uri", "authorization_endpoint", "token_endpoint"]) {
      assert.equal(new URL(dokument[feld]).origin, ersatz.url, `${pfad}: ${feld} liegt auf dem Port, auf dem der Ersatz wirklich lauscht`);
    }
    const schluessel = await abrufMitFrist(dokument.jwks_uri);
    await schluessel.arrayBuffer();
    assert.equal(schluessel.status, HTTP_OK, `${pfad}: jwks_uri antwortet 200`);
  }
  const token = await mcpToken(ersatz);
  assert.equal(decodeJwt(token).iss, ersatz.url, "das MCP-Token trägt die wirkliche Adresse als iss");
});

test("ERSATZ-OAUTH-3: mit demselben login_hint ist sub des MCP-Tokens gleich user.id aus dem WorkOS-Login, und das Token ist mit dem Schlüssel aus /jwks signiert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const { daten } = await workosLogin(ersatz);
  const token = await mcpToken(ersatz);
  const { keys } = await (await ersatz.hole("/jwks")).json();
  const { payload } = await jwtVerify(token, createLocalJWKSet({ keys }), { algorithms: ["RS256"] });
  assert.equal(payload.sub, daten.user.id, "sub des MCP-Tokens ist user.id aus dem WorkOS-Login mit derselben E-Mail");
  assert.equal(payload.aud, MCP_RESSOURCE, "aud des Tokens ist die angefragte resource");
});

test("ERSATZ-OAUTH-4: ein falscher PKCE-Prüfwert und ein zweites Einlösen desselben Codes bekommen kein Token (400)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const dokument = await discovery(ersatz);

  const falsch = await holeMcpCode(ersatz, dokument);
  const mitFalschemPruefwert = await loeseCodeEin(ersatz, dokument, { code: falsch.code, pruefwert: neuesPkce().pruefwert });
  const falschDaten = await mitFalschemPruefwert.json();
  assert.equal(mitFalschemPruefwert.status, HTTP_UNGUELTIG, "ein falscher PKCE-Prüfwert bekommt 400");
  assert.equal(falschDaten.access_token, undefined, "ein falscher PKCE-Prüfwert bekommt kein Token");

  const richtig = await holeMcpCode(ersatz, dokument);
  const erstes = await loeseCodeEin(ersatz, dokument, { code: richtig.code, pruefwert: richtig.pkce.pruefwert });
  assert.equal(erstes.status, HTTP_OK, "das erste Einlösen mit passendem Prüfwert gibt ein Token");
  await erstes.arrayBuffer();
  const zweites = await loeseCodeEin(ersatz, dokument, { code: richtig.code, pruefwert: richtig.pkce.pruefwert });
  const zweitesDaten = await zweites.json();
  assert.equal(zweites.status, HTTP_UNGUELTIG, "ein zweites Einlösen desselben Codes bekommt 400");
  assert.equal(zweitesDaten.access_token, undefined, "ein zweites Einlösen desselben Codes bekommt kein Token");
});

const cookiePaare = (antwort) => antwort.headers.getSetCookie().map((eintrag) => eintrag.split(";")[0]);

function hermesUmgebung(ersatz) {
  return {
    MULTI_TENANT: "true",
    SELF_SERVICE_ENABLED: "true",
    SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
    OIDC_CLIENT_ID: CLIENT_ID,
    OIDC_CLIENT_SECRET: ERSATZ_OIDC_CLIENT_GEHEIMNIS,
    WORKOS_API_BASE: ersatz.url,
    DEV_LOGIN_ENABLED: "false",
    MCP_AUTH: "oauth",
    OAUTH_ISSUER_URL: ersatz.url,
  };
}

async function mitHermesAmErsatz(t, lauf) {
  const ersatz = await starteErsatz(t);
  const db = await echteDatenbankMitRolle(t);
  const srv = await starteHermesAufEchtemPostgres(db.adresse, hermesUmgebung(ersatz));
  try {
    return await lauf({ ersatz, srv, hermes: (pfad, optionen = {}) => abrufMitFrist(`${srv.localUrl}${pfad}`, { redirect: "manual", ...optionen }) });
  } finally {
    await srv.stop();
  }
}

async function meldeBeiHermesAn({ ersatz, hermes }) {
  const start = await hermes(HERMES_LOGIN_PFAD);
  await start.arrayBuffer();
  assert.equal(start.status, HTTP_WEITERLEITUNG, "der Login-Eingang von Hermes leitet zum WorkOS-Ersatz weiter");
  const browserCookies = cookiePaare(start).join("; ");
  const zumErsatz = new URL(start.headers.get("location"));
  assert.equal(zumErsatz.origin, ersatz.url, "Hermes leitet auf den Ersatz unter WORKOS_API_BASE");
  zumErsatz.searchParams.set("login_hint", KUNDEN_MAIL);
  const vomErsatz = await abrufMitFrist(zumErsatz, { redirect: "manual" });
  await vomErsatz.arrayBuffer();
  assert.equal(vomErsatz.status, HTTP_WEITERLEITUNG, "der Ersatz leitet sofort zurück zu Hermes");
  const zurueck = new URL(vomErsatz.headers.get("location"));
  const rueckruf = await hermes(`${zurueck.pathname}${zurueck.search}`, { headers: { cookie: browserCookies } });
  await rueckruf.arrayBuffer();
  assert.equal(rueckruf.status, HTTP_WEITERLEITUNG, `die Rückleitung zu Hermes ${zurueck.pathname} schließt den Login mit 302 ab`);
  const sitzung = cookiePaare(rueckruf).find((paar) => paar.startsWith(`${SITZUNGS_COOKIE}=`) && paar.length > SITZUNGS_COOKIE.length + 1);
  assert.ok(sitzung, "nach der Rückleitung ist das Sitzungs-Cookie gesetzt");
  return sitzung;
}

test("ERSATZ-WORKOS-3: Hermes mit WORKOS_API_BASE auf dem Ersatz legt nach Login und Rückleitung eine Sitzung an, mit der billing/status 200 antwortet, ohne Cookie 401", { timeout: HERMES_ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitHermesAmErsatz(t, async ({ ersatz, hermes }) => {
    const sitzung = await meldeBeiHermesAn({ ersatz, hermes });
    const mitSitzung = await hermes(BILLING_STATUS_PFAD, { headers: { cookie: sitzung } });
    await mitSitzung.arrayBuffer();
    assert.equal(mitSitzung.status, HTTP_OK, "billing/status antwortet mit der Sitzung aus dem Login 200");
    const ohneSitzung = await hermes(BILLING_STATUS_PFAD);
    await ohneSitzung.arrayBuffer();
    assert.equal(ohneSitzung.status, HTTP_NICHT_ANGEMELDET, "billing/status ohne Cookie antwortet 401");
  });
});

const TOOLS_LIST = Object.freeze({ jsonrpc: "2.0", id: 1, method: "tools/list" });

async function fremdSigniertesToken(ersatz, echtesToken) {
  const { keys } = await (await ersatz.hole("/jwks")).json();
  const { privateKey } = await generateKeyPair("RS256");
  const { iss, aud, sub, scope, exp } = decodeJwt(echtesToken);
  const kopf = new SignJWT({ scope }).setProtectedHeader({ alg: "RS256", kid: keys[0].kid });
  const mitAussteller = kopf.setIssuer(iss).setAudience(aud);
  const mitNutzer = mitAussteller.setSubject(sub).setIssuedAt();
  return mitNutzer.setExpirationTime(exp).sign(privateKey);
}

test("ERSATZ-OAUTH-5: Hermes mit OAUTH_ISSUER_URL auf dem Ersatz nimmt dessen MCP-Token an (tools/list 200) und lehnt ein fremd signiertes Token mit 401 ab", { timeout: HERMES_ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitHermesAmErsatz(t, async ({ ersatz, srv }) => {
    const token = await mcpToken(ersatz);
    const angenommen = await mcpPost(`${srv.localUrl}/mcp`, token, TOOLS_LIST);
    const text = await angenommen.text();
    assert.equal(angenommen.status, HTTP_OK, `Hermes nimmt das Token des Ersatzes an: tools/list antwortet 200, war ${angenommen.status}: ${text.slice(0, 300)}`);

    const fremd = await mcpPost(`${srv.localUrl}/mcp`, await fremdSigniertesToken(ersatz, token), TOOLS_LIST);
    await fremd.arrayBuffer();
    assert.equal(fremd.status, HTTP_NICHT_ANGEMELDET, "ein mit fremdem Schlüssel signiertes Token lehnt Hermes mit 401 ab");
  });
});

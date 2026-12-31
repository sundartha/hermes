import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import { before, describe, test } from "node:test";

import { createLocalJWKSet, decodeJwt, jwtVerify } from "jose";

import { abrufMitFrist, mitAntwortfrist } from "../gemeinsam/antwortfrist.mjs";
import { ERSATZ_OIDC_CLIENT_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { BASE_ENV } from "../helpers.js";
import { bisZumEndeDerGruppe, starteErsatz } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 60_000;
const HTTP_OK = 200;
const HTTP_ANGELEGT = 201;
const HTTP_WEITERLEITUNG = 302;
const HTTP_UNGUELTIG = 400;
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

async function verwalte(ersatz, pfad, { methode = "GET", angaben } = {}) {
  const mitKoerper = angaben && { headers: { "content-type": "application/json" }, body: JSON.stringify(angaben) };
  const antwort = await ersatz.hole(`${NUTZER_PFAD}${pfad}`, { method: methode, ...mitKoerper });
  return { status: antwort.status, daten: await antwort.json() };
}

const lege = (ersatz, angaben) => verwalte(ersatz, "", { methode: "POST", angaben });
const nachEmail = async (ersatz, email) => (await verwalte(ersatz, `?${new URLSearchParams({ email })}`)).daten.data?.map((nutzer) => nutzer.id);
const kennungen = async (ersatz, email) => ({ web: (await workosLogin(ersatz, { email })).daten.user.id, mcp: decodeJwt(await mcpToken(ersatz, { email })).sub });

const KAEUFER = Object.freeze({ email: "Kaeufer@Last.invalid", first_name: "Max", last_name: "Muster", external_id: "cus_kaeufer" });
const KAEUFER_MAIL = "kaeufer@last.invalid";

describe("Nutzer am WorkOS-Ersatz", { timeout: ZEITGRENZE_MS }, () => {
  const gruppe = bisZumEndeDerGruppe();
  let ersatz;
  before(async () => {
    ersatz = await starteErsatz(gruppe);
  });

  const angaben = (name) => ({ email: `${name}@last.invalid`, first_name: "Max", last_name: "Muster", external_id: `cus_${name}` });
  const angelegt = async (name) => (await lege(ersatz, angaben(name))).daten.id;
  const aendereEmail = (id, email) => verwalte(ersatz, `/${encodeURIComponent(id)}`, { methode: "PUT", angaben: { email, email_verified: false } });

  test("ERSATZ-WORKOS-4 Anlegen: ein neuer Nutzer hat seine Angaben, die E-Mail in Kleinbuchstaben und noch unbestätigt", async () => {
    const { status, daten } = await lege(ersatz, { ...angaben("anlegen"), email: "Anlegen@Last.invalid" });
    const { email, email_verified: bestaetigt, first_name, last_name, external_id } = daten;
    assert.equal(status, HTTP_ANGELEGT, JSON.stringify(daten));
    assert.deepEqual({ email, bestaetigt, first_name, last_name, external_id }, { email: "anlegen@last.invalid", bestaetigt: false, first_name: "Max", last_name: "Muster", external_id: "cus_anlegen" });
  });

  test("ERSATZ-WORKOS-4 Suche: ein Nutzer ist über seine Kennung und über seine E-Mail in jeder Schreibweise zu finden, eine freie E-Mail hat keinen Nutzer", async () => {
    const id = await angelegt("suche");
    assert.equal((await verwalte(ersatz, "/external_id/cus_suche")).daten.id, id, "die Suche nach der Kennung findet ihn");
    assert.deepEqual(await nachEmail(ersatz, " SUCHE@last.invalid "), [id], "die Suche nach der E-Mail findet ihn");
    assert.deepEqual(await nachEmail(ersatz, "niemand@last.invalid"), []);
  });

  test("ERSATZ-WORKOS-4 Duplikat: eine vergebene E-Mail lässt sich nicht noch einmal anlegen, die Ablehnung nennt den Grund", async () => {
    const id = await angelegt("doppelt");
    const { status, daten } = await lege(ersatz, { ...angaben("doppelt"), email: "DOPPELT@last.invalid", external_id: "cus_zweiter" });
    assert.deepEqual({ status, gruende: daten.errors?.map((fehler) => fehler.code) }, { status: HTTP_UNGUELTIG, gruende: ["email_not_available"] });
    assert.deepEqual(await nachEmail(ersatz, "doppelt@last.invalid"), [id], "es bleibt bei einem Nutzer");
  });

  test("ERSATZ-WORKOS-4 Anmeldung: ein angelegter Nutzer meldet sich über Web und MCP als derselbe Nutzer an, und seine E-Mail ist danach bestätigt", async () => {
    const id = await angelegt("anmeldung");
    const { user } = (await workosLogin(ersatz, { email: "anmeldung@last.invalid" })).daten;
    assert.deepEqual(
      { id: user.id, external_id: user.external_id, first_name: user.first_name, bestaetigt: user.email_verified },
      { id, external_id: "cus_anmeldung", first_name: "Max", bestaetigt: true },
    );
    assert.deepEqual(await kennungen(ersatz, "anmeldung@last.invalid"), { web: id, mcp: id });
  });

  test("ERSATZ-WORKOS-5 Ändern: ein Nutzer mit neuer E-Mail behält seine Kennung und ist nur noch unter der neuen E-Mail zu finden", async () => {
    const id = await angelegt("vertippt");
    const { status, daten } = await aendereEmail(id, "Richtig@last.invalid");
    assert.deepEqual({ status, id: daten.id, email: daten.email }, { status: HTTP_OK, id, email: "richtig@last.invalid" });
    assert.equal((await verwalte(ersatz, `/${encodeURIComponent(id)}`)).daten.email, "richtig@last.invalid");
    assert.deepEqual({ neu: await nachEmail(ersatz, "richtig@last.invalid"), alt: await nachEmail(ersatz, "vertippt@last.invalid") }, { neu: [id], alt: [] });
  });

  test("ERSATZ-WORKOS-5 Ablehnung: die E-Mail eines anderen Nutzers wird abgelehnt, und beide behalten ihre", async () => {
    const id = await angelegt("bleibt");
    const anderer = await angelegt("schon.da");
    const { status, daten } = await aendereEmail(id, "Schon.Da@last.invalid");
    assert.deepEqual({ status, code: daten.code }, { status: HTTP_UNGUELTIG, code: "email_not_available" });
    assert.deepEqual({ bleibt: await nachEmail(ersatz, "bleibt@last.invalid"), schonDa: await nachEmail(ersatz, "schon.da@last.invalid") }, { bleibt: [id], schonDa: [anderer] });
  });

  test("ERSATZ-WORKOS-5 Anmeldung: mit der neuen E-Mail meldet sich derselbe Nutzer an, mit der alten ein anderer", async () => {
    const id = await angelegt("frueher");
    await aendereEmail(id, "heute@last.invalid");
    assert.deepEqual(await kennungen(ersatz, "heute@last.invalid"), { web: id, mcp: id });
    const mitAlter = await kennungen(ersatz, "frueher@last.invalid");
    assert.equal(mitAlter.web, mitAlter.mcp, "auch der Inhaber der alten E-Mail ist über Web und MCP derselbe");
    assert.notEqual(mitAlter.web, id);
  });
});

test("ERSATZ-WORKOS-6: hat ein Nutzer seine E-Mail bestätigt, lehnt WorkOS eine andere ab, auch eine vergebene, und die bestätigte bleibt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const { id } = (await lege(ersatz, KAEUFER)).daten;
  await lege(ersatz, { email: "schon.da@last.invalid", external_id: "cus_anderer" });
  await workosLogin(ersatz, { email: KAEUFER_MAIL });

  for (const email of ["richtig@last.invalid", "schon.da@last.invalid"]) {
    const { status, daten } = await verwalte(ersatz, `/${encodeURIComponent(id)}`, { methode: "PUT", angaben: { email, email_verified: false } });
    assert.deepEqual({ status, code: daten.code }, { status: HTTP_UNGUELTIG, code: "email_already_verified" }, `neue E-Mail ${email}`);
  }
  const { email, email_verified: bestaetigt } = (await verwalte(ersatz, `/${encodeURIComponent(id)}`)).daten;
  assert.deepEqual({ email, bestaetigt }, { email: KAEUFER_MAIL, bestaetigt: true });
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

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { register } from "node:module";
import { test } from "node:test";

import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { bewerteLauf } from "../../scripts/last/schwellen.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { FASSUNG, jsonAntwort, KASSE, KASSE_BEREIT, KASSE_BEZAHLEN, KASSE_OEFFNEN, KASSE_RUECKKEHR, kassenWege, KAUF, KAUF_COOKIE } from "./kasse-attrappe.mjs";

const STAGING = new URL(STAGING_ADRESSE).origin;
const ERSATZ = "https://ersatz-last.example.invalid";
const ECHTES_WORKOS = "https://api.workos.com";
const FREMDER_AUSSTELLER = "https://aussteller.example.invalid";
const AUFRUFKENNUNG = "1800000000000-0";
const START_MS = 1_800_000_000_000;
const MS_JE_SEKUNDE = 1000;
const NUMMER_ABFRAGE_TAKT_S = 4;
const NUMMER_ABFRAGEN_HOECHSTENS = 90;
const STATUS_TAKT_S = 0.5;
const KLINGELN_MS = 3000;
const WARTESCHLANGE_MS = 3000;
const KLINGELN_NACH_WARTESCHLANGE_MS = 2000;
const LANGES_WARTEN_MS = 20_000;
const ANRUF_FRIST_MS = 90_000;
const AUSGEHENDE_ITERATION = 1;
const EINGEHEND_GESPRAECH_MS = 12_000;
const ANRUFLISTE_TAKT_S = 4;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_BEGRENZT = 429;
const HTTP_NICHT_ERLAUBT = 401;
const HTTP_ABGELEHNT = 403;
const HTTP_FALSCH = 400;
const HTTP_UNBEKANNT = 404;
const HTTP_KONFLIKT = 409;
const HTTP_NICHT_VERFUEGBAR = 503;
const SITZUNGS_COOKIE = "__Host-session";
const SITZUNG = "sitzung-kundenweg-wert";
const MCP_ZUGRIFF = "mcp-zugriff-kundenweg-wert";
const WORKOS_CODE = "workos-code-kundenweg";
const MCP_CODE = "mcp-code-kundenweg";
const ANRUF = "call_kundenweg_1";
const EIGENE_NUMMER = "+493012345678";
const LOGIN_COOKIES = Object.freeze({ pkce_verifier: "verifier-signiert", oauth_state: "state-signiert", oidc_nonce: "nonce-signiert" });
const OAUTH_AUTHORIZE = `${ERSATZ}/oauth/authorize`;
const OAUTH_TOKEN = `${ERSATZ}/oauth/token`;
const KONFIG = Object.freeze({
  art: "kurz",
  kundenweg: true,
  ziele: [STAGING_ADRESSE],
  ersatz: ERSATZ,
  ersatzZugang: ERSATZ_ZUGANG_TESTWERT,
  aufrufkennung: AUFRUFKENNUNG,
});

globalThis.__k6 = { antwort: null, zaehler: [], trends: [], schlafe: undefined, exec: { scenario: { name: "kunde", iterationInTest: 0 }, vu: { idInTest: 1, iterationInScenario: 0 } } };
globalThis.__ENV = { LAST_KONFIG: "k", LAST_ERGEBNIS: "e" };
globalThis.open = () => JSON.stringify(KONFIG);
register("./k6-module-attrappe.mjs", import.meta.url);
const ablaeufe = await import("../../scripts/last/ablaeufe.js");
globalThis.open = () => JSON.stringify({ ...KONFIG, art: "spitze" });
const ablaeufeSpitze = await import("../../scripts/last/ablaeufe.js?art=spitze");
globalThis.open = () => JSON.stringify({ ...KONFIG, wartezeiten: "aus" });
const ablaeufeOhneWartezeiten = await import("../../scripts/last/ablaeufe.js?wartezeiten=aus");
globalThis.open = () => JSON.stringify(KONFIG);
const k6 = globalThis.__k6;

const antwortK6 = (status, { body = "", headers = {}, cookies = {} } = {}) => ({ status, body, headers, cookies, timings: { duration: 1 } });
const json = (wert, status = HTTP_OK) => antwortK6(status, { body: JSON.stringify(wert), headers: { "Content-Type": "application/json" } });
const weiter = (ziel, cookies = {}) => antwortK6(HTTP_WEITERLEITUNG, { headers: { Location: ziel }, cookies });
const alsCookies = (paare) => Object.fromEntries(Object.entries(paare).map(([name, value]) => [name, [{ name, value }]]));
const kleinKopf = (kopf) => Object.fromEntries(Object.entries(kopf ?? {}).map(([name, wert]) => [name.toLowerCase(), String(wert)]));
const cookiePaar = (teil) => teil.trim().split(/=(.*)/s);
function cookieWerte(kopf) {
  const teile = String(kopf.cookie ?? "").split(";");
  return Object.fromEntries(teile.map(cookiePaar).filter(([name]) => name));
}
const formular = (koerper) => (typeof koerper === "string" ? Object.fromEntries(new URLSearchParams(koerper)) : { ...koerper });
const rpc = (structuredContent) => json({ jsonrpc: "2.0", id: 1, result: { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] } });

function anrufErgebnis({ zusammenfassung = "Tisch fuer zwei reserviert", offen = false, reached = "person" } = {}) {
  return {
    call_id: ANRUF,
    result_summary: zusammenfassung,
    result_pending: offen,
    failure_reason: null,
    appointment: null,
    objective_achieved: !offen,
    reached,
    counterparty_answer: null,
    next_step: null,
    next_steps: [],
  };
}

const ERWARTETE_ROUTEN = Object.freeze({
  route_app_login: 1000,
  route_abo: null,
  route_kontostand: 1000,
  route_place_call: 1000,
  route_anruf_status: 500,
  route_anruf_ereignis: null,
  route_rueckfrage: null,
  route_anruf_ergebnis: 500,
  route_eingehend: null,
  route_anrufliste: null,
  route_app: 1000,
  route_abrechnung: null,
  route_einstellungen: null,
});

function standardAnrufStatus({ msSeitStart }) {
  return msSeitStart < KLINGELN_MS ? "dialing" : "in_progress";
}

const istAngemeldet = (kopf) => cookieWerte(kopf)[SITZUNGS_COOKIE] === SITZUNG;
const mitSitzung = (kopf, arbeit) => (istAngemeldet(kopf) ? arbeit() : antwortK6(HTTP_NICHT_ERLAUBT));

function standardWelt() {
  return {
    loginStatus: HTTP_WEITERLEITUNG,
    loginUrsprung: ERSATZ,
    nummerAktivAb: 2,
    nummerVerbotenBis: 0,
    nummerBegrenzt: false,
    kaufAntworten: {},
    rueckleitungStatus: HTTP_WEITERLEITUNG,
    oidc: { authorization_endpoint: OAUTH_AUTHORIZE, token_endpoint: OAUTH_TOKEN },
    anrufStatus: standardAnrufStatus,
    ereignisse: [{ event: "done", event_id: null, questions: [], status: "completed" }],
    ereignisDauerMs: 0,
    ergebnis: anrufErgebnis(),
    eingehendFertigNachMs: EINGEHEND_GESPRAECH_MS,
  };
}

function anrufListe(welt, stand, jetztMs) {
  const frueher = { id: "call_frueher", direction: "outbound", counterparty: "+4930999", status: "completed", startedAt: "2026-12-01T10:00:00.000Z" };
  if (stand.eingehendAbMs === undefined) return [frueher];
  const fertig = jetztMs - stand.eingehendAbMs >= welt.eingehendFertigNachMs;
  const eingehend = { id: "call_eingehend", direction: "inbound", counterparty: stand.eingehendVon, status: fertig ? "completed" : "in_progress", startedAt: "2026-12-21T10:00:00.000Z" };
  return [eingehend, frueher];
}

function eingehendMelden({ kopf, koerper }) {
  if (kopf.authorization !== `Bearer ${ERSATZ_ZUGANG_TESTWERT}`) return { antwort: json({ fehler: "Zugang fehlt oder ist falsch" }, HTTP_NICHT_ERLAUBT) };
  const { from, to } = JSON.parse(koerper);
  if (to !== EIGENE_NUMMER || typeof from !== "string") return { antwort: json({ errors: [{ title: "from und to fehlen" }] }, HTTP_FALSCH) };
  return { antwort: json({ data: { call_sid: "sid-eingehend" } }), von: from };
}

const WEB_WEGE = Object.freeze({
  [`GET ${STAGING}/app/`]: ({ kopf }) => mitSitzung(kopf, () => antwortK6(HTTP_OK, { body: "<!doctype html><title>Hermes</title>", headers: { "Content-Type": "text/html" } })),
  [`GET ${STAGING}/api/self-service/billing/status`]: ({ kopf }) => mitSitzung(kopf, () => json({ plan: "starter", status: "active" })),
  [`POST ${STAGING}/api/self-service/settings`]: ({ kopf }) => mitSitzung(kopf, () => json({ agentName: "Hermes" })),
});

function baueWelt(t, abweichung = {}) {
  const welt = { ...standardWelt(), ...abweichung };
  const stand = { anfragen: [], schlaf: [], zustandAbfragen: 0, ereignisAbfragen: 0, pkce: undefined, anrufStartMs: undefined, eingehendAbMs: undefined, eingehendVon: undefined };
  const uhr = { vergangenMs: 0 };
  const jetzt = () => START_MS + uhr.vergangenMs;
  const tick = (ms) => {
    uhr.vergangenMs += ms;
    t.mock.timers.tick(ms);
  };
  const mcpWerkzeuge = {
    place_call: () => {
      stand.anrufStartMs = jetzt();
      return rpc({ call_id: ANRUF, status: "dialing" });
    },
    get_call_status: () => rpc({ call_id: ANRUF, status: welt.anrufStatus({ msSeitStart: jetzt() - stand.anrufStartMs }) }),
    await_call_event: () => {
      tick(welt.ereignisDauerMs);
      const ereignis = welt.ereignisse[Math.min(stand.ereignisAbfragen, welt.ereignisse.length - 1)];
      stand.ereignisAbfragen += 1;
      return rpc(ereignis);
    },
    answer_consult: () => rpc({ ok: true }),
    get_call_result: () => rpc(welt.ergebnis),
    list_calls: () => rpc({ calls: anrufListe(welt, stand, jetzt()) }),
  };
  const mcp = ({ kopf, koerper }) => {
    if (kopf.authorization !== `Bearer ${MCP_ZUGRIFF}`) return antwortK6(HTTP_NICHT_ERLAUBT);
    const nachricht = JSON.parse(koerper);
    const werkzeug = mcpWerkzeuge[nachricht.params?.name];
    return werkzeug ? werkzeug(nachricht.params.arguments) : antwortK6(HTTP_FALSCH);
  };
  const zustand = () => {
    stand.zustandAbfragen += 1;
    if (welt.nummerBegrenzt) return antwortK6(HTTP_BEGRENZT);
    if (stand.zustandAbfragen <= welt.nummerVerbotenBis) return antwortK6(HTTP_ABGELEHNT);
    const aktiv = stand.zustandAbfragen > welt.nummerAktivAb;
    return json({ agent: { numberStatus: aktiv ? "active" : "pending", number: aktiv ? EIGENE_NUMMER : null } });
  };
  const loginStart = () => {
    if (welt.loginStatus !== HTTP_WEITERLEITUNG) return antwortK6(welt.loginStatus);
    const abfrage = new URLSearchParams({ client_id: "client_staging", redirect_uri: `${STAGING}/auth/callback`, state: "zustand-login", provider: "authkit" });
    return weiter(`${welt.loginUrsprung}/user_management/authorize?${abfrage}`, alsCookies(LOGIN_COOKIES));
  };
  const rueckleitung = ({ kopf, url }) => {
    if (welt.rueckleitungStatus !== HTTP_WEITERLEITUNG) return antwortK6(welt.rueckleitungStatus);
    const vollstaendig = Object.entries(LOGIN_COOKIES).every(([name, wert]) => cookieWerte(kopf)[name] === wert);
    if (!vollstaendig || url.searchParams.get("code") !== WORKOS_CODE) return antwortK6(HTTP_ABGELEHNT);
    return weiter("/app/", alsCookies({ [SITZUNGS_COOKIE]: SITZUNG }));
  };
  const mcpAusstellen = ({ url }) => {
    stand.pkce = { herausforderung: url.searchParams.get("code_challenge"), verfahren: url.searchParams.get("code_challenge_method") };
    const ziel = new URL(url.searchParams.get("redirect_uri"));
    ziel.searchParams.set("code", MCP_CODE);
    ziel.searchParams.set("state", url.searchParams.get("state") ?? "");
    return weiter(ziel.href);
  };
  const mcpToken = ({ koerper }) => {
    const form = formular(koerper);
    const pruefwert = createHash("sha256").update(String(form.code_verifier)).digest("base64url");
    const passt = form.grant_type === "authorization_code" && form.code === MCP_CODE && stand.pkce?.verfahren === "S256" && pruefwert === stand.pkce.herausforderung;
    return passt ? json({ access_token: MCP_ZUGRIFF, token_type: "Bearer" }) : json({ error: "invalid_grant" }, HTTP_FALSCH);
  };
  const wege = {
    [`GET ${STAGING}/auth/login`]: loginStart,
    [`GET ${ERSATZ}/user_management/authorize`]: () => weiter(`${STAGING}/auth/callback?code=${WORKOS_CODE}&state=zustand-login`),
    [`GET ${STAGING}/auth/callback`]: rueckleitung,
    ...kassenWege({ staging: STAGING, ersatz: ERSATZ, zugang: ERSATZ_ZUGANG_TESTWERT, istAngemeldet }),
    [`GET ${STAGING}/api/self-service/state`]: ({ kopf }) => mitSitzung(kopf, zustand),
    [`GET ${STAGING}/.well-known/oauth-protected-resource`]: () => json({ resource: `${STAGING}/mcp`, authorization_servers: [ERSATZ] }),
    [`GET ${STAGING}/.well-known/oauth-protected-resource/mcp`]: () => json({ resource: `${STAGING}/mcp`, authorization_servers: [ERSATZ] }),
    [`GET ${ERSATZ}/.well-known/openid-configuration`]: () => json({ issuer: ERSATZ, ...welt.oidc }),
    [`GET ${ERSATZ}/.well-known/oauth-authorization-server`]: () => json({ issuer: ERSATZ, ...welt.oidc }),
    [`GET ${new URL(welt.oidc.authorization_endpoint).origin}${new URL(welt.oidc.authorization_endpoint).pathname}`]: mcpAusstellen,
    [`POST ${new URL(welt.oidc.token_endpoint).origin}${new URL(welt.oidc.token_endpoint).pathname}`]: mcpToken,
    [`POST ${STAGING}/mcp`]: mcp,
    [`POST ${ERSATZ}/ersatz/eingehend`]: (anfrage) => {
      const { antwort, von } = eingehendMelden(anfrage);
      if (von !== undefined) Object.assign(stand, { eingehendAbMs: jetzt(), eingehendVon: von });
      return antwort;
    },
    ...WEB_WEGE,
  };
  k6.antwort = (...argumente) => {
    const [methode, adresse, koerper, optionen] = argumente;
    const url = new URL(adresse);
    const anfrage = { methode, url, koerper, kopf: kleinKopf(optionen?.headers), erwartet: optionen?.responseCallback?.erwarteteStatus };
    stand.anfragen.push(anfrage);
    const stoerung = welt.kaufAntworten[url.pathname];
    if (stoerung) return stoerung;
    const weg = wege[`${methode} ${url.origin}${url.pathname}`];
    return weg ? weg(anfrage) : antwortK6(HTTP_UNBEKANNT);
  };
  k6.schlafe = (sekunden) => {
    stand.schlaf.push(sekunden);
    tick(sekunden * MS_JE_SEKUNDE);
  };
  return stand;
}

function laufeKunde(t, { szenario = "kunde", nummer = AUSGEHENDE_ITERATION, welt = {} } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: START_MS });
  const zeilen = [];
  t.mock.method(console, "error", (zeile) => zeilen.push(String(zeile)));
  t.mock.method(console, "log", () => undefined);
  k6.zaehler = [];
  k6.trends = [];
  k6.exec.scenario.name = szenario;
  k6.exec.scenario.iterationInTest = nummer;
  const stand = baueWelt(t, welt);
  const { scenarios } = ablaeufe.options;
  const name = scenarios.kunde?.exec;
  assert.equal(typeof ablaeufe[name], "function", "das Szenario kunde nennt eine exportierte Funktion des Treibers");
  ablaeufe[name]();
  const zaehler = (metrik) => k6.zaehler.filter(([eintrag, wert]) => eintrag === metrik && wert > 0).reduce((summe, [, wert]) => summe + wert, 0);
  const trend = (metrik) => k6.trends.filter(([eintrag]) => eintrag === metrik).map(([, wert]) => wert);
  return { stand, zeilen, zaehler, trend };
}

const pfadVon = ({ methode, url }) => `${methode} ${url.origin}${url.pathname}`;
const pfade = (stand) => stand.anfragen.map(pfadVon);
const istMcp = ({ url }) => url.pathname === "/mcp" && url.origin === STAGING;
const mcpParameter = ({ koerper }) => JSON.parse(koerper).params;
const mcpAufrufe = (stand) => stand.anfragen.filter(istMcp).map(mcpParameter);
const werkzeugNamen = (stand) => mcpAufrufe(stand).map((parameter) => parameter?.name);
const loginHinweis = ({ url }) => url.searchParams.get("login_hint");
const loginHinweise = (stand) => stand.anfragen.map(loginHinweis).filter((wert) => wert !== null);
const email = (szenario, nummer) => `k6-${AUFRUFKENNUNG}-${szenario}-${nummer}@last.invalid`;

function pruefeReihenfolge(stand, schritte) {
  const liste = pfade(stand);
  let ab = 0;
  for (const schritt of schritte) {
    const stelle = liste.indexOf(schritt, ab);
    assert.ok(stelle >= 0, `Schritt ${schritt} folgt im Kundenweg nach dem vorigen, Anfragen waren: ${liste.join(", ")}`);
    ab = stelle + 1;
  }
}

const KAUF_SCHRITTE = [`POST ${STAGING}${KASSE_OEFFNEN}`, `POST ${STAGING}${KASSE_BEREIT}`, `POST ${ERSATZ}${KASSE_BEZAHLEN}`, `GET ${STAGING}${KASSE_RUECKKEHR}`];
const anfrageAn = (stand, pfad) => stand.anfragen.find(({ url }) => url.pathname === pfad);
const koerperAn = (stand, pfad) => JSON.parse(anfrageAn(stand, pfad).koerper);

function kaufSchritte(stand) {
  const nachLogin = pfade(stand).slice(pfade(stand).indexOf(`GET ${STAGING}/auth/callback`) + 1);
  const ersteAbfrage = nachLogin.indexOf(`GET ${STAGING}/api/self-service/state`);
  return ersteAbfrage === -1 ? nachLogin : nachLogin.slice(0, ersteAbfrage);
}

test("Neukunde H1: ein Kunde meldet sich beim WorkOS-Ersatz an, zahlt das Abo, wartet auf die Nummer, holt das MCP-Token und ruft bis zum Ergebnis an", (t) => {
  const { stand, zeilen, zaehler } = laufeKunde(t);
  assert.deepEqual(zeilen, [], "der Gutfall schreibt keine Fehlerzeile");
  pruefeReihenfolge(stand, [
    `GET ${STAGING}/auth/login`,
    `GET ${ERSATZ}/user_management/authorize`,
    `GET ${STAGING}/auth/callback`,
    ...KAUF_SCHRITTE,
    `GET ${STAGING}/api/self-service/state`,
    `GET ${ERSATZ}/oauth/authorize`,
    `POST ${ERSATZ}/oauth/token`,
    `POST ${STAGING}/mcp`,
  ]);
  assert.equal(stand.zustandAbfragen, 3, "der Kunde fragt den Kontostand ab, bis die Nummer aktiv ist, und dann nicht mehr");
  assert.deepEqual(werkzeugNamen(stand).filter((name) => name === "place_call" || name === "get_call_result"), ["place_call", "get_call_result"]);
  assert.equal(zaehler("anrufe_gestartet"), 1, "place_call zaehlt einen gestarteten Anruf");
  assert.equal(zaehler("anrufe_beendet"), 1, "ein abgeschlossener Anruf mit lesbarem Ergebnis zaehlt als beendet");
  assert.equal(zaehler("ablauf_fehler"), 0);
});

test("Neukunde H1: ein Kunde kauft über die Kasse auf unserer Seite: öffnen, zustimmen, beim Ersatz bezahlen, zurückkommen, und nichts anderes", (t) => {
  const { stand } = laufeKunde(t);
  assert.deepEqual(kaufSchritte(stand), KAUF_SCHRITTE);
  assert.deepEqual(koerperAn(stand, KASSE_OEFFNEN), { plan: "starter", sprache: "de" });
  assert.deepEqual(koerperAn(stand, KASSE_BEREIT), { kasse: KASSE, sprache: "de", zustimmung: { fassung: FASSUNG } }, "er stimmt der Fassung zu, die die Kasse ihm gezeigt hat");
  assert.equal(koerperAn(stand, KASSE_BEZAHLEN).kasse, KASSE, "er bezahlt die geöffnete Kasse");
  assert.deepEqual(Object.fromEntries(anfrageAn(stand, KASSE_RUECKKEHR).url.searchParams), { session_id: KASSE, plan: "starter" });
});

test("Neukunde H1: beim Kauf ist der Kunde bei jeder Anfrage an Hermes angemeldet, und nach dem Öffnen weist er sich als Käufer dieser Kasse aus", (t) => {
  const { stand } = laufeKunde(t);
  const cookiesBei = (pfad) => {
    const anfrage = anfrageAn(stand, pfad);
    assert.ok(anfrage, `der Kunde ruft ${pfad} auf`);
    return cookieWerte(anfrage.kopf);
  };
  assert.equal(cookiesBei(KASSE_OEFFNEN)[SITZUNGS_COOKIE], SITZUNG);
  for (const pfad of [KASSE_BEREIT, KASSE_RUECKKEHR]) assert.deepEqual(cookiesBei(pfad), { [SITZUNGS_COOKIE]: SITZUNG, [KAUF_COOKIE]: KAUF }, pfad);
});

test("Neukunde H1: der Kunde fragt den Kontostand wie die Seite /app alle 4 Sekunden ab", (t) => {
  const { stand } = laufeKunde(t, { welt: { nummerAktivAb: 4 } });
  assert.equal(stand.zustandAbfragen, 5);
  const takte = stand.schlaf.slice(0, 4);
  assert.deepEqual(takte, [NUMMER_ABFRAGE_TAKT_S, NUMMER_ABFRAGE_TAKT_S, NUMMER_ABFRAGE_TAKT_S, NUMMER_ABFRAGE_TAKT_S], "zwischen zwei Kontostand-Abfragen liegen 4 s");
});

test("Neukunde H1: kommt die Nummer nicht, endet der Kunde nach 90 Abfragen ohne Anruf mit nummer_fehlt", (t) => {
  const { stand, zeilen, zaehler } = laufeKunde(t, { welt: { nummerAktivAb: Number.POSITIVE_INFINITY } });
  assert.equal(stand.zustandAbfragen, NUMMER_ABFRAGEN_HOECHSTENS, "hoechstens 90 Kontostand-Abfragen wie die Seite /app");
  assert.deepEqual(mcpAufrufe(stand), [], "ohne Nummer gibt es keinen Anruf");
  assert.equal(zaehler("ablauf_fehler"), 1);
  assert.ok(zeilen.some((zeile) => zeile.includes("nummer_fehlt")), `die Fehlerzeile nennt nummer_fehlt, war ${zeilen.join(" / ")}`);
});

const EMAIL_FAELLE = [
  ["kunde", 0],
  ["kunde", 1],
  ["kunde", 17],
  ["neukunden", 0],
  ["neukunden", 17],
];

for (const [szenario, nummer] of EMAIL_FAELLE) {
  test(`Neukunde H1: Szenario ${szenario}, Iteration ${nummer} meldet sich mit ${email(szenario, nummer)} an, bei WorkOS und beim MCP-Aussteller`, (t) => {
    const { stand } = laufeKunde(t, { szenario, nummer });
    const hinweise = loginHinweise(stand);
    assert.deepEqual(hinweise, [email(szenario, nummer), email(szenario, nummer)], "Login und MCP-Anmeldung nennen dieselbe E-Mail aus Aufrufkennung, Szenario und Iteration");
  });
}

test("Neukunde H1: keine zwei Iterationen eines k6-Aufrufs teilen sich eine E-Mail, auch nicht kunde und neukunden", (t) => {
  const gesehen = EMAIL_FAELLE.map(([szenario, nummer]) => {
    const { stand } = laufeKunde(t, { szenario, nummer });
    t.mock.timers.reset();
    return loginHinweise(stand)[0];
  });
  assert.equal(new Set(gesehen).size, EMAIL_FAELLE.length, `alle E-Mails verschieden, waren ${gesehen.join(", ")}`);
});

test("Neukunde H1: die beiden Login-Anfragen an Hermes zaehlen zur Route route_app_login, Abo und Kontostand haben eigene Routen", (t) => {
  const { trend } = laufeKunde(t);
  assert.equal(trend("route_app_login").length, 2, "Start des Logins und Rueckleitung bei Hermes");
  assert.equal(trend("route_abo").length, 3, "Kasse öffnen, zustimmen und zurückkommen bei Hermes, ohne das Bezahlen beim Ersatz");
  assert.equal(trend("route_kontostand").length, 3);
  assert.equal(trend("route_place_call").length, 1);
  assert.equal(trend("route_anruf_ergebnis").length, 1);
  assert.ok(trend("route_anruf_status").length >= 1);
});

test("SG-30 Neukunde H1: Sitzung und MCP-Token gehen nur an Staging, Zugang und login_hint nur an den Ersatz", (t) => {
  const { stand } = laufeKunde(t, { welt: { ereignisse: [{ event: "consult", event_id: "ev-1", questions: ["Uhrzeit?"] }, { event: "done", event_id: null, questions: [] }] } });
  for (const anfrage of stand.anfragen) {
    const text = `${anfrage.url.href} ${JSON.stringify(anfrage.kopf)} ${typeof anfrage.koerper === "string" ? anfrage.koerper : JSON.stringify(anfrage.koerper ?? "")}`;
    if ([SITZUNG, KAUF, MCP_ZUGRIFF].some((geheim) => text.includes(geheim))) assert.equal(anfrage.url.origin, STAGING, `Sitzung, Kauf-Cookie oder MCP-Token an ${anfrage.url.origin}`);
    if (text.includes(ERSATZ_ZUGANG_TESTWERT) || anfrage.url.searchParams.has("login_hint")) assert.equal(anfrage.url.origin, ERSATZ, `Zugang oder login_hint an ${anfrage.url.origin}`);
  }
});

test("SG-30 Neukunde H1: leitet Hermes zum echten WorkOS weiter, sendet der Kunde dorthin nichts und endet mit login_nicht_beim_ersatz", (t) => {
  const { stand, zeilen, zaehler } = laufeKunde(t, { welt: { loginUrsprung: ECHTES_WORKOS } });
  assert.deepEqual(stand.anfragen.filter((anfrage) => anfrage.url.origin !== STAGING).map((anfrage) => anfrage.url.href), [], "keine Anfrage an einen anderen Ursprung");
  assert.deepEqual(pfade(stand), [`GET ${STAGING}/auth/login`], "die Iteration endet nach dem Start des Logins");
  assert.equal(zaehler("ablauf_fehler"), 1);
  assert.ok(zeilen.some((zeile) => zeile.includes("login_nicht_beim_ersatz")), `die Fehlerzeile nennt login_nicht_beim_ersatz, war ${zeilen.join(" / ")}`);
});

test("Neukunde H1: antwortet Hermes beim Login mit 429, endet die Iteration mit login_begrenzt", (t) => {
  const { stand, zeilen, zaehler } = laufeKunde(t, { welt: { loginStatus: HTTP_BEGRENZT } });
  assert.deepEqual(pfade(stand), [`GET ${STAGING}/auth/login`]);
  assert.equal(zaehler("ablauf_fehler"), 1);
  assert.ok(zeilen.some((zeile) => zeile.includes("login_begrenzt")), `die Fehlerzeile nennt login_begrenzt, war ${zeilen.join(" / ")}`);
});

test("Neukunde H1: antwortet Hermes bei der Rueckleitung des Logins mit 429, endet die Iteration mit login_begrenzt", (t) => {
  const { stand, zeilen, zaehler } = laufeKunde(t, { welt: { rueckleitungStatus: HTTP_BEGRENZT } });
  assert.equal(pfade(stand).at(-1), `GET ${STAGING}/auth/callback`, "die Iteration endet nach der Rueckleitung");
  assert.equal(zaehler("ablauf_fehler"), 1);
  assert.ok(zeilen.some((zeile) => zeile.includes("login_begrenzt")), `die Fehlerzeile nennt login_begrenzt, war ${zeilen.join(" / ")}`);
  assert.ok(!zeilen.some((zeile) => zeile.includes("sitzung_fehlt")), `keine Fehlerzeile sitzung_fehlt, war ${zeilen.join(" / ")}`);
});

test("Neukunde H1: ist der neue Mandant bei der ersten Kontostand-Abfrage noch nicht aktiv (403), zaehlt das nicht als Fehler und der Kunde wartet weiter", (t) => {
  const { stand, zeilen, zaehler } = laufeKunde(t, { welt: { nummerVerbotenBis: 1, nummerAktivAb: 3 } });
  assert.deepEqual(zeilen, [], "kein Fehler beim Warten auf die Nummer");
  assert.equal(stand.zustandAbfragen, 4, "nach dem 403 fragt der Kunde weiter, bis die Nummer aktiv ist");
  const abfragen = stand.anfragen.filter((anfrage) => anfrage.url.pathname === "/api/self-service/state");
  for (const abfrage of abfragen) {
    assert.ok(abfrage.erwartet?.includes(HTTP_ABGELEHNT), `403 gilt beim Warten auf die Nummer als erwartete Antwort, erwartet war ${JSON.stringify(abfrage.erwartet)}`);
  }
  assert.equal(zaehler("ablauf_fehler"), 0);
  assert.equal(zaehler("anrufe_beendet"), 1);
});

const ERSATZ_ANDERS_GESCHRIEBEN = "https://ERSATZ-Last.Example.Invalid:443";

test("SG-30 Neukunde H1: leitet Hermes zum Ersatz in anderer Schreibweise (Grossbuchstaben, :443) weiter, gilt das als Ersatz und der Login geht weiter", (t) => {
  const { stand, zeilen, zaehler } = laufeKunde(t, { welt: { loginUrsprung: ERSATZ_ANDERS_GESCHRIEBEN } });
  assert.ok(!zeilen.some((zeile) => zeile.includes("login_nicht_beim_ersatz")), `derselbe Ursprung gilt als Ersatz, Fehlerzeilen waren ${zeilen.join(" / ")}`);
  assert.ok(pfade(stand).includes(`GET ${ERSATZ}/user_management/authorize`), "der Kunde folgt der Weiterleitung zum Ersatz");
  assert.equal(zaehler("ablauf_fehler"), 0);
  assert.equal(zaehler("anrufe_beendet"), 1);
});

test("SG-30 Neukunde H1: nennt der Ersatz seine OIDC-Endpunkte in anderer Schreibweise desselben Ursprungs, holt der Kunde dort das Token", (t) => {
  const oidc = { authorization_endpoint: `${ERSATZ_ANDERS_GESCHRIEBEN}/oauth/authorize`, token_endpoint: `${ERSATZ_ANDERS_GESCHRIEBEN}/oauth/token` };
  const { stand, zeilen, zaehler } = laufeKunde(t, { welt: { oidc } });
  assert.ok(!zeilen.some((zeile) => zeile.includes("token_nicht_beim_ersatz")), `derselbe Ursprung gilt als Ersatz, Fehlerzeilen waren ${zeilen.join(" / ")}`);
  assert.ok(werkzeugNamen(stand).includes("place_call"), "mit dem Token vom Ersatz ruft der Kunde an");
  assert.equal(zaehler("ablauf_fehler"), 0);
  assert.equal(zaehler("anrufe_beendet"), 1);
});

const FREMDE_ENDPUNKTE = [
  ["authorization_endpoint", { authorization_endpoint: `${FREMDER_AUSSTELLER}/oauth/authorize`, token_endpoint: OAUTH_TOKEN }],
  ["token_endpoint", { authorization_endpoint: OAUTH_AUTHORIZE, token_endpoint: `${FREMDER_AUSSTELLER}/oauth/token` }],
];

for (const [name, oidc] of FREMDE_ENDPUNKTE) {
  test(`SG-30 Neukunde H1: liegt ${name} nicht beim Ersatz, sendet der Kunde dorthin nichts und endet mit token_nicht_beim_ersatz`, (t) => {
    const { stand, zeilen, zaehler } = laufeKunde(t, { welt: { oidc } });
    assert.deepEqual(stand.anfragen.filter((anfrage) => anfrage.url.origin === FREMDER_AUSSTELLER).map((anfrage) => anfrage.url.href), []);
    assert.deepEqual(mcpAufrufe(stand), [], "ohne Token vom Ersatz kein Anruf");
    assert.equal(zaehler("ablauf_fehler"), 1);
    assert.ok(zeilen.some((zeile) => zeile.includes("token_nicht_beim_ersatz")), `die Fehlerzeile nennt token_nicht_beim_ersatz, war ${zeilen.join(" / ")}`);
  });
}

test("Neukunde H1: eine Rueckfrage mit zwei Fragen beantwortet der Kunde sofort mit zwei Antworten, dann endet der Anruf mit done", (t) => {
  const ereignisse = [
    { event: "consult", event_id: "ev-1", questions: ["Welche Uhrzeit?", "Wie viele Personen?"] },
    { event: "done", event_id: null, questions: [], status: "completed" },
  ];
  const { stand, zaehler, trend } = laufeKunde(t, { welt: { ereignisse } });
  const aufrufe = mcpAufrufe(stand);
  const antwort = aufrufe.find((parameter) => parameter.name === "answer_consult");
  assert.ok(antwort, `answer_consult wurde aufgerufen, Werkzeuge waren ${werkzeugNamen(stand).join(", ")}`);
  const { call_id: anruf, event_id: ereignis, status, answers } = antwort.arguments;
  assert.deepEqual({ anruf, ereignis, status }, { anruf: ANRUF, ereignis: "ev-1", status: "final" });
  assert.ok(Array.isArray(answers) && answers.length === 2 && answers.every((text) => typeof text === "string" && text.trim() !== ""), `je Frage ein Antwortsatz, war ${JSON.stringify(answers)}`);
  const danach = aufrufe.slice(aufrufe.indexOf(antwort) + 1).find((parameter) => parameter.name === "await_call_event");
  assert.equal(danach?.arguments?.after_event_id, "ev-1", "nach der Antwort wartet der Kunde ab dem beantworteten Ereignis");
  assert.equal(zaehler("rueckfragen_beantwortet"), 1);
  assert.equal(trend("route_rueckfrage").length, 1);
  assert.equal(zaehler("anrufe_beendet"), 1);
});

test("Neukunde: jedes Warten auf ein Ereignis nennt die Sprache des Anrufs, damit der Lastlauf keine Uebersetzung ausloest", (t) => {
  const { stand } = laufeKunde(t);
  const aufrufe = mcpAufrufe(stand);
  const anrufsprache = aufrufe.find(({ name }) => name === "place_call").arguments.language;
  const sprachenBeimWarten = aufrufe.filter(({ name }) => name === "await_call_event").map(({ arguments: angaben }) => angaben.language ?? null);
  assert.deepEqual([...new Set(sprachenBeimWarten)], [anrufsprache]);
});

test("Neukunde H1: klingelt ein Anruf 3 s, misst anruf_wartezeit diese 3 s ueber get_call_status und nicht das Warten auf ein Ereignis", (t) => {
  const { stand, trend } = laufeKunde(t, { welt: { ereignisDauerMs: LANGES_WARTEN_MS } });
  const [wartezeit, ...weitere] = trend("anruf_wartezeit");
  assert.deepEqual(weitere, [], "eine Wartezeit je Anruf");
  assert.ok(wartezeit >= KLINGELN_MS && wartezeit <= KLINGELN_MS + STATUS_TAKT_S * MS_JE_SEKUNDE, `anruf_wartezeit etwa 3000 ms, war ${wartezeit}`);
  const namen = werkzeugNamen(stand);
  assert.ok(namen.indexOf("get_call_status") < namen.indexOf("await_call_event"), "erst get_call_status bis zum Gespraechsbeginn, dann await_call_event");
  assert.ok(stand.schlaf.includes(STATUS_TAKT_S), "get_call_status alle 0,5 s");
});

test("Neukunde H1: steht ein Anruf 3 s in der Warteschlange (queued) und klingelt dann 2 s, misst anruf_wartezeit die 5 s bis zum Gespraechsbeginn", (t) => {
  const anrufStatus = ({ msSeitStart }) => (msSeitStart < WARTESCHLANGE_MS ? "queued" : msSeitStart < WARTESCHLANGE_MS + KLINGELN_NACH_WARTESCHLANGE_MS ? "dialing" : "in_progress");
  const { trend } = laufeKunde(t, { welt: { anrufStatus } });
  const [wartezeit, ...weitere] = trend("anruf_wartezeit");
  assert.deepEqual(weitere, [], "eine Wartezeit je Anruf");
  const bisGespraech = WARTESCHLANGE_MS + KLINGELN_NACH_WARTESCHLANGE_MS;
  assert.ok(wartezeit >= bisGespraech && wartezeit <= bisGespraech + STATUS_TAKT_S * MS_JE_SEKUNDE, `queued zaehlt als Warten, anruf_wartezeit etwa 5000 ms, war ${wartezeit}`);
});

test("Neukunde H1: steht ein Anruf nur in der Warteschlange (queued), zaehlt schon die erste Antwort nicht als Gespraechsbeginn", (t) => {
  const anrufStatus = ({ msSeitStart }) => (msSeitStart < WARTESCHLANGE_MS ? "queued" : "in_progress");
  const { trend } = laufeKunde(t, { welt: { anrufStatus } });
  const [wartezeit] = trend("anruf_wartezeit");
  assert.ok(wartezeit >= WARTESCHLANGE_MS, `anruf_wartezeit mindestens 3000 ms, war ${wartezeit}`);
});

const KAUF_ABBRUECHE = [
  ["Hermes bremst beim Öffnen der Kasse", KASSE_OEFFNEN, antwortK6(HTTP_BEGRENZT), "abo_begrenzt"],
  ["Hermes bremst beim Zustimmen", KASSE_BEREIT, antwortK6(HTTP_BEGRENZT), "abo_begrenzt"],
  ["Hermes bremst bei der Rückkehr", KASSE_RUECKKEHR, antwortK6(HTTP_BEGRENZT), "abo_begrenzt"],
  ["Hermes kann keine Kasse öffnen", KASSE_OEFFNEN, jsonAntwort({ error: "publishable_key_unconfigured" }, HTTP_NICHT_VERFUEGBAR), "HTTP 503"],
  ["Hermes lehnt das Öffnen mit 409 ab, ohne dass ein Abo besteht", KASSE_OEFFNEN, jsonAntwort({ error: "already_paid" }, HTTP_KONFLIKT), "HTTP 409"],
  ["Hermes gibt die Zahlung nicht frei", KASSE_BEREIT, jsonAntwort({ error: "checkout_expired" }, HTTP_KONFLIKT), "HTTP 409"],
  ["der Ersatz nimmt die Zahlung nicht an", KASSE_BEZAHLEN, jsonAntwort({ error: { message: "Kasse unbekannt oder nicht offen" } }, HTTP_FALSCH), "HTTP 400"],
  ["der Ersatz ist voll", KASSE_BEZAHLEN, antwortK6(HTTP_BEGRENZT), "HTTP 429"],
  ["Hermes ist bei der Rückkehr gestört", KASSE_RUECKKEHR, antwortK6(HTTP_NICHT_VERFUEGBAR), "HTTP 503"],
];

for (const [name, pfad, antwort, grund] of KAUF_ABBRUECHE) {
  test(`Neukunde H1: ${name}, dann endet der Kunde dort mit ${grund} und fragt keinen Kontostand ab`, (t) => {
    const { stand, zeilen, zaehler } = laufeKunde(t, { welt: { kaufAntworten: { [pfad]: antwort } } });
    const letzte = stand.anfragen.at(-1);
    assert.equal(letzte.url.pathname, pfad, "nach der Ablehnung kommt keine Anfrage mehr");
    assert.equal(stand.zustandAbfragen, 0);
    assert.equal(zaehler("ablauf_fehler"), 1);
    assert.equal(zeilen.length, 1);
    assert.ok(zeilen[0].endsWith(`| route_abo | ${grund}`), `die Fehlerzeile nennt route_abo und ${grund}, war ${zeilen[0]}`);
  });
}

test("Neukunde H1: hat der Kunde schon ein Abo, zahlt er nicht noch einmal, wartet ohne Fehler auf die Nummer und ruft an", (t) => {
  const aboVorhanden = jsonAntwort({ error: "subscription_exists", zustand: "aktiv" }, HTTP_KONFLIKT);
  const { stand, zeilen, zaehler } = laufeKunde(t, { welt: { kaufAntworten: { [KASSE_OEFFNEN]: aboVorhanden } } });
  assert.deepEqual(zeilen, []);
  assert.deepEqual(kaufSchritte(stand), [`POST ${STAGING}${KASSE_OEFFNEN}`], "nach der Auskunft kein weiterer Kaufschritt");
  assert.ok(anfrageAn(stand, KASSE_OEFFNEN).erwartet.includes(HTTP_KONFLIKT), "k6 zählt die Auskunft nicht als fehlgeschlagene Anfrage");
  assert.equal(zaehler("ablauf_fehler"), 0);
  assert.equal(zaehler("anrufe_beendet"), 1);
});

test("Neukunde H1: antwortet Hermes beim Kontostand nur mit 429, endet der Kunde ohne Anruf mit kontostand_begrenzt statt nummer_fehlt", (t) => {
  const { stand, zeilen, zaehler } = laufeKunde(t, { welt: { nummerBegrenzt: true } });
  assert.deepEqual(mcpAufrufe(stand), [], "ohne Nummer gibt es keinen Anruf");
  assert.equal(zaehler("ablauf_fehler"), 1);
  assert.ok(zeilen.some((zeile) => zeile.includes("kontostand_begrenzt")), `die Fehlerzeile nennt kontostand_begrenzt, war ${zeilen.join(" / ")}`);
  assert.ok(!zeilen.some((zeile) => zeile.includes("nummer_fehlt")), `keine Fehlerzeile nummer_fehlt, war ${zeilen.join(" / ")}`);
});

test("Neukunde H1: meldet get_call_status schon einen Endstatus, entfaellt das Warten auf Ereignisse", (t) => {
  const { stand, zaehler } = laufeKunde(t, { welt: { anrufStatus: () => "completed" } });
  const namen = werkzeugNamen(stand);
  assert.ok(!namen.includes("await_call_event"), `kein await_call_event, Werkzeuge waren ${namen.join(", ")}`);
  assert.equal(namen.at(-1), "get_call_result");
  assert.equal(zaehler("anrufe_beendet"), 1);
});

test("Neukunde H1: ohne done wartet der Kunde hoechstens 90 s seit place_call auf Ereignisse und holt dann das Ergebnis", (t) => {
  const ereignisse = [{ event: "none", event_id: null, questions: [] }];
  const ergebnis = anrufErgebnis({ zusammenfassung: null, offen: true, reached: null });
  const { stand, zaehler } = laufeKunde(t, { welt: { ereignisse, ereignisDauerMs: LANGES_WARTEN_MS, ergebnis } });
  const warten = werkzeugNamen(stand).filter((name) => name === "await_call_event").length;
  assert.ok(warten >= 1 && warten <= Math.ceil(ANRUF_FRIST_MS / LANGES_WARTEN_MS), `das Warten endet nach 90 s, await_call_event lief ${warten} Mal`);
  assert.equal(werkzeugNamen(stand).at(-1), "get_call_result");
  assert.equal(zaehler("anrufe_beendet"), 0, "ein nicht abgeschlossener Anruf zaehlt nicht als beendet");
});

test("Neukunde H1: der Staging-Treiber hat in kurz die Szenarien kunde, web und web_erster, ohne festes Token und ohne Webhooks", () => {
  assert.deepEqual(Object.keys(ablaeufe.options.scenarios).sort(), ["kunde", "web", "web_erster"]);
});

test("Neukunde H1: get_call_result hat kein Feld status, der Anruf zaehlt als beendet, weil das done-Ereignis completed meldet", (t) => {
  const { zaehler } = laufeKunde(t);
  assert.equal(Object.hasOwn(anrufErgebnis(), "status"), false, "die Attrappe liefert get_call_result in der echten Form");
  assert.equal(zaehler("anrufe_beendet"), 1);
});

test("Neukunde H1: meldet das done-Ereignis failed, zaehlt der Anruf nicht als beendet, auch wenn get_call_result ein Ergebnis liefert", (t) => {
  const ereignisse = [{ event: "done", event_id: null, questions: [], status: "failed" }];
  const { stand, zaehler } = laufeKunde(t, { welt: { ereignisse } });
  assert.equal(werkzeugNamen(stand).at(-1), "get_call_result");
  assert.equal(zaehler("anrufe_beendet"), 0, "der Endstatus kommt aus dem done-Ereignis, nicht aus get_call_result");
});

test("Neukunde H1: meldet get_call_status schon failed, zaehlt der Anruf nicht als beendet, auch wenn get_call_result ein Ergebnis liefert", (t) => {
  const { zaehler } = laufeKunde(t, { welt: { anrufStatus: () => "failed" } });
  assert.equal(zaehler("anrufe_beendet"), 0, "der Endstatus kommt aus get_call_status, nicht aus get_call_result");
});

const metrik = (werte) => ({ values: werte });

for (const [name, treiber] of [
  ["ohne Angabe zu Wartezeiten", ablaeufe],
  ["mit ausgeschalteten Wartezeiten", ablaeufeOhneWartezeiten],
]) {
  test(`Neukunde H1 Ergebnis: ${name} meldet der Staging-Lauf genau seine Routen mit Durchschnitt, p95 und Budget, route_app_login wird bewertet`, () => {
    const routen = Object.fromEntries(Object.keys(ERWARTETE_ROUTEN).map((name, stelle) => [name, metrik({ avg: stelle + 1, "p(95)": stelle + 10 })]));
    const daten = { metrics: { ...routen, dropped_iterations: metrik({ count: 3 }) } };
    const ergebnis = JSON.parse(Object.values(treiber.handleSummary(daten))[0]);
    const gemeldet = Object.fromEntries(ergebnis.routen.map((route) => [route.name, route]));
    assert.deepEqual(Object.keys(gemeldet).sort(), Object.keys(ERWARTETE_ROUTEN).sort());
    Object.keys(ERWARTETE_ROUTEN).forEach((name, stelle) => {
      assert.deepEqual(gemeldet[name], { name, budgetMs: ERWARTETE_ROUTEN[name], mittelMs: stelle + 1, istMs: stelle + 10 }, `Route ${name}`);
    });
    assert.equal(ergebnis.verpassteStarts, 3, "dropped_iterations steht als verpasste Starts im Ergebnis");
    assert.equal(ergebnis.ausgelassen, undefined);
  });
}

test("Neukunde H1 Ergebnis: ohne Login-Messwert wird der Staging-Lauf rot, Routen ohne Budget machen ihn nie rot", () => {
  const mitBudget = Object.keys(ERWARTETE_ROUTEN).filter((name) => ERWARTETE_ROUTEN[name] !== null && name !== "route_app_login");
  const ohneBudget = Object.keys(ERWARTETE_ROUTEN).filter((name) => ERWARTETE_ROUTEN[name] === null);
  const routen = Object.fromEntries([...mitBudget.map((name) => [name, metrik({ avg: 1, "p(95)": 2 })]), ...ohneBudget.map((name) => [name, metrik({ avg: 50_000, "p(95)": 90_000 })])]);
  const ergebnis = JSON.parse(Object.values(ablaeufe.handleSummary({ metrics: routen }))[0]);
  const routenGruende = bewerteLauf(ergebnis).gruende.filter((grund) => grund.includes(":route_"));
  assert.deepEqual(routenGruende, ["messwert_fehlt:route_app_login"]);
});

test("Neukunde H1 Ergebnis: ohne ausgelassene Starts meldet der Lauf 0 verpasste Starts", () => {
  const ergebnis = JSON.parse(Object.values(ablaeufe.handleSummary({ metrics: {} }))[0]);
  assert.equal(ergebnis.verpassteStarts, 0);
});

const istEingehend = ({ url, methode }) => methode === "POST" && url.origin === ERSATZ && url.pathname === "/ersatz/eingehend";
const IST_EINGEHEND = [
  [0, true],
  [1, false],
  [2, false],
  [3, false],
  [4, false],
  [5, true],
  [6, false],
  [9, false],
  [10, true],
  [11, false],
];

for (const [nummer, eingehend] of IST_EINGEHEND) {
  test(`Neukunde H2: Iteration ${nummer} des Szenarios kunde ${eingehend ? "wird angerufen (jede fuenfte bei 20 Prozent)" : "ruft selbst an"}`, (t) => {
    const { stand } = laufeKunde(t, { nummer });
    assert.equal(stand.anfragen.some(istEingehend), eingehend, `Iteration ${nummer}: eingehender Anruf beim Ersatz ${eingehend ? "erwartet" : "nicht erwartet"}`);
    assert.equal(werkzeugNamen(stand).includes("place_call"), !eingehend, `Iteration ${nummer}: place_call ${eingehend ? "entfaellt" : "erwartet"}`);
  });
}

test("Neukunde H2: der eingehende Anruf kommt nach dem MCP-Token beim Ersatz mit Zugang, von einer Mobilnummer an die eigene Nummer des Kunden", (t) => {
  const { stand, zeilen, zaehler, trend } = laufeKunde(t, { nummer: 0 });
  assert.deepEqual(zeilen, [], "der eingehende Gutfall schreibt keine Fehlerzeile");
  pruefeReihenfolge(stand, [`GET ${STAGING}/api/self-service/state`, `POST ${ERSATZ}/oauth/token`, `POST ${ERSATZ}/ersatz/eingehend`, `POST ${STAGING}/mcp`]);
  const meldungen = stand.anfragen.filter(istEingehend);
  assert.equal(meldungen.length, 1, "genau ein eingehender Anruf je Kunde");
  const [meldung] = meldungen;
  assert.equal(meldung.kopf.authorization, `Bearer ${ERSATZ_ZUGANG_TESTWERT}`);
  const { from, to } = JSON.parse(meldung.koerper);
  assert.equal(to, EIGENE_NUMMER, "der Ersatz ruft die Nummer an, die der Kunde beim Warten bekommen hat");
  assert.match(from, /^\+49151\d+$/, "der Anrufer hat eine Mobilnummer");
  assert.equal(trend("route_eingehend").length, 1);
  assert.equal(zaehler("anrufe_gestartet"), 1, "der eingehende Anruf zaehlt als gestartet");
  assert.equal(zaehler("anrufe_beendet"), 1, "der abgeschlossene eingehende Anruf zaehlt als beendet");
  assert.equal(zaehler("ablauf_fehler"), 0);
});

test("Neukunde H2: nach dem eingehenden Anruf fragt der Kunde list_calls alle 4 s ab, bis der Anruf als inbound und completed dasteht", (t) => {
  const { stand, trend } = laufeKunde(t, { nummer: 0 });
  const listen = werkzeugNamen(stand).filter((name) => name === "list_calls").length;
  const bisFertig = EINGEHEND_GESPRAECH_MS / (ANRUFLISTE_TAKT_S * MS_JE_SEKUNDE);
  assert.ok(listen >= bisFertig && listen <= bisFertig + 2, `etwa ${bisFertig + 1} Abfragen bis zum Ende nach ${EINGEHEND_GESPRAECH_MS} ms, waren ${listen}`);
  assert.equal(trend("route_anrufliste").length, listen, "jede Abfrage der Anrufliste zaehlt zur Route route_anrufliste");
  assert.ok(stand.schlaf.filter((sekunden) => sekunden === ANRUFLISTE_TAKT_S).length >= listen - 1, `zwischen zwei Abfragen der Anrufliste liegen 4 s, Pausen waren ${stand.schlaf.join(", ")}`);
  assert.equal(werkzeugNamen(stand).at(-1), "list_calls", "nach dem fertigen Anruf fragt der Kunde nicht weiter");
});

test("Neukunde H2: endet der eingehende Anruf nicht, hoert der Kunde nach 90 s auf, ein frueherer ausgehender Anruf zaehlt nicht als beendet", (t) => {
  const { stand, zaehler } = laufeKunde(t, { nummer: 0, welt: { eingehendFertigNachMs: Number.POSITIVE_INFINITY } });
  const listen = werkzeugNamen(stand).filter((name) => name === "list_calls").length;
  const hoechstens = Math.ceil(ANRUF_FRIST_MS / (ANRUFLISTE_TAKT_S * MS_JE_SEKUNDE)) + 1;
  assert.ok(listen >= hoechstens - 2 && listen <= hoechstens, `der Kunde wartet 90 s im Takt von 4 s, list_calls lief ${listen} Mal`);
  assert.equal(zaehler("anrufe_gestartet"), 1);
  assert.equal(zaehler("anrufe_beendet"), 0, "nur ein eingehender abgeschlossener Anruf zaehlt als beendet");
});

test("SG-30 Neukunde H2: beim eingehenden Anruf gehen Zugang und login_hint nur an den Ersatz, Sitzung und MCP-Token nur an Staging", (t) => {
  const { stand } = laufeKunde(t, { nummer: 0 });
  assert.ok(stand.anfragen.some(istEingehend), "der Kunde wurde angerufen");
  for (const anfrage of stand.anfragen) {
    const text = `${anfrage.url.href} ${JSON.stringify(anfrage.kopf)} ${typeof anfrage.koerper === "string" ? anfrage.koerper : JSON.stringify(anfrage.koerper ?? "")}`;
    if ([SITZUNG, KAUF, MCP_ZUGRIFF].some((geheim) => text.includes(geheim))) assert.equal(anfrage.url.origin, STAGING, `Sitzung, Kauf-Cookie oder MCP-Token an ${anfrage.url.origin}`);
    if (text.includes(ERSATZ_ZUGANG_TESTWERT) || anfrage.url.searchParams.has("login_hint")) assert.equal(anfrage.url.origin, ERSATZ, `Zugang oder login_hint an ${anfrage.url.origin}`);
  }
});

const MS_JE_MINUTE = 60_000;
const ERLAUBTE_EINSTELLUNGEN = Object.freeze(["agentName", "agentStyle", "greeting", "allowPersonalData", "allowBankData"]);
const NUR_EINSCHRAENKEN = Object.freeze(["allowPersonalData", "allowBankData"]);
const ZUFALL_OBEN = 0.9999;

function laufeBesuch(t, { treiber = ablaeufe, minuten, zufall = 0 }) {
  t.mock.timers.enable({ apis: ["Date"], now: START_MS });
  const zeilen = [];
  t.mock.method(console, "error", (zeile) => zeilen.push(String(zeile)));
  t.mock.method(console, "log", () => undefined);
  t.mock.method(Math, "random", () => zufall);
  k6.zaehler = [];
  k6.trends = [];
  k6.exec.scenario.name = "web";
  k6.exec.scenario.iterationInTest = 0;
  k6.exec.instance = { currentTestRunDuration: minuten * MS_JE_MINUTE };
  const stand = baueWelt(t, { nummerAktivAb: 0 });
  const { web } = treiber.options.scenarios;
  const name = web?.exec;
  assert.equal(typeof treiber[name], "function", "das Szenario web nennt eine exportierte Funktion des Treibers");
  treiber[name]();
  const zaehler = (metrik) => k6.zaehler.filter(([eintrag, wert]) => eintrag === metrik && wert > 0).reduce((summe, [, wert]) => summe + wert, 0);
  const trend = (metrik) => k6.trends.filter(([eintrag]) => eintrag === metrik).map(([, wert]) => wert);
  return { stand, zeilen, zaehler, trend };
}

const kundeVon = (stand) => {
  const [hinweis] = loginHinweise(stand);
  const treffer = /^k6-.+-kunde-(\d+)@last\.invalid$/.exec(hinweis ?? "");
  assert.ok(treffer, `der Besuch meldet sich als Kunde des Szenarios kunde an, login_hint war ${hinweis}`);
  return Number(treffer[1]);
};

test("Neukunde H2: ein Web-Besuch meldet einen angelegten Kunden an und ruft /app, Kontostand, Abrechnungsstand und Einstellungen auf", (t) => {
  const { stand, zeilen, zaehler, trend } = laufeBesuch(t, { minuten: 1 });
  assert.deepEqual(zeilen, [], "der Besuch schreibt keine Fehlerzeile");
  pruefeReihenfolge(stand, [
    `GET ${STAGING}/auth/login`,
    `GET ${ERSATZ}/user_management/authorize`,
    `GET ${STAGING}/auth/callback`,
    `GET ${STAGING}/app/`,
    `GET ${STAGING}/api/self-service/state`,
    `GET ${STAGING}/api/self-service/billing/status`,
    `POST ${STAGING}/api/self-service/settings`,
  ]);
  const erwartetJePfad = [
    ["/app/", [HTTP_OK]],
    ["/api/self-service/state", [HTTP_OK, HTTP_ABGELEHNT]],
    ["/api/self-service/billing/status", [HTTP_OK, HTTP_ABGELEHNT]],
    ["/api/self-service/settings", [HTTP_OK, HTTP_ABGELEHNT]],
  ];
  for (const [pfad, erwartet] of erwartetJePfad) {
    const anfrage = stand.anfragen.find((eintrag) => eintrag.url.pathname === pfad);
    assert.equal(cookieWerte(anfrage.kopf)[SITZUNGS_COOKIE], SITZUNG, `${pfad} mit der Sitzung des Kunden`);
    assert.deepEqual([...(anfrage.erwartet ?? [])].sort((links, rechts) => links - rechts), erwartet, `${pfad} erwartet ${erwartet.join(" oder ")}, weil der besuchte Kunde noch auf Stripe oder seine Nummer warten kann`);
  }
  assert.deepEqual([trend("route_app").length, trend("route_kontostand").length, trend("route_abrechnung").length, trend("route_einstellungen").length], [1, 1, 1, 1]);
  assert.equal(trend("route_app_login").length, 2, "der Besuch meldet sich wie ein Kunde an");
  assert.equal(zaehler("ablauf_fehler"), 0);
});

test("Neukunde H2: ein Web-Besuch schliesst kein Abo ab, ruft nicht an und meldet keinen eingehenden Anruf", (t) => {
  const { stand, zaehler } = laufeBesuch(t, { minuten: 1 });
  assert.deepEqual(pfade(stand).filter((pfad) => KAUF_SCHRITTE.includes(pfad)), [], "kein Abo beim Besuch");
  assert.deepEqual(mcpAufrufe(stand), [], "kein MCP beim Besuch");
  assert.ok(!stand.anfragen.some(istEingehend), "kein eingehender Anruf beim Besuch");
  assert.equal(zaehler("anrufe_gestartet"), 0);
});

test("Neukunde H2: der Web-Besuch aendert nur eine Einstellung, die der Kunde selbst aendern darf", (t) => {
  const { stand } = laufeBesuch(t, { minuten: 1 });
  const anfrage = stand.anfragen.find((eintrag) => eintrag.url.pathname === "/api/self-service/settings");
  const koerper = JSON.parse(anfrage.koerper);
  const schluessel = Object.keys(koerper);
  assert.ok(schluessel.length > 0, "der Besuch aendert etwas");
  assert.deepEqual(schluessel.filter((name) => !ERLAUBTE_EINSTELLUNGEN.includes(name)), [], `nur erlaubte Einstellungen, waren ${schluessel.join(", ")}`);
  for (const name of NUR_EINSCHRAENKEN.filter((eintrag) => Object.hasOwn(koerper, eintrag))) assert.equal(koerper[name], false, `${name} darf nur abgeschaltet werden`);
});

const BESUCH_NUMMERN = [
  ["kurz", "in Minute 0 nur Kunde 0", ablaeufe, 0, ZUFALL_OBEN, [0]],
  ["kurz", "in Minute 1 nur Kunde 0", ablaeufe, 1, ZUFALL_OBEN, [0]],
  ["kurz", "in Minute 11 mit kleinstem Zufall Kunde 0", ablaeufe, 11, 0, [0]],
  ["kurz", "in Minute 11 mit groesstem Zufall Kunde 9 oder 10 (1 Kunde je Minute seit Minute 1)", ablaeufe, 11, ZUFALL_OBEN, [9, 10]],
  ["spitze", "in Minute 11 mit groesstem Zufall Kunde 39 oder 40 (niedrigste Rate 4 je Minute)", ablaeufeSpitze, 11, ZUFALL_OBEN, [39, 40]],
];

for (const [art, name, treiber, minuten, zufall, erlaubt] of BESUCH_NUMMERN) {
  test(`Neukunde H2: Art ${art}, ein Web-Besuch ${name}`, (t) => {
    const { stand } = laufeBesuch(t, { treiber, minuten, zufall });
    const nummer = kundeVon(stand);
    assert.ok(erlaubt.includes(nummer), `erwartet Kunde ${erlaubt.join(" oder ")}, war ${nummer}`);
  });
}

function laufeNeukunde(t, { nummer = 0, welt = {} } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: START_MS });
  const zeilen = [];
  t.mock.method(console, "error", (zeile) => zeilen.push(String(zeile)));
  t.mock.method(console, "log", () => undefined);
  k6.zaehler = [];
  k6.trends = [];
  k6.exec.scenario.name = "neukunden";
  k6.exec.scenario.iterationInTest = nummer;
  const stand = baueWelt(t, welt);
  const { neukunden } = ablaeufeSpitze.options.scenarios;
  const name = neukunden?.exec;
  assert.equal(typeof ablaeufeSpitze[name], "function", "das Szenario neukunden in spitze nennt eine exportierte Funktion des Treibers");
  ablaeufeSpitze[name]();
  const zaehler = (metrik) => k6.zaehler.filter(([eintrag, wert]) => eintrag === metrik && wert > 0).reduce((summe, [, wert]) => summe + wert, 0);
  return { stand, zeilen, zaehler };
}

test("Neukunde H2: ein Neukunde der Welle in spitze meldet sich an, zahlt das Abo und wartet auf die Nummer, ohne Token und ohne Anruf", (t) => {
  const { stand, zeilen, zaehler } = laufeNeukunde(t, { nummer: 0 });
  assert.deepEqual(zeilen, []);
  pruefeReihenfolge(stand, [`GET ${STAGING}/auth/login`, `GET ${ERSATZ}/user_management/authorize`, `GET ${STAGING}/auth/callback`, ...KAUF_SCHRITTE, `GET ${STAGING}/api/self-service/state`]);
  assert.equal(stand.zustandAbfragen, 3, "der Neukunde wartet, bis die Nummer aktiv ist, und dann nicht mehr");
  assert.deepEqual(mcpAufrufe(stand), [], "kein Anruf");
  assert.ok(!pfade(stand).some((pfad) => pfad.includes("/oauth/")), "kein MCP-Token");
  assert.ok(!stand.anfragen.some(istEingehend), "kein eingehender Anruf, auch nicht bei Iteration 0");
  assert.deepEqual(loginHinweise(stand), [email("neukunden", 0)], "die E-Mail nennt das Szenario neukunden");
  assert.equal(zaehler("anrufe_gestartet"), 0);
});

test("Neukunde H2: kommt die Nummer eines Neukunden nicht, endet er mit nummer_fehlt", (t) => {
  const { stand, zeilen, zaehler } = laufeNeukunde(t, { nummer: 3, welt: { nummerAktivAb: Number.POSITIVE_INFINITY } });
  assert.equal(stand.zustandAbfragen, NUMMER_ABFRAGEN_HOECHSTENS);
  assert.equal(zaehler("ablauf_fehler"), 1);
  assert.ok(zeilen.some((zeile) => zeile.includes("nummer_fehlt")), `die Fehlerzeile nennt nummer_fehlt, war ${zeilen.join(" / ")}`);
});

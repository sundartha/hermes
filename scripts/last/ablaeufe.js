import http from "k6/http";
import exec from "k6/execution";
import { sleep } from "k6";
import { Counter, Trend } from "k6/metrics";

import { BROWSER_VERBINDUNGEN, GRENZ_VERSUCHE, GRENZEN, KUNDEN_GRENZEN, kaeuferSzenario, kundenSzenarien, nachschauSzenario } from "./arten.mjs";
import { baueErgebnis, CI_ROUTEN, fehlerZeile, grenzZeile, STAGING_ROUTEN, waehleSzenarien, zaehleKundenwege, zaehleNachschau } from "./ergebnis.js";
import { ueberGrenze, ueberRestminuten } from "./grenzweg.mjs";
import { szenarioFuer } from "./bestand-stufen.mjs";
import { ausgangOffen, bestandskunde as bestandskundeWeg, kaeufer as kaeuferWeg, kundenweg, neukunde, schaueNach, webBesuch } from "./kundenweg.js";

const UMGEBUNG = globalThis.__ENV;
const konfig = JSON.parse(globalThis.open(UMGEBUNG.LAST_KONFIG));
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_UNAUTHORIZED = 401;
const LAST_BEGRUESSUNGSSATZ = "Ich rufe an, um einen Lasttest durchzuführen.";
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_NICHT_VERFUEGBAR = 503;
const INSTANZ_KOPF = "X-Hermes-Instanz";
const ANRUF_FRIST_MS = 90000;
const TAKT_S = 0.5;
const ENDSTATUS = ["completed", "failed", "cancelled", "no_answer", "busy"];
const ZIEL_VORWAHL = "+49151";
const NUTZER_STELLEN = 3;
const LAUFNUMMER_STELLEN = 5;
const FORMULAR = { "Content-Type": "application/x-www-form-urlencoded" };
const JSON_KOPF = { "Content-Type": "application/json" };

const ablaufFehler = new Counter("ablauf_fehler");
const abgelehnt = new Counter("abgelehnt");
const gestartet = new Counter("anrufe_gestartet");
const unklarGestartet = new Counter("anrufstarts_unklar");
const antworten503 = new Counter("antworten_503");
const beendet = new Counter("anrufe_beendet");
const rueckfragen = new Counter("rueckfragen_beantwortet");
const kundenwege = { bestandskunden: new Counter("kundenwege_bestandskunden"), neukunden: new Counter("kundenwege_neukunden") };
const nachschauErledigt = new Counter("nachschau_erledigt");
const wartezeit = new Trend("anruf_wartezeit", true);
const routen = Object.fromEntries(Object.keys({ ...CI_ROUTEN, ...STAGING_ROUTEN }).map((name) => [name, new Trend(name, true)]));

const SZENARIEN = {
  mcp_anmeldung: { executor: "constant-vus", vus: 2, duration: "10s", exec: "mcpAnmeldung" },
  anruf: { executor: "per-vu-iterations", vus: 3, iterations: 3, maxDuration: "120s", exec: "anruf" },
  webhooks: {
    executor: "constant-arrival-rate",
    rate: 10,
    timeUnit: "1s",
    duration: "10s",
    preAllocatedVUs: 5,
    exec: "webhooks",
  },
  app_login: { executor: "per-vu-iterations", vus: 2, iterations: 5, maxDuration: "60s", exec: "appLogin" },
};

function szenarienFuerLauf() {
  if (konfig.nachschau) return { nachschau: nachschauSzenario(konfig.nachschau.length) };
  if (konfig.bestand) return { bestand: szenarioFuer(konfig.bestand) };
  if (konfig.kaeufer) return { kaeufer: kaeuferSzenario(konfig.kaeufer) };
  return konfig.kundenweg === true ? kundenSzenarien(konfig.art, konfig.rate, konfig.gleichzeitigeKunden) : waehleSzenarien(SZENARIEN, konfig.szenarien);
}

const szenarien = szenarienFuerLauf();

export const options = { scenarios: szenarien, batchPerHost: konfig.kaeufer ? BROWSER_VERBINDUNGEN : GRENZ_VERSUCHE };

export function setup() {
  ablaufFehler.add(0);
  abgelehnt.add(0);
  gestartet.add(0);
  unklarGestartet.add(0);
  antworten503.add(0);
  beendet.add(0);
  rueckfragen.add(0);
}

function anfrageAus({ methode = "POST", url, koerper = null, kopf, erwartet, ohneInhalt = false }) {
  const inhalt = ohneInhalt ? { responseType: "none" } : {};
  return [methode, url, koerper, { headers: kopf, redirects: 0, responseCallback: http.expectedStatuses(...[erwartet].flat()), ...inhalt }];
}

function zaehleAntwort(antwort) {
  if (antwort.status === HTTP_NICHT_VERFUEGBAR) antworten503.add(1);
}

function sendenGleichzeitig(anfragen) {
  const antworten = http.batch(anfragen.map(anfrageAus));
  antworten.forEach(zaehleAntwort);
  return antworten;
}

function senden({ route, ...anfrage }) {
  const antwort = http.request(...anfrageAus(anfrage));
  zaehleAntwort(antwort);
  if (route !== undefined) routen[route].add(antwort.timings.duration);
  return antwort;
}

function leseRpc(antwort) {
  const text = String(antwort.body).trim();
  const datenzeile = text.split(/\r?\n/).find((zeile) => zeile.startsWith("data:")) || "";
  const roh = text.startsWith("{") ? text : datenzeile.slice("data:".length).trim();
  try {
    return roh ? JSON.parse(roh) : null;
  } catch {
    return null;
  }
}

function mcpAnfrage({ ziel, token, nachricht }) {
  const kopf = { ...JSON_KOPF, Accept: "application/json, text/event-stream" };
  if (token) kopf.Authorization = `Bearer ${token}`;
  const erwartet = token ? HTTP_OK : HTTP_UNAUTHORIZED;
  return { url: `${ziel}/mcp`, koerper: JSON.stringify(nachricht), kopf, erwartet };
}

function mcp({ route, ...aufruf }) {
  return senden({ route, ...mcpAnfrage(aufruf) });
}

function meldeFehler(route, text) {
  console.error(fehlerZeile({ szenario: exec.scenario.name, route, text }));
  ablaufFehler.add(1);
}

function meldeBeleg(zeile) {
  console.log(zeile);
}

function werkzeugFehlertext(antwort, ergebnis) {
  if (antwort.status !== HTTP_OK) return `HTTP ${antwort.status}`;
  if (!ergebnis) return "ohne Ergebnis";
  return ergebnis.content?.[0]?.text ?? "isError ohne Text";
}

function istBegrenzerAblehnung(ergebnis) {
  return Boolean(ergebnis?.isError && konfig.ablehnungstexte?.includes(ergebnis.content?.[0]?.text));
}

function istAusgangOffen(antwort, ergebnis) {
  if (ergebnis) return Boolean(konfig.unklarTexte?.includes(ergebnis.content?.[0]?.text));
  return antwort.status === HTTP_OK || ausgangOffen(antwort.status);
}

function werkzeugNachricht(name, argumente) {
  return { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: argumente } };
}

function leseWerkzeug(antwort) {
  const rpc = antwort.status === HTTP_OK ? leseRpc(antwort) : null;
  return rpc ? rpc.result : null;
}

function ablehnungsGrund(ergebnis) {
  if (!ergebnis?.isError) return undefined;
  const text = ergebnis.content?.[0]?.text;
  return konfig.grundTexte?.[text];
}

function werkzeugeGleichzeitig({ ziel, token, name, argumenteListe }) {
  const anfragen = argumenteListe.map((argumente) => mcpAnfrage({ ziel, token, nachricht: werkzeugNachricht(name, argumente) }));
  return sendenGleichzeitig(anfragen).map(grenzAntwort);
}

function grenzAntwort(antwort) {
  const ergebnis = leseWerkzeug(antwort);
  return { ergebnis, instanz: antwort.headers[INSTANZ_KOPF], grund: ablehnungsGrund(ergebnis), fehlertext: werkzeugFehlertext(antwort, ergebnis) };
}

function werkzeugOhneZaehlung({ ziel, token, name, argumente }) {
  return grenzAntwort(mcp({ ziel, token, nachricht: werkzeugNachricht(name, argumente) }));
}

function werkzeugAntwort({ route, ziel, token, name, argumente }) {
  const antwort = mcp({ route, ziel, token, nachricht: werkzeugNachricht(name, argumente) });
  const ergebnis = leseWerkzeug(antwort);
  const grund = ablehnungsGrund(ergebnis);
  if (KUNDEN_GRENZEN.includes(grund)) meldeBeleg(grenzZeile({ gruppe: "normal", ausgang: "abgewiesen", grund }));
  if (istBegrenzerAblehnung(ergebnis)) {
    abgelehnt.add(1);
    return { offen: false };
  }
  if (!ergebnis || ergebnis.isError) {
    meldeFehler(route, werkzeugFehlertext(antwort, ergebnis));
    return { offen: istAusgangOffen(antwort, ergebnis) };
  }
  return { ergebnis: ergebnis.structuredContent, offen: false };
}

function werkzeugErgebnis(aufruf) {
  return werkzeugAntwort(aufruf).ergebnis;
}

export function mcpAnmeldung() {
  const ziel = konfig.ziele[exec.scenario.iterationInTest % konfig.ziele.length];
  const route = "route_mcp_anmeldung";
  const ohne = mcp({ route, ziel, token: "", nachricht: { jsonrpc: "2.0", id: 1, method: "initialize" } });
  if (ohne.status !== HTTP_UNAUTHORIZED) meldeFehler(route, `erwartet 401, erhalten ${ohne.status}`);
  const mit = mcp({ route, ziel, token: konfig.tokens[0], nachricht: { jsonrpc: "2.0", id: 2, method: "tools/list" } });
  const antwort = mit.status === HTTP_OK ? leseRpc(mit) : null;
  if (!antwort || !antwort.result || !antwort.result.tools) {
    meldeFehler(route, `erwartet 200 mit Werkzeugliste, erhalten ${mit.status}`);
  }
  sleep(TAKT_S);
}

function warteBisEnde({ ziel, token, anrufId, beginn }) {
  let gemessen = false;
  while (Date.now() - beginn < ANRUF_FRIST_MS) {
    const argumente = { call_id: anrufId, language: "de" };
    const stand = werkzeugErgebnis({ route: "route_anruf_status", ziel, token, name: "get_call_status", argumente });
    if (stand && !gemessen && stand.status !== "dialing") {
      wartezeit.add(Date.now() - beginn);
      gemessen = true;
    }
    if (stand && ENDSTATUS.includes(stand.status)) return stand.status;
    sleep(TAKT_S);
  }
  return "frist";
}

export function anruf() {
  const nummer = exec.vu.idInTest;
  const lauf = exec.vu.iterationInScenario;
  const ziel = konfig.ziele[(nummer + lauf) % konfig.ziele.length];
  const token = konfig.tokens[(nummer - 1) % konfig.tokens.length];
  const beginn = Date.now();
  const to = `${ZIEL_VORWAHL}${String(nummer).padStart(NUTZER_STELLEN, "0")}${String(lauf).padStart(LAUFNUMMER_STELLEN, "0")}`;
  const argumente = { to, objective: `Lastlauf Auftrag ${to}`, language: "de", opening_sentence: LAST_BEGRUESSUNGSSATZ };
  const angelegt = werkzeugErgebnis({ route: "route_place_call", ziel, token, name: "place_call", argumente });
  if (!angelegt) return;
  gestartet.add(1);
  const anrufId = angelegt.call_id;
  const ende = warteBisEnde({ ziel, token, anrufId, beginn });
  const abfrage = { route: "route_anruf_ergebnis", ziel, token, name: "get_call_result", argumente: { call_id: anrufId, language: "de" } };
  const ergebnis = werkzeugErgebnis(abfrage);
  if (ende === "completed" && ergebnis && konfig.rotprobe !== "verwerfen") beendet.add(1);
}

function telnyx(ziel, webhook, erwartet) {
  const kopf = { ...FORMULAR, ...webhook.kopf };
  const url = `${ziel}/voice/status`;
  return senden({ route: "route_webhook_telnyx", url, koerper: webhook.koerper, kopf, erwartet });
}

export function webhooks() {
  const nummer = exec.scenario.iterationInTest;
  const ziel = konfig.ziele[nummer % konfig.ziele.length];
  const gueltig = konfig.webhooks.gueltig;
  const ungueltig = konfig.webhooks.ungueltig;
  const zuAnnehmen = konfig.rotprobe === "fehler" ? ungueltig : gueltig;
  const angenommen = telnyx(ziel, zuAnnehmen[nummer % zuAnnehmen.length], HTTP_OK);
  const abgelehnt = telnyx(ziel, ungueltig[nummer % ungueltig.length], HTTP_FORBIDDEN);
  if (konfig.werkzeugToken) {
    const kopf = { ...JSON_KOPF, "x-hermes-tool-token": konfig.werkzeugToken };
    const url = `${ziel}/webhooks/elevenlabs/consult`;
    senden({ route: "route_webhook_elevenlabs", url, koerper: "{}", kopf, erwartet: HTTP_NOT_FOUND });
  }
  if (angenommen.status !== HTTP_OK || abgelehnt.status !== HTTP_FORBIDDEN) {
    meldeFehler("route_webhook_telnyx", `erwartet 200/403, erhalten ${angenommen.status}/${abgelehnt.status}`);
  }
}

function sitzungsKopf(antwort) {
  const cookie = Object.entries(antwort.cookies).map(([name, werte]) => `${name}=${werte[0].value}`);
  return { Cookie: cookie.join("; ") };
}

export function appLogin() {
  const ziel = konfig.ziele[exec.scenario.iterationInTest % konfig.ziele.length];
  const route = "route_app_login";
  const koerper = JSON.stringify({ sub: konfig.appSub, email: konfig.appEmail });
  const login = senden({ route, url: `${ziel}/auth/dev-login`, koerper, kopf: JSON_KOPF, erwartet: HTTP_WEITERLEITUNG });
  const url = `${ziel}/api/self-service/state`;
  const stand = senden({ route, methode: "GET", url, kopf: sitzungsKopf(login), erwartet: HTTP_OK });
  if (login.status !== HTTP_WEITERLEITUNG || stand.status !== HTTP_OK) {
    meldeFehler(route, `erwartet 302/200, erhalten ${login.status}/${stand.status}`);
  }
}

function alsKunde() {
  return { konfig, hilfen: { senden, sendenGleichzeitig, werkzeugeGleichzeitig, werkzeugOhneZaehlung, werkzeugAntwort, werkzeugErgebnis, meldeFehler, meldeBeleg, gestartet, unklarGestartet, beendet, wartezeit, rueckfragen, kundenwege, nachschauErledigt } };
}

export function kunde() {
  kundenweg(alsKunde());
}

export function web() {
  webBesuch(alsKunde());
}

export function bestandskunde() {
  bestandskundeWeg(alsKunde());
}

export function nachschau() {
  schaueNach(alsKunde());
}

export function neukunden() {
  neukunde(alsKunde());
}

export function kaeufer() {
  kaeuferWeg(alsKunde());
}

function ueber(name) {
  ueberGrenze(alsKunde(), GRENZEN.find((grenze) => grenze.name === name));
}

export function grenzeGleichzeitig() {
  ueber("gleichzeitig");
}

export function grenzeStunde() {
  ueber("stunde");
}

export function grenzeZiel() {
  ueber("ziel");
}

export function grenzeMinuten() {
  ueberRestminuten(alsKunde());
}

function ergebnisAus(daten) {
  if (konfig.nachschau) return zaehleNachschau(daten);
  const ergebnis = baueErgebnis(daten, konfig.kundenweg === true ? STAGING_ROUTEN : CI_ROUTEN, konfig);
  if (Object.hasOwn(szenarien, "kunde")) ergebnis.kundenwege = zaehleKundenwege(daten);
  return ergebnis;
}

export function handleSummary(daten) {
  return { [UMGEBUNG.LAST_ERGEBNIS]: JSON.stringify(ergebnisAus(daten)) };
}

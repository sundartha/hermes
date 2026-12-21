import http from "k6/http";
import exec from "k6/execution";
import { sleep } from "k6";
import { randomBytes, sha256 } from "k6/crypto";
import { b64encode } from "k6/encoding";

import { ANTEILE, niedrigsteKundenRate } from "./arten.mjs";
import { ANRUFLISTE_TAKT_S, STATUS_TAKT_S, STUFEN, teileVon } from "./bestand-stufen.mjs";

const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_BEGRENZT = 429;
const HTTP_VERBOTEN = 403;
const SITZUNGS_COOKIE = "__Host-session";
const JSON_KOPF = { "Content-Type": "application/json" };
const FORMULAR = { "Content-Type": "application/x-www-form-urlencoded" };
const NUMMER_TAKT_S = 4;
const NUMMER_VERSUCHE = 90;
const ANRUF_FRIST_MS = 90000;
const PROZENT = 100;
const MS_JE_MINUTE = 60000;
const WEB_ERSTER_BESUCH_MIN = 1;
const KUNDEN_SZENARIO = "kunde";
const WEB_EINSTELLUNG = Object.freeze({ allowBankData: false });
const ENDSTATUS = ["completed", "failed", "cancelled", "no_answer", "busy"];
const ZIEL_VORWAHL = "+49151";
const ZIEL_STELLEN = 8;
const PKCE_BYTES = 32;
const SPRACHE = "de";
const TARIF = "starter";
const MCP_CLIENT = "k6-lasttreiber";
const MCP_RUECKRUF = "http://127.0.0.1:9/mcp-rueckruf";
const MCP_SCOPES = "openid email offline_access";
const AUFTRAG = "Ich möchte einen Tisch für zwei Personen am Freitagabend reservieren.";
const RUECKFRAGE_ANTWORT = "Ja, das passt so, bitte genau so umsetzen.";
const URSPRUNG = /^(https?):\/\/([^/?#]+)/i;
const STANDARD_PORT = Object.freeze({ http: /:80$/, https: /:443$/ });
const ROUTE_LOGIN = "route_app_login";

export function emailFuer(aufrufkennung, szenario, nummer) {
  return `k6-${aufrufkennung}-${szenario}-${nummer}@last.invalid`;
}

export function ursprungVon(adresse) {
  const treffer = URSPRUNG.exec(String(adresse ?? ""));
  if (!treffer) return undefined;
  const schema = treffer[1].toLowerCase();
  return `${schema}://${treffer[2].toLowerCase().replace(STANDARD_PORT[schema], "")}`;
}

function formular(werte) {
  return Object.entries(werte)
    .map(([name, wert]) => `${encodeURIComponent(name)}=${encodeURIComponent(wert)}`)
    .join("&");
}

function mitParametern(adresse, werte) {
  return `${adresse}${adresse.includes("?") ? "&" : "?"}${formular(werte)}`;
}

function parameterVon(adresse, name) {
  const treffer = new RegExp(`[?&]${name}=([^&#]*)`).exec(adresse);
  return treffer ? decodeURIComponent(treffer[1]) : undefined;
}

function kopfWert(antwort, name) {
  const treffer = Object.entries(antwort.headers ?? {}).find(([schluessel]) => schluessel.toLowerCase() === name.toLowerCase());
  return treffer ? treffer[1] : undefined;
}

function cookieKopf(cookies) {
  return Object.entries(cookies ?? {})
    .map(([name, werte]) => `${name}=${werte[0].value}`)
    .join("; ");
}

function lesJson(antwort) {
  try {
    return JSON.parse(antwort.body);
  } catch {
    return null;
  }
}

function cookieWert(antwort, name) {
  const eintraege = antwort.cookies?.[name];
  return eintraege?.[0]?.value;
}

function fehler(kunde, route, text) {
  kunde.hilfen.meldeFehler(route, text);
  return null;
}

function loginBeiHermes(kunde, email) {
  const { konfig, hilfen } = kunde;
  const ziel = konfig.ziele[0];
  const start = hilfen.senden({ route: ROUTE_LOGIN, methode: "GET", url: `${ziel}/auth/login`, kopf: {}, erwartet: HTTP_WEITERLEITUNG });
  if (start.status === HTTP_BEGRENZT) return fehler(kunde, ROUTE_LOGIN, "login_begrenzt");
  if (start.status !== HTTP_WEITERLEITUNG) return fehler(kunde, ROUTE_LOGIN, `login_fehlgeschlagen HTTP ${start.status}`);
  const zumErsatz = kopfWert(start, "Location");
  if (ursprungVon(zumErsatz) !== ursprungVon(konfig.ersatz)) return fehler(kunde, ROUTE_LOGIN, "login_nicht_beim_ersatz");
  const url = mitParametern(zumErsatz, { login_hint: email });
  const beimErsatz = hilfen.senden({ methode: "GET", url, kopf: {}, erwartet: HTTP_WEITERLEITUNG });
  const zurueck = kopfWert(beimErsatz, "Location");
  if (beimErsatz.status !== HTTP_WEITERLEITUNG || ursprungVon(zurueck) !== ursprungVon(ziel)) {
    return fehler(kunde, ROUTE_LOGIN, "rueckleitung_nicht_bei_hermes");
  }
  const kopf = { Cookie: cookieKopf(start.cookies) };
  const rueckleitung = hilfen.senden({ route: ROUTE_LOGIN, methode: "GET", url: zurueck, kopf, erwartet: HTTP_WEITERLEITUNG });
  if (rueckleitung.status === HTTP_BEGRENZT) return fehler(kunde, ROUTE_LOGIN, "login_begrenzt");
  const sitzung = cookieWert(rueckleitung, SITZUNGS_COOKIE);
  return sitzung ? `${SITZUNGS_COOKIE}=${sitzung}` : fehler(kunde, ROUTE_LOGIN, "sitzung_fehlt");
}

function schliesseAboAb(kunde, sitzung) {
  const { konfig, hilfen } = kunde;
  const koerper = JSON.stringify({ plan: TARIF });
  const url = `${konfig.ziele[0]}/api/self-service/billing/setup-checkout`;
  const antwort = hilfen.senden({ route: "route_abo", url, koerper, kopf: { ...JSON_KOPF, Cookie: sitzung }, erwartet: HTTP_OK });
  if (antwort.status === HTTP_BEGRENZT) return fehler(kunde, "route_abo", "abo_begrenzt");
  return antwort.status === HTTP_OK ? true : fehler(kunde, "route_abo", `HTTP ${antwort.status}`);
}

function aktiveNummer(antwort) {
  const agent = antwort.status === HTTP_OK ? lesJson(antwort)?.agent : null;
  return agent?.numberStatus === "active" ? String(agent.number ?? "").trim() : "";
}

function warteAufNummer(kunde, sitzung) {
  const { konfig, hilfen } = kunde;
  const url = `${konfig.ziele[0]}/api/self-service/state`;
  let begrenzt = false;
  for (let versuch = 1; versuch <= NUMMER_VERSUCHE; versuch += 1) {
    const stand = hilfen.senden({ route: "route_kontostand", methode: "GET", url, kopf: { Cookie: sitzung }, erwartet: [HTTP_OK, HTTP_VERBOTEN] });
    const nummer = aktiveNummer(stand);
    if (nummer) return nummer;
    begrenzt ||= stand.status === HTTP_BEGRENZT;
    if (versuch < NUMMER_VERSUCHE) sleep(NUMMER_TAKT_S);
  }
  return fehler(kunde, "route_kontostand", begrenzt ? "kontostand_begrenzt" : "nummer_fehlt");
}

function entdecke(kunde) {
  const { konfig, hilfen } = kunde;
  const ressource = hilfen.senden({ methode: "GET", url: `${konfig.ziele[0]}/.well-known/oauth-protected-resource`, kopf: {}, erwartet: HTTP_OK });
  const dokument = hilfen.senden({ methode: "GET", url: `${konfig.ersatz}/.well-known/openid-configuration`, kopf: {}, erwartet: HTTP_OK });
  const aussteller = lesJson(dokument);
  const ersatz = ursprungVon(konfig.ersatz);
  const beimErsatz = [aussteller?.authorization_endpoint, aussteller?.token_endpoint].every((adresse) => ursprungVon(adresse) === ersatz);
  if (!beimErsatz) return fehler(kunde, "route_mcp_anmeldung", "token_nicht_beim_ersatz");
  return { ressource: lesJson(ressource)?.resource ?? `${konfig.ziele[0]}/mcp`, ...aussteller };
}

function holeCode(kunde, { email, ressource, authorization_endpoint: adresse }, herausforderung) {
  const abfrage = {
    response_type: "code",
    client_id: MCP_CLIENT,
    redirect_uri: MCP_RUECKRUF,
    code_challenge: herausforderung,
    code_challenge_method: "S256",
    state: `k6-${exec.scenario.iterationInTest}`,
    scope: MCP_SCOPES,
    resource: ressource,
    login_hint: email,
  };
  const antwort = kunde.hilfen.senden({ methode: "GET", url: mitParametern(adresse, abfrage), kopf: {}, erwartet: HTTP_WEITERLEITUNG });
  return antwort.status === HTTP_WEITERLEITUNG ? parameterVon(kopfWert(antwort, "Location") ?? "", "code") : undefined;
}

function holeToken(kunde, email) {
  const aussteller = entdecke(kunde);
  if (!aussteller) return null;
  const pruefwert = b64encode(randomBytes(PKCE_BYTES), "rawurl");
  const code = holeCode(kunde, { ...aussteller, email }, sha256(pruefwert, "base64rawurl"));
  if (!code) return fehler(kunde, "route_mcp_anmeldung", "mcp_code_fehlt");
  const koerper = formular({
    grant_type: "authorization_code",
    code,
    code_verifier: pruefwert,
    redirect_uri: MCP_RUECKRUF,
    client_id: MCP_CLIENT,
    resource: aussteller.ressource,
  });
  const antwort = kunde.hilfen.senden({ methode: "POST", url: aussteller.token_endpoint, koerper, kopf: FORMULAR, erwartet: HTTP_OK });
  const token = antwort.status === HTTP_OK ? lesJson(antwort)?.access_token : undefined;
  return token ?? fehler(kunde, "route_mcp_anmeldung", `mcp_token_fehlt HTTP ${antwort.status}`);
}

function warteBisGespraech(kunde, anruf) {
  const { hilfen } = kunde;
  while (Date.now() - anruf.beginn < ANRUF_FRIST_MS) {
    const argumente = { call_id: anruf.id, language: SPRACHE };
    const stand = hilfen.werkzeugErgebnis({ ...anruf.zugang, route: "route_anruf_status", name: "get_call_status", argumente });
    if (stand && stand.status !== "dialing" && stand.status !== "queued") {
      hilfen.wartezeit.add(Date.now() - anruf.beginn);
      return stand.status;
    }
    sleep(STATUS_TAKT_S);
  }
  return "dialing";
}

function beantworteRueckfrage(kunde, anruf, ereignis) {
  const antworten = (ereignis.questions ?? []).map(() => RUECKFRAGE_ANTWORT);
  const argumente = { call_id: anruf.id, event_id: ereignis.event_id, status: "final", answers: antworten };
  const antwort = kunde.hilfen.werkzeugErgebnis({ ...anruf.zugang, route: "route_rueckfrage", name: "answer_consult", argumente });
  if (antwort) kunde.hilfen.rueckfragen.add(1);
}

function frageEreignis(kunde, anruf, letztes) {
  const argumente = letztes === undefined ? { call_id: anruf.id } : { call_id: anruf.id, after_event_id: letztes };
  const ereignis = kunde.hilfen.werkzeugErgebnis({ ...anruf.zugang, route: "route_anruf_ereignis", name: "await_call_event", argumente });
  if (!ereignis) sleep(STATUS_TAKT_S);
  return ereignis;
}

function warteAufEreignisse(kunde, anruf) {
  let letztes;
  while (Date.now() - anruf.beginn < ANRUF_FRIST_MS) {
    const ereignis = frageEreignis(kunde, anruf, letztes);
    if (ereignis?.event === "done") return ereignis.status;
    if (ereignis?.event === "consult" && ereignis.event_id) beantworteRueckfrage(kunde, anruf, ereignis);
    letztes = ereignis?.event_id ?? letztes;
  }
  return undefined;
}

function zielnummer(nummer) {
  return `${ZIEL_VORWAHL}${String(nummer).padStart(ZIEL_STELLEN, "0")}`;
}

function mobilnummer() {
  return zielnummer(exec.scenario.iterationInTest);
}

function rufeAn(kunde, token, ziel) {
  const { konfig, hilfen } = kunde;
  const zugang = { ziel: konfig.ziele[0], token };
  const beginn = Date.now();
  const argumente = { to: ziel, objective: AUFTRAG, language: SPRACHE, opening_sentence: AUFTRAG };
  const angelegt = hilfen.werkzeugErgebnis({ ...zugang, route: "route_place_call", name: "place_call", argumente });
  if (!angelegt) return false;
  hilfen.gestartet.add(1);
  const anruf = { id: angelegt.call_id, beginn, zugang };
  const status = warteBisGespraech(kunde, anruf);
  const ende = ENDSTATUS.includes(status) ? status : warteAufEreignisse(kunde, anruf);
  const abfrage = { ...zugang, route: "route_anruf_ergebnis", name: "get_call_result", argumente: { call_id: anruf.id, language: SPRACHE } };
  const ergebnis = hilfen.werkzeugErgebnis(abfrage);
  if (ergebnis && ende === "completed") hilfen.beendet.add(1);
  return true;
}

const VORHER_VERSUCHE = 3;

function leereCookies(ziel) {
  if (typeof http.cookieJar === "function") http.cookieJar().clear(ziel);
}

function leseEingehende(kunde, zugang) {
  const liste = kunde.hilfen.werkzeugErgebnis({ ...zugang, route: "route_anrufliste", name: "list_calls", argumente: { language: SPRACHE } });
  if (!liste) return null;
  return (liste.calls ?? []).filter((eintrag) => eintrag.direction === "inbound");
}

function leseEingehendeVorher(kunde, zugang) {
  for (let versuch = 0; versuch < VORHER_VERSUCHE; versuch += 1) {
    const eingehende = leseEingehende(kunde, zugang);
    if (eingehende) return eingehende;
    sleep(ANRUFLISTE_TAKT_S);
  }
  return null;
}

function warteAufEingehenden(kunde, anruf, bekannt) {
  const { hilfen } = kunde;
  while (Date.now() - anruf.beginn < ANRUF_FRIST_MS) {
    const eingehende = leseEingehende(kunde, anruf.zugang) ?? [];
    if (eingehende.some((eintrag) => !bekannt.has(eintrag.id) && eintrag.status === "completed")) {
      hilfen.beendet.add(1);
      return;
    }
    sleep(ANRUFLISTE_TAKT_S);
  }
}

function lasseAnrufen(kunde, token, { nummer, von }) {
  const { konfig, hilfen } = kunde;
  const zugang = { ziel: konfig.ziele[0], token };
  const vorher = leseEingehendeVorher(kunde, zugang);
  if (!vorher) return false;
  const beginn = Date.now();
  const antwort = hilfen.senden({
    route: "route_eingehend",
    url: `${konfig.ersatz}/ersatz/eingehend`,
    koerper: JSON.stringify({ from: von, to: nummer }),
    kopf: { ...JSON_KOPF, Authorization: `Bearer ${konfig.ersatzZugang}` },
    erwartet: HTTP_OK,
  });
  if (antwort.status !== HTTP_OK) {
    fehler(kunde, "route_eingehend", `HTTP ${antwort.status}`);
    return false;
  }
  hilfen.gestartet.add(1);
  warteAufEingehenden(kunde, { beginn, zugang }, new Set(vorher.map((eintrag) => eintrag.id)));
  return true;
}

function meldeAn(kunde, email) {
  leereCookies(kunde.konfig.ziele[0]);
  return loginBeiHermes(kunde, email);
}

function neuerKunde(kunde, email) {
  const sitzung = meldeAn(kunde, email);
  if (!sitzung || !schliesseAboAb(kunde, sitzung)) return null;
  const nummer = warteAufNummer(kunde, sitzung);
  return nummer ? { email, nummer } : null;
}

function ueblicheEmail(kunde) {
  return emailFuer(kunde.konfig.aufrufkennung, exec.scenario.name, exec.scenario.iterationInTest);
}

export function neukunde(kunde) {
  neuerKunde(kunde, ueblicheEmail(kunde));
}

export function bestandEmail(index) {
  return `k6-bestand-${index}@last.invalid`;
}

function wirdAngerufen(iteration) {
  return (iteration * ANTEILE.eingehendProzent) % PROZENT < ANTEILE.eingehendProzent;
}

export function kundenweg(kunde) {
  const neu = neuerKunde(kunde, ueblicheEmail(kunde));
  if (!neu) return;
  const token = holeToken(kunde, neu.email);
  if (!token) return;
  if (wirdAngerufen(exec.scenario.iterationInTest)) lasseAnrufen(kunde, token, { nummer: neu.nummer, von: mobilnummer() });
  else rufeAn(kunde, token, mobilnummer());
}

export function bestandskunde(kunde) {
  const { stufe, teil } = kunde.konfig.bestand;
  const { kundenAb } = teileVon(stufe)[teil];
  const { anrufe } = STUFEN[stufe];
  const index = kundenAb + exec.scenario.iterationInTest;
  const email = bestandEmail(index);
  const neu = neuerKunde(kunde, email);
  const token = neu ? holeToken(kunde, email) : null;
  if (!token) return;
  for (let nummer = 0; nummer < anrufe; nummer += 1) {
    const ziel = zielnummer(index * anrufe + nummer);
    if (wirdAngerufen(nummer)) lasseAnrufen(kunde, token, { nummer: neu.nummer, von: ziel });
    else rufeAn(kunde, token, ziel);
  }
}

function angelegterKunde(konfig) {
  const minuten = exec.instance.currentTestRunDuration / MS_JE_MINUTE;
  const hoechste = Math.max(0, Math.floor(niedrigsteKundenRate(konfig.art, konfig.rate) * (minuten - WEB_ERSTER_BESUCH_MIN)));
  return Math.floor(Math.random() * (hoechste + 1));
}

export function webBesuch(kunde) {
  const { konfig, hilfen } = kunde;
  const sitzung = meldeAn(kunde, emailFuer(konfig.aufrufkennung, KUNDEN_SZENARIO, angelegterKunde(konfig)));
  if (!sitzung) return;
  const ziel = konfig.ziele[0];
  const lies = (route, pfad, erwartet) => hilfen.senden({ route, methode: "GET", url: `${ziel}${pfad}`, kopf: { Cookie: sitzung }, erwartet });
  const vorFreischaltungGesperrt = [HTTP_OK, HTTP_VERBOTEN];
  lies("route_app", "/app/", HTTP_OK);
  lies("route_kontostand", "/api/self-service/state", vorFreischaltungGesperrt);
  lies("route_abrechnung", "/api/self-service/billing/status", vorFreischaltungGesperrt);
  hilfen.senden({
    route: "route_einstellungen",
    url: `${ziel}/api/self-service/settings`,
    koerper: JSON.stringify(WEB_EINSTELLUNG),
    kopf: { ...JSON_KOPF, Cookie: sitzung },
    erwartet: vorFreischaltungGesperrt,
  });
}

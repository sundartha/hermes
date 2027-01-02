import http from "k6/http";
import exec from "k6/execution";
import { sleep } from "k6";
import { randomBytes, sha256 } from "k6/crypto";
import { b64encode } from "k6/encoding";

import { absenderAdresse, ANTEILE, KAUFSEITEN, niedrigsteKundenRate, NUMMER_FRIST_MIN, NUMMER_TAKT_S, NUMMER_VERSUCHE, pauseBisNaechsteAbfrageS, startNachS, UNVERAENDERLICHER_ORDNER } from "./arten.mjs";
import { ANRUFLISTE_TAKT_S, STATUS_TAKT_S, STUFEN } from "./bestand-stufen.mjs";
import { belegZeile, grundFuer, kaeuferZeile, KAUFSCHRITTE, kundenZeile, warteZeile, ZEITUEBERSCHREITUNG } from "./ergebnis.js";
import { bestandAnzahl, bestandsnummerAn, waehleBestandskunde, waehleKunde } from "./kundenwahl.mjs";

const HTTP_OK = 200;
const HTTP_DAUERHAFT_WEITER = 301;
const HTTP_WEITERLEITUNG = 302;
const HTTP_UNVERAENDERT = 304;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_BEGRENZT = 429;
const HTTP_VERBOTEN = 403;
const HTTP_KONFLIKT = 409;
const HTTP_SERVERFEHLER = 500;
const HTTP_OHNE_ANTWORT = 0;
const SITZUNGS_COOKIE = "__Host-session";
const KAUF_COOKIE = "__Host-kauf";
const JSON_KOPF = { "Content-Type": "application/json" };
const DATEI_GELADEN = [HTTP_OK, HTTP_UNVERAENDERT];
const FORMULAR = { "Content-Type": "application/x-www-form-urlencoded" };
const ANKUNFT_TAKT_S = 4;
const ANKUNFT_FRIST_MS = 60_000;
export const ANRUF_FRIST_MS = 90000;
const ERGEBNIS_TAKT_S = 4;
const MS_JE_SEKUNDE = 1000;
const AUSGEHEND = "ausgehend";
const EINGEHEND = "eingehend";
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
const KAEUFER_NAME = "Lasttest Käufer";
const MCP_CLIENT = "k6-lasttreiber";
const MCP_RUECKRUF = "http://127.0.0.1:9/mcp-rueckruf";
const MCP_SCOPES = "openid email offline_access";
const AUFTRAG = "Ich möchte einen Tisch für zwei Personen am Freitagabend reservieren.";
const RUECKFRAGE_ANTWORT = "Ja, das passt so, bitte genau so umsetzen.";
const URSPRUNG = /^(https?):\/\/([^/?#]+)/i;
const STANDARD_PORT = Object.freeze({ http: /:80$/, https: /:443$/ });
const ROUTE_LOGIN = "route_app_login";
const ROUTE_ABO = "route_abo";
const ROUTE_KONTOSTAND = "route_kontostand";
const ROUTE_ABRECHNUNG = "route_abrechnung";
const PFAD_ABRECHNUNG = "/api/self-service/billing/status";
const PFAD_BESTEHENDES_ABO = "/api/self-service/billing/subscription";
const SKRIPT_ODER_STYLESHEET = /\.(?:js|css)(?:\?|$)/;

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

function sendeKaufschritt(kunde, { pfad, werte, ...anfrage }) {
  const url = `${kunde.konfig.ziele[0]}/api/self-service/billing/${pfad}`;
  return kunde.hilfen.senden({ route: ROUTE_ABO, url, koerper: werte && JSON.stringify(werte), ...anfrage });
}

function gescheitertAn(schritt, antwort) {
  return { gescheitert: { schritt, grund: grundFuer({ status: antwort.status, fehlercode: antwort.error_code }) } };
}

function kaufAbbruch(kunde, schritt, antwort) {
  fehler(kunde, ROUTE_ABO, antwort.status === HTTP_BEGRENZT ? "abo_begrenzt" : `HTTP ${antwort.status}`);
  return gescheitertAn(schritt, antwort);
}

function hatSchonEinAbo(antwort) {
  return antwort.status === HTTP_KONFLIKT && lesJson(antwort)?.error === "subscription_exists";
}

function oeffneKasse(kunde, kopf) {
  const werte = { plan: TARIF, sprache: SPRACHE };
  return sendeKaufschritt(kunde, { pfad: "checkout-session", werte, kopf: { ...JSON_KOPF, ...kopf }, erwartet: [HTTP_OK, HTTP_KONFLIKT] });
}

function bezahleKasse(kunde, geoeffnet, { sitzung, kaeufer }) {
  if (geoeffnet.status !== HTTP_OK) return kaufAbbruch(kunde, KAUFSCHRITTE.kasse, geoeffnet);
  const { kasse, zustimmung } = lesJson(geoeffnet) ?? {};
  const kaufCookie = `${KAUF_COOKIE}=${cookieWert(geoeffnet, KAUF_COOKIE)}`;
  const kopf = { ...JSON_KOPF, Cookie: sitzung ? `${sitzung}; ${kaufCookie}` : kaufCookie };
  const werte = { kasse, sprache: SPRACHE, email: kaeufer?.email, zustimmung: { fassung: zustimmung?.fassung } };
  const bereit = sendeKaufschritt(kunde, { pfad: "checkout-bereit", werte, kopf, erwartet: HTTP_OK });
  if (bereit.status !== HTTP_OK) return kaufAbbruch(kunde, KAUFSCHRITTE.zustimmen, bereit);
  const bezahlt = sendeAnErsatz(kunde, { pfad: "/ersatz/kasse-bezahlen", werte: { kasse, ...kaeufer } });
  if (bezahlt.status !== HTTP_OK) {
    fehler(kunde, ROUTE_ABO, `HTTP ${bezahlt.status}`);
    return gescheitertAn(KAUFSCHRITTE.bezahlen, bezahlt);
  }
  const bezahltUm = Date.now();
  const pfad = mitParametern("return", { session_id: kasse, plan: TARIF });
  const zurueck = sendeKaufschritt(kunde, { methode: "GET", pfad, kopf: { Cookie: kopf.Cookie }, erwartet: HTTP_WEITERLEITUNG });
  return zurueck.status === HTTP_WEITERLEITUNG ? { bezahltUm, zurueck } : kaufAbbruch(kunde, KAUFSCHRITTE.rueckkehr, zurueck);
}

function schliesseAboAb(kunde, sitzung) {
  const geoeffnet = oeffneKasse(kunde, { Cookie: sitzung });
  return hatSchonEinAbo(geoeffnet) || !bezahleKasse(kunde, geoeffnet, { sitzung }).gescheitert;
}

function aktiveNummer(antwort) {
  const agent = antwort.status === HTTP_OK ? lesJson(antwort)?.agent : null;
  return agent?.numberStatus === "active" ? String(agent.number ?? "").trim() : "";
}

export function leseKontingent(kunde, sitzung) {
  const url = `${kunde.konfig.ziele[0]}/api/self-service/state`;
  const stand = kunde.hilfen.senden({ methode: "GET", url, kopf: { Cookie: sitzung }, erwartet: HTTP_OK });
  return stand.status === HTTP_OK ? lesJson(stand)?.quota : undefined;
}

function frageKonto(kunde, sitzung) {
  const url = `${kunde.konfig.ziele[0]}/api/self-service/state`;
  return kunde.hilfen.senden({ route: ROUTE_KONTOSTAND, methode: "GET", url, kopf: { Cookie: sitzung }, erwartet: [HTTP_OK, HTTP_VERBOTEN] });
}

function meldeNummerFehlt(kunde, status) {
  if (status === HTTP_BEGRENZT) return fehler(kunde, ROUTE_KONTOSTAND, "kontostand_begrenzt");
  return fehler(kunde, ROUTE_KONTOSTAND, status === HTTP_OK ? "nummer_fehlt" : `HTTP ${status}`);
}

function warteAufNummer(kunde, sitzung, versuche) {
  let begrenzt = false;
  let status;
  for (let versuch = 1; versuch <= versuche; versuch += 1) {
    const stand = frageKonto(kunde, sitzung);
    const nummer = aktiveNummer(stand);
    if (nummer) return nummer;
    status = stand.status;
    begrenzt ||= status === HTTP_BEGRENZT;
    if (versuch < versuche) sleep(NUMMER_TAKT_S);
  }
  return meldeNummerFehlt(kunde, begrenzt ? HTTP_BEGRENZT : status);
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

export function holeToken(kunde, email) {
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

export function ausgangOffen(status) {
  return status === HTTP_OHNE_ANTWORT || status >= HTTP_SERVERFEHLER;
}

function inDerFrist(kunde, anruf) {
  return Date.now() - anruf.beginn < (anruf.fristMs ?? kunde.konfig.anrufFristMs ?? ANRUF_FRIST_MS);
}

export function frageStand(kunde, anruf) {
  const argumente = { call_id: anruf.id, language: SPRACHE };
  return kunde.hilfen.werkzeugErgebnis({ ...anruf.zugang, route: "route_anruf_status", name: "get_call_status", argumente });
}

function meldeWartezeit({ konfig, hilfen }, von) {
  if (konfig.gleichzeitigeKunden && von !== undefined) hilfen.meldeBeleg(warteZeile({ von, bis: Date.now() }));
}

function warteBisGespraech(kunde, anruf) {
  const { hilfen } = kunde;
  let wartetSeit;
  while (inDerFrist(kunde, anruf)) {
    const stand = frageStand(kunde, anruf);
    if (stand?.status === "queued") {
      wartetSeit ??= Date.now();
    } else if (stand) {
      meldeWartezeit(kunde, wartetSeit);
      wartetSeit = undefined;
      if (stand.status !== "dialing") {
        hilfen.wartezeit.add(Date.now() - anruf.beginn);
        return stand.status;
      }
    }
    sleep(STATUS_TAKT_S);
  }
  meldeWartezeit(kunde, wartetSeit);
  return "dialing";
}

function beantworteRueckfrage(kunde, anruf, ereignis) {
  const antworten = (ereignis.questions ?? []).map(() => RUECKFRAGE_ANTWORT);
  const argumente = { call_id: anruf.id, event_id: ereignis.event_id, status: "final", answers: antworten };
  const antwort = kunde.hilfen.werkzeugErgebnis({ ...anruf.zugang, route: "route_rueckfrage", name: "answer_consult", argumente });
  if (antwort) kunde.hilfen.rueckfragen.add(1);
}

function frageEreignis(kunde, anruf, letztes) {
  const abfrage = { call_id: anruf.id, language: SPRACHE };
  const argumente = letztes === undefined ? abfrage : { ...abfrage, after_event_id: letztes };
  const ereignis = kunde.hilfen.werkzeugErgebnis({ ...anruf.zugang, route: "route_anruf_ereignis", name: "await_call_event", argumente });
  if (!ereignis) sleep(STATUS_TAKT_S);
  return ereignis;
}

const ANRUF_BEENDET = ["evaluating", "done"];

export function warteAufEreignisse(kunde, anruf) {
  let letztes;
  while (inDerFrist(kunde, anruf)) {
    const ereignis = frageEreignis(kunde, anruf, letztes);
    if (ANRUF_BEENDET.includes(ereignis?.event)) return ereignis.status;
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

export function sendeAnErsatz(kunde, { route, pfad, werte }) {
  const { konfig, hilfen } = kunde;
  return hilfen.senden({
    route,
    url: `${konfig.ersatz}${pfad}`,
    koerper: JSON.stringify(werte),
    kopf: { ...JSON_KOPF, Authorization: `Bearer ${konfig.ersatzZugang}` },
    erwartet: HTTP_OK,
  });
}

export function meldeGespraechsdauer(kunde, nummer, gespraechMs = kunde.konfig.gespraechMs) {
  if (gespraechMs === undefined) return true;
  const antwort = sendeAnErsatz(kunde, { pfad: "/ersatz/gespraechsdauer", werte: { nummer, dauerMs: gespraechMs } });
  if (antwort.status === HTTP_OK) return true;
  fehler(kunde, "ersatz_gespraechsdauer", `HTTP ${antwort.status}`);
  return false;
}

function meldeBeleg(kunde, beleg) {
  if (kunde.konfig.belege) kunde.hilfen.meldeBeleg(belegZeile({ kennung: exec.scenario.iterationInTest, ...beleg }));
}

function meldeKunden(kunde, beleg) {
  if (kunde.konfig.aufraeumen) kunde.hilfen.meldeBeleg(kundenZeile(beleg));
}

function frageBisFertig(kunde, anruf, { frage, fertig }) {
  let antwort = frage();
  while (kunde.konfig.belege && !fertig(antwort) && inDerFrist(kunde, anruf)) {
    sleep(ERGEBNIS_TAKT_S);
    antwort = frage();
  }
  return antwort;
}

function holeErgebnis(kunde, anruf) {
  const abfrage = { ...anruf.zugang, route: "route_anruf_ergebnis", name: "get_call_result", argumente: { call_id: anruf.id, language: SPRACHE } };
  const frage = () => kunde.hilfen.werkzeugErgebnis(abfrage);
  return frageBisFertig(kunde, anruf, { frage, fertig: (ergebnis) => ergebnis && !ergebnis.result_pending });
}

export function serverZeiten(stand) {
  const beginn = Date.parse(stand?.answered_at);
  return Number.isNaN(beginn) ? {} : { beginn, ende: beginn + stand.duration_s * MS_JE_SEKUNDE };
}

function schliesseAb(kunde, anruf, status) {
  const ergebnis = holeErgebnis(kunde, anruf);
  if (ergebnis && status === "completed") kunde.hilfen.beendet.add(1);
  if (!kunde.konfig.belege) return;
  const stand = frageBisFertig(kunde, anruf, { frage: () => frageStand(kunde, anruf), fertig: Boolean });
  meldeBeleg(kunde, {
    status,
    ...serverZeiten(stand),
    reached: ergebnis?.reached,
    zusammenfassung: Boolean(ergebnis?.result_summary) && !ergebnis.result_pending,
  });
}

function rufeAn(kunde, { email, token }, ziel) {
  const { konfig, hilfen } = kunde;
  if (!meldeGespraechsdauer(kunde, ziel)) return false;
  const zugang = { ziel: konfig.ziele[0], token };
  const beginn = Date.now();
  const argumente = { to: ziel, objective: AUFTRAG, language: SPRACHE, opening_sentence: AUFTRAG };
  const { ergebnis: angelegt, offen } = hilfen.werkzeugAntwort({ ...zugang, route: "route_place_call", name: "place_call", argumente });
  if (angelegt || offen) meldeBeleg(kunde, { richtung: AUSGEHEND, beginn, kunde: email, angenommen: Boolean(angelegt) });
  if (offen) hilfen.unklarGestartet.add(1);
  if (!angelegt) return false;
  meldeKunden(kunde, { kunde: email, anruf: angelegt.call_id });
  hilfen.gestartet.add(1);
  const anruf = { id: angelegt.call_id, beginn, zugang };
  const status = warteBisGespraech(kunde, anruf);
  const ende = ENDSTATUS.includes(status) ? status : warteAufEreignisse(kunde, anruf);
  if (konfig.belege && !ENDSTATUS.includes(ende)) return true;
  schliesseAb(kunde, anruf, ende);
  return true;
}

const LISTEN_VERSUCHE = 3;

function leereCookies(ziel) {
  if (typeof http.cookieJar === "function") http.cookieJar().clear(ziel);
}

function leseAnrufe(kunde, zugang) {
  const liste = kunde.hilfen.werkzeugErgebnis({ ...zugang, route: "route_anrufliste", name: "list_calls", argumente: { language: SPRACHE } });
  return liste ? (liste.calls ?? []) : null;
}

function leseAnrufeSicher(kunde, zugang) {
  for (let versuch = 0; versuch < LISTEN_VERSUCHE; versuch += 1) {
    const anrufe = leseAnrufe(kunde, zugang);
    if (anrufe) return anrufe;
    sleep(ANRUFLISTE_TAKT_S);
  }
  return null;
}

function nurEingehende(anrufe) {
  return anrufe && anrufe.filter((eintrag) => eintrag.direction === "inbound");
}

export function leseEingehende(kunde, zugang) {
  return nurEingehende(leseAnrufe(kunde, zugang));
}

export function leseEingehendeVorher(kunde, zugang) {
  return nurEingehende(leseAnrufeSicher(kunde, zugang));
}

function warteAufEingehenden(kunde, anruf, bekannt) {
  const endstatus = kunde.konfig.belege ? ENDSTATUS : ["completed"];
  while (inDerFrist(kunde, anruf)) {
    const eingehende = leseEingehende(kunde, anruf.zugang) ?? [];
    const fertig = eingehende.find((eintrag) => !bekannt.has(eintrag.id) && endstatus.includes(eintrag.status));
    if (fertig) return fertig;
    sleep(ANRUFLISTE_TAKT_S);
  }
  return undefined;
}

function lasseAnrufen(kunde, { email, token, nummer }, von) {
  const { konfig, hilfen } = kunde;
  const zugang = { ziel: konfig.ziele[0], token };
  const vorher = leseEingehendeVorher(kunde, zugang);
  if (!vorher || !meldeGespraechsdauer(kunde, von)) return false;
  const beginn = Date.now();
  const antwort = sendeAnErsatz(kunde, { route: "route_eingehend", pfad: "/ersatz/eingehend", werte: { from: von, to: nummer } });
  const angenommen = antwort.status === HTTP_OK;
  const offen = ausgangOffen(antwort.status);
  if (offen) hilfen.unklarGestartet.add(1);
  if (angenommen || offen) meldeBeleg(kunde, { richtung: EINGEHEND, beginn, kunde: email, angenommen });
  if (!angenommen) {
    fehler(kunde, "route_eingehend", `HTTP ${antwort.status}`);
    return false;
  }
  hilfen.gestartet.add(1);
  const fertig = warteAufEingehenden(kunde, { beginn, zugang }, new Set(vorher.map((eintrag) => eintrag.id)));
  if (!fertig) return true;
  if (konfig.belege) schliesseAb(kunde, { id: fertig.id, beginn, zugang }, fertig.status);
  else hilfen.beendet.add(1);
  return true;
}

function meldeAn(kunde, email) {
  leereCookies(kunde.konfig.ziele[0]);
  return loginBeiHermes(kunde, email);
}

export function neuerKunde(kunde, email) {
  const sitzung = meldeAn(kunde, email);
  if (!sitzung || !schliesseAboAb(kunde, sitzung)) return null;
  const nummer = warteAufNummer(kunde, sitzung, NUMMER_VERSUCHE);
  return nummer ? { email, nummer, sitzung } : null;
}

function vorhandenerKunde(kunde, email) {
  const sitzung = meldeAn(kunde, email);
  const nummer = sitzung ? warteAufNummer(kunde, sitzung, 1) : null;
  return nummer ? { email, nummer, sitzung } : null;
}

export function ueblicheEmail(kunde) {
  return emailFuer(kunde.konfig.aufrufkennung, exec.scenario.name, exec.scenario.iterationInTest);
}

export function neukunde(kunde) {
  neuerKunde(kunde, ueblicheEmail(kunde));
}

function mitAbsender({ konfig, hilfen }, adresse) {
  const mitKopf = ({ kopf, ...anfrage }) => ({ ...anfrage, kopf: { ...kopf, "X-Forwarded-For": adresse } });
  const senden = (anfrage) => hilfen.senden(mitKopf(anfrage));
  const sendenGleichzeitig = (anfragen) => hilfen.sendenGleichzeitig(anfragen.map(mitKopf));
  return { konfig, hilfen: { ...hilfen, senden, sendenGleichzeitig } };
}

function holeSeite(kunde, seite) {
  const [ziel] = kunde.konfig.ziele;
  const anfrage = { methode: "GET", kopf: {}, ohneInhalt: true };
  const antwort = kunde.hilfen.senden({ ...anfrage, url: `${ziel}${seite}`, erwartet: [HTTP_OK, HTTP_DAUERHAFT_WEITER] });
  if (antwort.status !== HTTP_DAUERHAFT_WEITER) return antwort;
  return kunde.hilfen.senden({ ...anfrage, url: `${ziel}${kopfWert(antwort, "Location")}`, erwartet: HTTP_OK });
}

function websiteGescheitert(kunde, pfad, antwort) {
  fehler(kunde, "website", `${pfad} HTTP ${antwort.status}`);
  return gescheitertAn(KAUFSCHRITTE.website, antwort);
}

function brauchtAnfrage(browser, datei) {
  return !(browser.marken.has(datei) && datei.startsWith(UNVERAENDERLICHER_ORDNER));
}

function dateiAnfrage({ konfig }, browser, datei) {
  const marke = browser.marken.get(datei);
  const kopf = marke ? { "If-None-Match": marke } : {};
  return { methode: "GET", url: `${konfig.ziele[0]}${datei}`, kopf, erwartet: DATEI_GELADEN, ohneInhalt: true };
}

function ladeDateien(kunde, browser, dateien) {
  const noetig = dateien.filter((datei) => brauchtAnfrage(browser, datei));
  const antworten = kunde.hilfen.sendenGleichzeitig(noetig.map((datei) => dateiAnfrage(kunde, browser, datei)));
  const ergebnisse = noetig.map((datei, stelle) => ({ datei, antwort: antworten[stelle] }));
  const istGeladen = ({ antwort }) => DATEI_GELADEN.includes(antwort.status);
  ergebnisse.filter(istGeladen).forEach(({ datei, antwort }) => browser.marken.set(datei, kopfWert(antwort, "ETag")));
  const gescheitert = ergebnisse.filter((ergebnis) => !istGeladen(ergebnis));
  browser.gescheitert.push(...gescheitert.map(({ datei }) => datei));
  const unverzichtbar = gescheitert.find(({ datei }) => SKRIPT_ODER_STYLESHEET.test(datei));
  return unverzichtbar ? websiteGescheitert(kunde, unverzichtbar.datei, unverzichtbar.antwort) : {};
}

function oeffneSeite(kunde, browser, { seite, dateien = kunde.konfig.website[seite] }) {
  const antwort = holeSeite(kunde, seite);
  if (antwort.status === HTTP_OK) return ladeDateien(kunde, browser, dateien);
  browser.gescheitert.push(seite);
  return websiteGescheitert(kunde, seite, antwort);
}

function oeffneBezahlseite(kunde, browser) {
  const bezahlseite = oeffneSeite(kunde, browser, { seite: KAUFSEITEN.bezahlen });
  if (bezahlseite.gescheitert) return bezahlseite;
  const abo = kunde.hilfen.senden({ methode: "GET", url: `${kunde.konfig.ziele[0]}${PFAD_BESTEHENDES_ABO}`, kopf: {}, erwartet: HTTP_NICHT_ANGEMELDET });
  return abo.status === HTTP_NICHT_ANGEMELDET ? {} : websiteGescheitert(kunde, PFAD_BESTEHENDES_ABO, abo);
}

function frageKontoMitZeit(kunde, sitzung) {
  const antwort = frageKonto(kunde, sitzung);
  return { antwort, um: Date.now() };
}

function frageKontoBis(kunde, sitzung, { stand = frageKontoMitZeit(kunde, sitzung), fertig, pauseS, endeMs }) {
  let letzter = stand;
  for (let versuch = 1; !fertig(letzter.antwort); versuch += 1) {
    const jetzt = Date.now();
    const naechsteUm = Math.max(jetzt, letzter.um + pauseS(versuch) * MS_JE_SEKUNDE);
    if (naechsteUm > endeMs) break;
    sleep((naechsteUm - jetzt) / MS_JE_SEKUNDE);
    letzter = frageKontoMitZeit(kunde, sitzung);
  }
  return letzter;
}

function ohneSitzung(kunde, zurueck) {
  fehler(kunde, ROUTE_ABO, "rueckkehr_ohne_sitzung");
  const ziel = kopfWert(zurueck, "Location") ?? "";
  const sub = parameterVon(ziel, "sub");
  const grund = `nicht angemeldet (${sub === undefined ? ziel.split(/[?#]/)[0] : `sub=${sub}`})`;
  return { gescheitert: { schritt: KAUFSCHRITTE.rueckkehr, grund } };
}

function kontoVerfehlt(kunde, stand) {
  if (stand.status === HTTP_OK) {
    fehler(kunde, ROUTE_KONTOSTAND, "falsches_konto");
    return { gescheitert: { schritt: KAUFSCHRITTE.konto, grund: "falsches Konto" } };
  }
  fehler(kunde, ROUTE_KONTOSTAND, `HTTP ${stand.status}`);
  return gescheitertAn(KAUFSCHRITTE.konto, stand);
}

function zuSpaetAngekommen(kunde) {
  fehler(kunde, ROUTE_KONTOSTAND, "zu_spaet");
  return { gescheitert: { schritt: KAUFSCHRITTE.konto, grund: ZEITUEBERSCHREITUNG } };
}

function kommeAn(kunde, browser, email) {
  const website = oeffneBezahlseite(kunde, browser);
  if (website.gescheitert) return website;
  const kauf = bezahleKasse(kunde, oeffneKasse(kunde), { kaeufer: { email, name: KAEUFER_NAME } });
  if (kauf.gescheitert) return kauf;
  const wert = cookieWert(kauf.zurueck, SITZUNGS_COOKIE);
  if (!wert) return ohneSitzung(kunde, kauf.zurueck);
  const sitzung = `${SITZUNGS_COOKIE}=${wert}`;
  const dateien = kunde.konfig.website[KAUFSEITEN.konto];
  const kontoseite = oeffneSeite(kunde, browser, { seite: KAUFSEITEN.konto, dateien: dateien.filter((datei) => SKRIPT_ODER_STYLESHEET.test(datei)) });
  if (kontoseite.gescheitert) return kontoseite;
  const imEigenenKonto = (antwort) => antwort.status === HTTP_OK && lesJson(antwort)?.accountEmail === email;
  const endeMs = kauf.bezahltUm + ANKUNFT_FRIST_MS;
  const stand = frageKontoBis(kunde, sitzung, { fertig: imEigenenKonto, pauseS: () => ANKUNFT_TAKT_S, endeMs });
  ladeDateien(kunde, browser, dateien.filter((datei) => !SKRIPT_ODER_STYLESHEET.test(datei)));
  if (!imEigenenKonto(stand.antwort)) return { ...kontoVerfehlt(kunde, stand.antwort), bezahltUm: kauf.bezahltUm };
  if (stand.um > endeMs) return { ...zuSpaetAngekommen(kunde), bezahltUm: kauf.bezahltUm };
  return { sitzung, stand, wartezeitMs: stand.um - kauf.bezahltUm, bezahltUm: kauf.bezahltUm };
}

export function kaeufer(kunde) {
  const nummer = exec.vu.idInTest - 1;
  const besucher = mitAbsender(kunde, absenderAdresse(nummer));
  sleep(startNachS(nummer, kunde.konfig.kaeufer));
  const browser = { marken: new Map(), gescheitert: [] };
  const { gescheitert, sitzung, stand, wartezeitMs, bezahltUm } = kommeAn(besucher, browser, emailFuer(kunde.konfig.aufrufkennung, exec.scenario.name, nummer));
  const fertigUm = gescheitert ? Date.now() : stand.um;
  const melde = (beleg) => kunde.hilfen.meldeBeleg(kaeuferZeile({ kaeufer: nummer, ...beleg }));
  melde({ angekommen: !gescheitert, wartezeitMs, ...gescheitert, gescheiterteLadevorgaenge: browser.gescheitert.length || undefined, fertigUm, bezahltUm });
  if (gescheitert) return;
  const beginnMs = exec.scenario.startTime;
  const endeMs = beginnMs + NUMMER_FRIST_MIN * MS_JE_MINUTE;
  const letzter = frageKontoBis(besucher, sitzung, { stand, fertig: aktiveNummer, pauseS: pauseBisNaechsteAbfrageS, endeMs });
  if (aktiveNummer(letzter.antwort)) melde({ rufnummerNachMs: letzter.um - beginnMs });
  else meldeNummerFehlt(kunde, letzter.antwort.status);
}

export function bestandEmail(index) {
  return `k6-bestand-${index}@last.invalid`;
}

function wirdAngerufen(nummerInGruppe) {
  const { eingehendProzent } = ANTEILE;
  return (nummerInGruppe * eingehendProzent) % PROZENT < eingehendProzent;
}

export function kundenweg(kunde) {
  const { gleichzeitigeKunden, bestandskunden: bestand } = kunde.konfig;
  const waehle = gleichzeitigeKunden ? waehleBestandskunde : waehleKunde;
  const { istNeu, nummerInGruppe, bestandsnummer } = waehle(exec.scenario.iterationInTest, bestand);
  const { bestandskunden, neukunden } = kunde.hilfen.kundenwege;
  (istNeu ? neukunden : bestandskunden).add(1);
  const anrufer = istNeu ? neuerKunde(kunde, ueblicheEmail(kunde)) : vorhandenerKunde(kunde, bestandEmail(bestandsnummer));
  if (!anrufer) return;
  const token = holeToken(kunde, anrufer.email);
  if (!token) return;
  meldeKunden(kunde, { kunde: anrufer.email });
  if (!gleichzeitigeKunden && wirdAngerufen(nummerInGruppe)) lasseAnrufen(kunde, { ...anrufer, token }, mobilnummer());
  else rufeAn(kunde, { ...anrufer, token }, mobilnummer());
}

function begannUm(beginn) {
  return (eintrag) => Math.abs(Date.parse(eintrag.startedAt) - beginn) < ANRUF_FRIST_MS;
}

export function schaueNach(kunde) {
  const { kunde: email, beginn, angenommen } = kunde.konfig.nachschau[exec.scenario.iterationInTest];
  const token = holeToken(kunde, email);
  const anrufe = token && leseAnrufeSicher(kunde, { ziel: kunde.konfig.ziele[0], token });
  if (!anrufe) return;
  const gesuchte = anrufe.filter(begannUm(beginn));
  const belegt = gesuchte.length > 0 || !angenommen;
  if (belegt && gesuchte.every((eintrag) => ENDSTATUS.includes(eintrag.status))) kunde.hilfen.nachschauErledigt.add(1);
}

export function bestandskunde(kunde) {
  const { stufe, kundenAb } = kunde.konfig.bestand;
  const { anrufe } = STUFEN[stufe];
  const index = kundenAb + exec.scenario.iterationInTest;
  const email = bestandEmail(index);
  const neu = neuerKunde(kunde, email);
  const token = neu ? holeToken(kunde, email) : null;
  if (!token) return;
  for (let nummer = 0; nummer < anrufe; nummer += 1) {
    rufeAn(kunde, { ...neu, token }, zielnummer(index * anrufe + nummer));
  }
}

function angelegterKunde(konfig) {
  const minuten = exec.instance.currentTestRunDuration / MS_JE_MINUTE;
  const hoechste = Math.max(0, Math.floor(niedrigsteKundenRate(konfig.art, konfig.rate) * (minuten - WEB_ERSTER_BESUCH_MIN)));
  return Math.floor(Math.random() * (hoechste + 1));
}

function besucherEmail(konfig) {
  const anzahl = bestandAnzahl(konfig.bestandskunden);
  if (anzahl > 0) return bestandEmail(bestandsnummerAn(konfig.bestandskunden, Math.floor(Math.random() * anzahl)));
  return emailFuer(konfig.aufrufkennung, KUNDEN_SZENARIO, angelegterKunde(konfig));
}

export function webBesuch(kunde) {
  const { konfig, hilfen } = kunde;
  const sitzung = meldeAn(kunde, besucherEmail(konfig));
  if (!sitzung) return;
  const ziel = konfig.ziele[0];
  const lies = (route, pfad, erwartet) => hilfen.senden({ route, methode: "GET", url: `${ziel}${pfad}`, kopf: { Cookie: sitzung }, erwartet });
  const vorFreischaltungGesperrt = [HTTP_OK, HTTP_VERBOTEN];
  lies("route_app", "/app/", HTTP_OK);
  lies(ROUTE_KONTOSTAND, "/api/self-service/state", vorFreischaltungGesperrt);
  lies(ROUTE_ABRECHNUNG, PFAD_ABRECHNUNG, vorFreischaltungGesperrt);
  hilfen.senden({
    route: "route_einstellungen",
    url: `${ziel}/api/self-service/settings`,
    koerper: JSON.stringify(WEB_EINSTELLUNG),
    kopf: { ...JSON_KOPF, Cookie: sitzung },
    erwartet: vorFreischaltungGesperrt,
  });
}

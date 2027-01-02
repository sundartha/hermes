import { WARTEZEITEN } from "../ersatz/wartezeiten.mjs";

const PROZENT = 100;
const MS_JE_SEKUNDE = 1000;
const FEHLERTEXT_MAX = 120;
const FEHLER_MARKE = "ablauf_fehler | ";
const FELDER_VOR_TEXT = 3;
const BELEG_MARKE = "anruf_beleg | ";
const GRENZ_MARKE = "grenz_beleg | ";
const KUNDEN_MARKE = "kunden_beleg | ";
const WARTE_MARKE = "warte_beleg | ";
const KAEUFER_MARKE = "kaeufer_beleg | ";
const als = {
  zahl: Number,
  text: String,
  wahrheit: (roh) => ({ true: true, false: false })[roh] ?? roh,
};
const BELEG_FELDER = Object.freeze({
  kennung: als.zahl,
  richtung: als.text,
  beginn: als.zahl,
  ende: als.zahl,
  status: als.text,
  reached: als.text,
  zusammenfassung: als.wahrheit,
  kunde: als.text,
  angenommen: als.wahrheit,
});
const GRENZ_FELDER = Object.freeze({
  gruppe: als.text,
  grenze: als.text,
  runde: als.zahl,
  instanz: als.text,
  kunde: als.text,
  ausgang: als.text,
  grund: als.text,
  anruf: als.text,
  angelegt: als.zahl,
  rest: als.zahl,
  beginn: als.zahl,
  ende: als.zahl,
});
const KUNDEN_FELDER = Object.freeze({ kunde: als.text, anruf: als.text });
const WARTE_FELDER = Object.freeze({ von: als.zahl, bis: als.zahl });
const KAEUFER_FELDER = Object.freeze({ kaeufer: als.zahl, angekommen: als.wahrheit, wartezeitMs: als.zahl, rufnummerNachMs: als.zahl, schritt: als.text, grund: als.text, gescheiterteLadevorgaenge: als.zahl, fertigUm: als.zahl, bezahltUm: als.zahl });
const HTTP_OHNE_ANTWORT = 0;
const HTTP_ZU_VIELE = 429;
const HTTP_SERVERFEHLER_AB = 500;
const K6_ZEITUEBERSCHREITUNG = 1050;
export const ZEITUEBERSCHREITUNG = "Zeitüberschreitung";
const OFFENER_BELEG = Object.freeze({
  ende: null,
  status: null,
  reached: null,
  zusammenfassung: false,
});
const NUMMER = /\+\d{6,}|\d{8,}/g;
const BEARER = /\bBearer\s+\S+/gi;
const TOKEN = /(token["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi;
const GEHEIME_WERTE = /(__Host-session=|\bcode=|code_verifier=|login_hint=)[^\s&;"',}]+/g;
const SCHWAERZUNGEN = Object.freeze([
  [BEARER, "<geheim>"],
  [GEHEIME_WERTE, "$1<geheim>"],
  [TOKEN, "$1<geheim>"],
  [NUMMER, "<nummer>"],
]);
const K6_RAHMEN_ENDE = /" source=console\s*$/;

export const KAUFSCHRITTE = Object.freeze({ website: "Website", kasse: "Kasse öffnen", zustimmen: "Zustimmen", bezahlen: "Bezahlen", rueckkehr: "Rückkehr", konto: "Konto" });

export const CI_ROUTEN = Object.freeze({
  route_mcp_anmeldung: 500,
  route_place_call: 1000,
  route_anruf_status: 500,
  route_anruf_ergebnis: 500,
  route_webhook_telnyx: 300,
  route_webhook_elevenlabs: 300,
  route_app_login: 1000,
});

export const STAGING_ROUTEN = Object.freeze({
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

const WARTET_AUF = Object.freeze({
  route_app_login: [["workos", "POST", "/user_management/authenticate"]],
  route_place_call: [
    ["elevenlabs", "GET", "/v1/convai/phone-numbers/{phone_number_id}"],
    ["elevenlabs", "POST", "/v1/convai/sip-trunk/outbound-call"],
  ],
});

const WARTET_MIT_BELEGEN_AUF = Object.freeze({
  ...WARTET_AUF,
  route_anruf_ergebnis: [["anthropic", "POST", "/v1/messages"]],
});

function p95Des([anbieter, methode, vorlage]) {
  const zeile = WARTEZEITEN[anbieter].wege.find((weg) => weg.methode === methode && weg.vorlage === vorlage);
  if (zeile === undefined) throw new Error(`Keine Wartezeit hinterlegt für ${methode} ${vorlage} (${anbieter})`);
  return zeile.p95Ms;
}

export function anbieterWartezeitMs(route, { wartezeiten, belege }) {
  if (wartezeiten !== "echt") return 0;
  const wege = belege === true ? WARTET_MIT_BELEGEN_AUF : WARTET_AUF;
  return (wege[route] ?? []).reduce((summe, weg) => summe + p95Des(weg), 0);
}

function messwert(daten, name, schluessel) {
  const metriken = daten?.metrics;
  const werte = metriken?.[name]?.values;
  const wert = werte?.[schluessel];
  return typeof wert === "number" ? wert : undefined;
}

function fehlerquote(daten) {
  const anfragen = messwert(daten, "http_reqs", "count");
  const fehlgeschlagen = messwert(daten, "http_req_failed", "passes");
  const ablaufFehler = messwert(daten, "ablauf_fehler", "count");
  if (!anfragen || fehlgeschlagen === undefined || ablaufFehler === undefined) return undefined;
  return ((fehlgeschlagen + ablaufFehler) / anfragen) * PROZENT;
}

function verloreneAnrufe(daten) {
  const gestartet = messwert(daten, "anrufe_gestartet", "count");
  const beendet = messwert(daten, "anrufe_beendet", "count");
  if (!gestartet || beendet === undefined) return undefined;
  return gestartet - beendet;
}

function wartezeitSekunden(daten) {
  const laengste = messwert(daten, "anruf_wartezeit", "max");
  return laengste === undefined ? undefined : laengste / MS_JE_SEKUNDE;
}

function routen(daten, liste, konfiguration) {
  return Object.entries(liste).map(([name, budgetMs]) => ({
    name,
    budgetMs: budgetMs === null ? null : budgetMs + anbieterWartezeitMs(name, konfiguration),
    mittelMs: messwert(daten, name, "avg"),
    istMs: messwert(daten, name, "p(95)"),
  }));
}

export function waehleSzenarien(alle, namen) {
  if (namen === undefined) return alle;
  return Object.fromEntries(Object.entries(alle).filter(([name]) => namen.includes(name)));
}

export function zaehleKundenwege(daten) {
  return {
    bestandskunden: messwert(daten, "kundenwege_bestandskunden", "count") ?? 0,
    neukunden: messwert(daten, "kundenwege_neukunden", "count") ?? 0,
  };
}

export function zaehleNachschau(daten) {
  return { nachschauErledigt: messwert(daten, "nachschau_erledigt", "count") ?? 0 };
}

export function baueErgebnis(daten, liste = CI_ROUTEN, konfiguration = {}) {
  return {
    anfragen: messwert(daten, "http_reqs", "count"),
    httpFehlgeschlagen: messwert(daten, "http_req_failed", "passes"),
    ablaufFehler: messwert(daten, "ablauf_fehler", "count"),
    abgelehnt: messwert(daten, "abgelehnt", "count"),
    fehlerquoteProzent: fehlerquote(daten),
    verloreneAnrufe: verloreneAnrufe(daten),
    unklareAnrufstarts: messwert(daten, "anrufstarts_unklar", "count"),
    antworten503: messwert(daten, "antworten_503", "count"),
    wartezeitSekunden: wartezeitSekunden(daten),
    verpassteStarts: messwert(daten, "dropped_iterations", "count") ?? 0,
    routen: routen(daten, liste, konfiguration),
  };
}

function sichererText(text) {
  const geschwaerzt = SCHWAERZUNGEN.reduce((roh, [muster, ersatz]) => roh.replace(muster, ersatz), String(text));
  return geschwaerzt.replace(/\s+/g, " ").replace(/"/g, "'").slice(0, FEHLERTEXT_MAX);
}

export function fehlerZeile({ szenario, route, text }) {
  return `${FEHLER_MARKE}${szenario} | ${route} | ${sichererText(text)}`;
}

export function grundFuer({ status, fehlercode }) {
  if (status === HTTP_OHNE_ANTWORT) return fehlercode === K6_ZEITUEBERSCHREITUNG ? ZEITUEBERSCHREITUNG : `keine Verbindung (${fehlercode})`;
  if (status === HTTP_ZU_VIELE) return `abgewiesen (HTTP ${status})`;
  return `${status >= HTTP_SERVERFEHLER_AB ? "Serverfehler" : "unerwartete Antwort"} (HTTP ${status})`;
}

function fehlertextAus(zeile) {
  const stelle = zeile.indexOf(FEHLER_MARKE);
  if (stelle < 0) return undefined;
  const felder = zeile.slice(stelle).replace(K6_RAHMEN_ENDE, "").split(" | ");
  return felder.slice(FELDER_VOR_TEXT).join(" | ");
}

export function fasseFehlerZusammen(zeilen) {
  const anzahl = new Map();
  for (const zeile of zeilen) {
    const text = fehlertextAus(zeile);
    if (text !== undefined) anzahl.set(text, (anzahl.get(text) ?? 0) + 1);
  }
  return [...anzahl].sort((links, rechts) => rechts[1] - links[1]).map(([text, menge]) => `ablauf_fehler Zusammenfassung | ${menge}x | ${text}`);
}

function zeileAus(marke, felder, beleg) {
  return `${marke}${Object.keys(felder).map((feld) => beleg[feld] ?? "").join(" | ")}`;
}

function liesZeile(marke, felder, zeile) {
  const stelle = zeile.indexOf(marke);
  if (stelle < 0) return undefined;
  const werte = zeile.slice(stelle + marke.length).replace(K6_RAHMEN_ENDE, "").split(" | ");
  const eintraege = Object.entries(felder).map(([feld, lies], nummer) => [feld, werte[nummer], lies]);
  return Object.fromEntries(eintraege.filter(([, roh]) => roh !== undefined && roh !== "").map(([feld, roh, lies]) => [feld, lies(roh)]));
}

export function belegZeile(beleg) {
  return zeileAus(BELEG_MARKE, BELEG_FELDER, beleg);
}

export function leseAnrufBelege(zeilen) {
  return fuegeZusammen(liesAlle(BELEG_MARKE, BELEG_FELDER, zeilen), "kennung").map((beleg) => ({ ...OFFENER_BELEG, ...beleg }));
}

export function grenzZeile(beleg) {
  return zeileAus(GRENZ_MARKE, GRENZ_FELDER, beleg);
}

function liesAlle(marke, felder, zeilen) {
  return zeilen.map((zeile) => liesZeile(marke, felder, zeile)).filter((beleg) => beleg !== undefined);
}

function fuegeZusammen(belege, schluessel) {
  const gesammelt = new Map();
  for (const beleg of belege) gesammelt.set(beleg[schluessel], { ...gesammelt.get(beleg[schluessel]), ...beleg });
  return [...gesammelt.values()];
}

export function leseGrenzBelege(zeilen) {
  return liesAlle(GRENZ_MARKE, GRENZ_FELDER, zeilen);
}

export function kundenZeile(beleg) {
  return zeileAus(KUNDEN_MARKE, KUNDEN_FELDER, beleg);
}

export function leseKundenBelege(zeilen) {
  return liesAlle(KUNDEN_MARKE, KUNDEN_FELDER, zeilen);
}

export function warteZeile(beleg) {
  return zeileAus(WARTE_MARKE, WARTE_FELDER, beleg);
}

export function leseWarteBelege(zeilen) {
  return liesAlle(WARTE_MARKE, WARTE_FELDER, zeilen);
}

export function kaeuferZeile(beleg) {
  return zeileAus(KAEUFER_MARKE, KAEUFER_FELDER, { ...beleg, grund: beleg.grund && sichererText(beleg.grund) });
}

export function leseKaeuferBelege(zeilen) {
  return fuegeZusammen(liesAlle(KAEUFER_MARKE, KAEUFER_FELDER, zeilen), "kaeufer");
}

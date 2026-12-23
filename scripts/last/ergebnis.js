const PROZENT = 100;
const MS_JE_SEKUNDE = 1000;
const FEHLERTEXT_MAX = 120;
const FEHLER_MARKE = "ablauf_fehler | ";
const FELDER_VOR_TEXT = 3;
const BELEG_MARKE = "anruf_beleg | ";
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
  result_state: als.text,
  result_reason: als.text,
  objective_achieved: als.wahrheit,
  zusammenfassung: als.wahrheit,
});
const OFFENER_BELEG = Object.freeze({
  ende: null,
  status: null,
  result_state: null,
  result_reason: null,
  objective_achieved: null,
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

function routen(daten, liste) {
  return Object.entries(liste).map(([name, budgetMs]) => ({
    name,
    budgetMs,
    mittelMs: messwert(daten, name, "avg"),
    istMs: messwert(daten, name, "p(95)"),
  }));
}

export function waehleSzenarien(alle, namen) {
  if (namen === undefined) return alle;
  return Object.fromEntries(Object.entries(alle).filter(([name]) => namen.includes(name)));
}

export function baueErgebnis(daten, liste = CI_ROUTEN) {
  return {
    anfragen: messwert(daten, "http_reqs", "count"),
    httpFehlgeschlagen: messwert(daten, "http_req_failed", "passes"),
    ablaufFehler: messwert(daten, "ablauf_fehler", "count"),
    abgelehnt: messwert(daten, "abgelehnt", "count"),
    fehlerquoteProzent: fehlerquote(daten),
    verloreneAnrufe: verloreneAnrufe(daten),
    wartezeitSekunden: wartezeitSekunden(daten),
    verpassteStarts: messwert(daten, "dropped_iterations", "count") ?? 0,
    routen: routen(daten, liste),
  };
}

export function fehlerZeile({ szenario, route, text }) {
  const geschwaerzt = SCHWAERZUNGEN.reduce((roh, [muster, ersatz]) => roh.replace(muster, ersatz), String(text));
  const einzeilig = geschwaerzt.replace(/\s+/g, " ").replace(/"/g, "'");
  return `${FEHLER_MARKE}${szenario} | ${route} | ${einzeilig.slice(0, FEHLERTEXT_MAX)}`;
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

export function belegZeile(beleg) {
  return `${BELEG_MARKE}${Object.keys(BELEG_FELDER).map((feld) => beleg[feld] ?? "").join(" | ")}`;
}

function belegAus(zeile) {
  const stelle = zeile.indexOf(BELEG_MARKE);
  if (stelle < 0) return undefined;
  const werte = zeile.slice(stelle + BELEG_MARKE.length).replace(K6_RAHMEN_ENDE, "").split(" | ");
  const felder = Object.entries(BELEG_FELDER).map(([feld, lies], nummer) => [feld, werte[nummer], lies]);
  return Object.fromEntries(felder.filter(([, roh]) => roh !== undefined && roh !== "").map(([feld, roh, lies]) => [feld, lies(roh)]));
}

export function leseAnrufBelege(zeilen) {
  const anrufe = new Map();
  for (const zeile of zeilen) {
    const beleg = belegAus(zeile);
    if (beleg !== undefined) anrufe.set(beleg.kennung, { ...OFFENER_BELEG, ...anrufe.get(beleg.kennung), ...beleg });
  }
  return [...anrufe.values()];
}

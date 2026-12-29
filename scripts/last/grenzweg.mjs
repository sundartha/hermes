import { sleep } from "k6";
import exec from "k6/execution";

import { GRENZEN, RESTMINUTEN, vorabAnrufe } from "./arten.mjs";
import { ANRUFLISTE_TAKT_S } from "./bestand-stufen.mjs";
import { grenzZeile } from "./ergebnis.js";
import {
  ANRUF_FRIST_MS,
  frageStand,
  holeToken,
  leseEingehende,
  leseEingehendeVorher,
  leseKontingent,
  meldeGespraechsdauer,
  neuerKunde,
  sendeAnErsatz,
  serverZeiten,
  ueblicheEmail,
  warteAufEreignisse,
} from "./kundenweg.js";

const GRENZ_VORWAHL = "+49152";
const ZIEL_STELLEN = 7;
const PLATZ_FREI_PAUSE_S = 10;
const HTTP_OK = 200;
const MS_JE_MINUTE = 60_000;
const SEKUNDEN_JE_MINUTE = 60;
const ZIEL_REST_UEBER_GESPRAECHE = 2;
const ZIEL_REST_MINUTEN = RESTMINUTEN.gespraeche + ZIEL_REST_UEBER_GESPRAECHE;
const ABSTAND_ZUR_MINUTENGRENZE_MS = 30_000;
const SPRACHE = "de";
const AUFTRAG = "Ich möchte einen Tisch für zwei Personen am Freitagabend reservieren.";

function zielnummern(stelleDerGrenze, anzahl) {
  const block = `${GRENZ_VORWAHL}${stelleDerGrenze}`;
  const erste = exec.scenario.iterationInTest * anzahl;
  return [...Array(anzahl).keys()].map((stelle) => `${block}${String(erste + stelle).padStart(ZIEL_STELLEN, "0")}`);
}

function nummernPlan(grenze, vorab) {
  const anzahl = grenze.eineNummer ? 1 : vorab + grenze.versuche;
  const nummern = zielnummern(GRENZEN.indexOf(grenze), anzahl);
  if (grenze.eineNummer) return { vorab: Array(vorab).fill(nummern[0]), stoss: Array(grenze.versuche).fill(nummern[0]) };
  return { vorab: nummern.slice(0, vorab), stoss: nummern.slice(vorab) };
}

function ausgangVon({ ergebnis, grund }) {
  if (ergebnis?.isError) return { ausgang: "abgewiesen", grund: grund ?? "unbekannt" };
  const { call_id: anruf, deduplicated } = ergebnis?.structuredContent ?? {};
  if (!anruf) return { ausgang: "offen" };
  return { ausgang: deduplicated ? "dublette" : "zugelassen", anruf };
}

const argumenteFuer = (to) => ({ to, objective: AUFTRAG, language: SPRACHE, opening_sentence: AUFTRAG });

function belege({ kunde, melde }, antwort, runde) {
  const beleg = ausgangVon(antwort);
  if (beleg.ausgang === "offen" || beleg.grund === "unbekannt") kunde.hilfen.meldeFehler("route_place_call", antwort.fehlertext);
  melde({ ...beleg, runde, instanz: runde > 0 ? antwort.instanz : undefined });
  return beleg.ausgang === "zugelassen" ? beleg.anruf : undefined;
}

function meldeDauer({ kunde, grenze }, nummern) {
  return [...new Set(nummern)].every((nummer) => meldeGespraechsdauer(kunde, nummer, grenze.gespraechMs));
}

function warteAufEnde({ kunde, zugang }, angenommen) {
  for (const id of angenommen.filter(Boolean)) warteAufEreignisse(kunde, { id, zugang, beginn: Date.now() });
}

function rufeVorab(lauf, nummern) {
  for (const nummer of nummern) {
    if (!meldeDauer(lauf, [nummer])) return false;
    const antwort = lauf.kunde.hilfen.werkzeugOhneZaehlung({ ...lauf.zugang, name: "place_call", argumente: argumenteFuer(nummer) });
    warteAufEnde(lauf, [belege(lauf, antwort, 0)]);
  }
  return true;
}

function stosse(lauf, nummern, runde) {
  if (lauf.vorab > 0) sleep(PLATZ_FREI_PAUSE_S);
  const antworten = lauf.kunde.hilfen.werkzeugeGleichzeitig({ ...lauf.zugang, name: "place_call", argumenteListe: nummern.map(argumenteFuer) });
  warteAufEnde(lauf, antworten.map((antwort) => belege(lauf, antwort, runde)));
}

function zaehleAngelegte({ kunde, zugang }) {
  const liste = kunde.hilfen.werkzeugErgebnis({ ...zugang, route: "route_anrufliste", name: "list_calls", argumente: { language: SPRACHE } });
  return liste ? (liste.calls ?? []).filter((eintrag) => eintrag.direction === "outbound").length : undefined;
}

function neuerGrenzKunde(kunde, grenze) {
  const neu = neuerKunde(kunde, ueblicheEmail(kunde));
  const token = neu ? holeToken(kunde, neu.email) : null;
  if (!token) return undefined;
  const kennung = `${exec.scenario.name}-${exec.scenario.iterationInTest}`;
  const melde = (beleg) => kunde.hilfen.meldeBeleg(grenzZeile({ gruppe: "grenze", grenze: grenze.name, kunde: kennung, ...beleg }));
  return { ...neu, melde, zugang: { ziel: kunde.konfig.ziele[0], token } };
}

export function ueberGrenze(kunde, grenze) {
  const neu = neuerGrenzKunde(kunde, grenze);
  if (!neu) return;
  const { melde, zugang } = neu;
  const vorab = vorabAnrufe(grenze, kunde.konfig.grenzwerte);
  const lauf = { kunde, grenze, melde, vorab, zugang };
  const nummern = nummernPlan(grenze, vorab);
  if (!rufeVorab(lauf, nummern.vorab) || !meldeDauer(lauf, nummern.stoss)) return;
  for (let runde = 1; runde <= grenze.stoesse; runde += 1) stosse(lauf, nummern.stoss, runde);
  const angelegt = zaehleAngelegte(lauf);
  if (angelegt !== undefined) melde({ angelegt });
}

function lasseEingehen(kunde, { von, an }) {
  const antwort = sendeAnErsatz(kunde, { route: "route_eingehend", pfad: "/ersatz/eingehend", werte: { from: von, to: an } });
  if (antwort.status === HTTP_OK) return true;
  kunde.hilfen.meldeFehler("route_eingehend", `HTTP ${antwort.status}`);
  return false;
}

function meldeDauern(kunde, nummern, dauerMs) {
  return nummern.every((nummer) => meldeGespraechsdauer(kunde, nummer, dauerMs));
}

function warteAufBuchung(kunde, sitzung, { minuten, fristMs }) {
  const beginn = Date.now();
  while (Date.now() - beginn < fristMs) {
    const kontingent = leseKontingent(kunde, sitzung);
    if (kontingent?.usedMinutes >= minuten) return kontingent;
    sleep(ANRUFLISTE_TAKT_S);
  }
  kunde.hilfen.meldeFehler("route_kontostand", "vorverbrauch_nicht_gebucht");
  return undefined;
}

function verbraucheVorab({ kunde, neu }, nummern) {
  const [verkaufteMinuten] = kunde.konfig.grenzwerte.MINUTEN_STARTER;
  const minuten = Math.floor((verkaufteMinuten - ZIEL_REST_MINUTEN) / nummern.length);
  const dauerMs = minuten * MS_JE_MINUTE - ABSTAND_ZUR_MINUTENGRENZE_MS;
  if (!meldeDauern(kunde, nummern, dauerMs)) return undefined;
  if (!nummern.every((von) => lasseEingehen(kunde, { von, an: neu.nummer }))) return undefined;
  return warteAufBuchung(kunde, neu.sitzung, { minuten: nummern.length * minuten, fristMs: dauerMs + ANRUF_FRIST_MS });
}

function findeNeueEingehende(kunde, zugang, bekannt) {
  const beginn = Date.now();
  let neue = [];
  while (neue.length < RESTMINUTEN.eingehende && Date.now() - beginn < ANRUF_FRIST_MS) {
    neue = (leseEingehende(kunde, zugang) ?? []).map((eintrag) => eintrag.id).filter((id) => !bekannt.has(id));
    if (neue.length < RESTMINUTEN.eingehende) sleep(ANRUFLISTE_TAKT_S);
  }
  return neue;
}

function starteZugleich({ kunde, neu }, nummern) {
  const vorher = leseEingehendeVorher(kunde, neu.zugang);
  if (!vorher || !meldeDauern(kunde, nummern, RESTMINUTEN.gespraechMs)) return [];
  const eingehend = nummern.slice(0, RESTMINUTEN.eingehende);
  if (!eingehend.every((von) => lasseEingehen(kunde, { von, an: neu.nummer }))) return [];
  const argumenteListe = nummern.slice(RESTMINUTEN.eingehende).map(argumenteFuer);
  const ausgehend = kunde.hilfen.werkzeugeGleichzeitig({ ...neu.zugang, name: "place_call", argumenteListe }).map((antwort) => {
    const { ausgang, anruf } = ausgangVon(antwort);
    if (ausgang !== "zugelassen") kunde.hilfen.meldeFehler("route_place_call", antwort.fehlertext);
    return anruf;
  });
  const neue = findeNeueEingehende(kunde, neu.zugang, new Set(vorher.map((eintrag) => eintrag.id)));
  return [...neue, ...ausgehend.filter(Boolean)];
}

function meldeGespraeche({ kunde, neu }, ids) {
  const beginn = Date.now();
  const fristMs = RESTMINUTEN.gespraechMs + ANRUF_FRIST_MS;
  for (const id of ids) {
    const anruf = { id, zugang: neu.zugang, beginn, fristMs };
    if (warteAufEreignisse(kunde, anruf) === undefined) continue;
    const zeiten = serverZeiten(frageStand(kunde, anruf));
    if (zeiten.beginn !== undefined) neu.melde({ anruf: id, ...zeiten });
  }
}

export function ueberRestminuten(kunde) {
  const neu = neuerGrenzKunde(kunde, RESTMINUTEN);
  if (!neu) return;
  const lauf = { kunde, neu };
  const nummern = zielnummern(GRENZEN.length, RESTMINUTEN.eingehende + RESTMINUTEN.gespraeche);
  const kontingent = verbraucheVorab(lauf, nummern.slice(0, RESTMINUTEN.eingehende));
  if (!kontingent) return;
  neu.melde({ rest: kontingent.remainingMinutes * SEKUNDEN_JE_MINUTE });
  meldeGespraeche(lauf, starteZugleich(lauf, nummern.slice(RESTMINUTEN.eingehende)));
}

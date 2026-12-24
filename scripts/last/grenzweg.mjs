import { sleep } from "k6";
import exec from "k6/execution";

import { GRENZEN, vorabAnrufe } from "./arten.mjs";
import { grenzZeile } from "./ergebnis.js";
import { holeToken, meldeGespraechsdauer, neuerKunde, ueblicheEmail, warteAufEreignisse } from "./kundenweg.js";

const GRENZ_VORWAHL = "+49152";
const ZIEL_STELLEN = 7;
const PLATZ_FREI_PAUSE_S = 10;
const SPRACHE = "de";
const AUFTRAG = "Ich möchte einen Tisch für zwei Personen am Freitagabend reservieren.";

function zielnummern(grenze, anzahl) {
  const block = `${GRENZ_VORWAHL}${GRENZEN.indexOf(grenze)}`;
  const erste = exec.scenario.iterationInTest * anzahl;
  return [...Array(anzahl).keys()].map((stelle) => `${block}${String(erste + stelle).padStart(ZIEL_STELLEN, "0")}`);
}

function nummernPlan(grenze, vorab) {
  const anzahl = grenze.eineNummer ? 1 : vorab + grenze.versuche;
  const nummern = zielnummern(grenze, anzahl);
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

export function ueberGrenze(kunde, grenze) {
  const neu = neuerKunde(kunde, ueblicheEmail(kunde));
  const token = neu ? holeToken(kunde, neu.email) : null;
  if (!token) return;
  const kennung = `${exec.scenario.name}-${exec.scenario.iterationInTest}`;
  const melde = (beleg) => kunde.hilfen.meldeBeleg(grenzZeile({ gruppe: "grenze", grenze: grenze.name, kunde: kennung, ...beleg }));
  const vorab = vorabAnrufe(grenze, kunde.konfig.grenzwerte);
  const lauf = { kunde, grenze, melde, vorab, zugang: { ziel: kunde.konfig.ziele[0], token } };
  const nummern = nummernPlan(grenze, vorab);
  if (!rufeVorab(lauf, nummern.vorab) || !meldeDauer(lauf, nummern.stoss)) return;
  for (let runde = 1; runde <= grenze.stoesse; runde += 1) stosse(lauf, nummern.stoss, runde);
  const angelegt = zaehleAngelegte(lauf);
  if (angelegt !== undefined) melde({ angelegt });
}

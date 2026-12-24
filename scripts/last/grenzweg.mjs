import exec from "k6/execution";

import { GRENZE_GLEICHZEITIG } from "./arten.mjs";
import { grenzZeile } from "./ergebnis.js";
import { holeToken, meldeGespraechsdauer, neuerKunde, ueblicheEmail, warteAufEreignisse } from "./kundenweg.js";

const GRENZ_VORWAHL = "+49152";
const ZIEL_STELLEN = 8;
const SPRACHE = "de";
const AUFTRAG = "Ich möchte einen Tisch für zwei Personen am Freitagabend reservieren.";
const GRENZE = "gleichzeitig";

function zielnummern(versuche) {
  const erste = exec.scenario.iterationInTest * versuche;
  return [...Array(versuche).keys()].map((versuch) => `${GRENZ_VORWAHL}${String(erste + versuch).padStart(ZIEL_STELLEN, "0")}`);
}

function ausgangVon({ ergebnis, grund }) {
  if (ergebnis?.isError) return { ausgang: "abgewiesen", grund: grund ?? "unbekannt" };
  const anruf = ergebnis?.structuredContent?.call_id;
  return anruf ? { ausgang: "zugelassen", anruf } : { ausgang: "offen" };
}

function versucheGleichzeitig(kunde, zugang, { nummern, melde }) {
  const argumenteListe = nummern.map((to) => ({ to, objective: AUFTRAG, language: SPRACHE, opening_sentence: AUFTRAG }));
  const antworten = kunde.hilfen.werkzeugeGleichzeitig({ ...zugang, name: "place_call", argumenteListe });
  return antworten.map((antwort) => {
    const beleg = ausgangVon(antwort);
    if (beleg.ausgang === "offen" || beleg.grund === "unbekannt") kunde.hilfen.meldeFehler("route_place_call", antwort.fehlertext);
    melde({ ...beleg, instanz: antwort.instanz });
    return beleg.anruf;
  });
}

function zaehleAngelegte(kunde, zugang) {
  const liste = kunde.hilfen.werkzeugErgebnis({ ...zugang, route: "route_anrufliste", name: "list_calls", argumente: { language: SPRACHE } });
  return liste ? (liste.calls ?? []).filter((eintrag) => eintrag.direction === "outbound").length : undefined;
}

export function ueberGleichzeitig(kunde) {
  const neu = neuerKunde(kunde, ueblicheEmail(kunde));
  const token = neu ? holeToken(kunde, neu.email) : null;
  if (!token) return;
  const zugang = { ziel: kunde.konfig.ziele[0], token };
  const nummern = zielnummern(GRENZE_GLEICHZEITIG.versuche);
  if (!nummern.every((nummer) => meldeGespraechsdauer(kunde, nummer, GRENZE_GLEICHZEITIG.gespraechMs))) return;
  const kennung = `${exec.scenario.name}-${exec.scenario.iterationInTest}`;
  const melde = (beleg) => kunde.hilfen.meldeBeleg(grenzZeile({ gruppe: "grenze", grenze: GRENZE, kunde: kennung, ...beleg }));
  const angenommen = versucheGleichzeitig(kunde, zugang, { nummern, melde }).filter(Boolean);
  const angelegt = zaehleAngelegte(kunde, zugang);
  if (angelegt !== undefined) melde({ angelegt });
  for (const id of angenommen) warteAufEreignisse(kunde, { id, zugang, beginn: Date.now() });
}

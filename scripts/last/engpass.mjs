import { readFileSync } from "node:fs";

import { OHNE_REIHE } from "./metrik.mjs";
import { MAX_FEHLERQUOTE_PROZENT, MAX_VERLORENE_ANRUFE, MAX_WARTEZEIT_SEKUNDEN } from "./schwellen.mjs";

const ALARMREGELN = JSON.parse(readFileSync(new URL("../../docs/betrieb/grafana/alarmregeln.json", import.meta.url), "utf8"));
const SCHWELLE = "threshold";
const K6_OHNE_WERT = "k6_meldet_keinen_wert";
const MESSLUECKE = "messwert_fehlt:";
export const STUFENART_UEBERLAST = "ueberlast";
const ZEIGT_VERSAGEN = Object.freeze(["fehlerquote", "verlorene_anrufe", "abgelehnte_anrufe"]);

function alarmGrenze(uid) {
  const regel = ALARMREGELN.find((eintrag) => eintrag.uid === uid);
  const bedingung = regel.data.find((teil) => teil.model.type === SCHWELLE);
  const [bedingungswert] = bedingung.model.conditions;
  return bedingungswert.evaluator.params[0];
}

export const GRENZEN = Object.freeze({
  fehlerquoteProzent: MAX_FEHLERQUOTE_PROZENT,
  httpP95Ms: alarmGrenze("http-dauer-p95"),
  eventloopP99Ms: alarmGrenze("eventloop-p99"),
  dbPoolWartend: alarmGrenze("db-pool-wartend"),
  warteschlangeAlterS: MAX_WARTEZEIT_SEKUNDEN,
  abgelehnteAnrufe: MAX_VERLORENE_ANRUFE,
});

const GROESSEN = Object.freeze([
  { schluessel: "fehlerquoteProzent", groesse: "fehlerquote", reisstAbGrenze: true },
  { schluessel: "httpP95Ms", groesse: "http_p95", reisstAbGrenze: false },
  { schluessel: "eventloopP99Ms", groesse: "eventloop_p99", reisstAbGrenze: false },
  { schluessel: "dbPoolWartend", groesse: "db_pool_wartend", reisstAbGrenze: false },
  { schluessel: "warteschlangeAlterS", groesse: "warteschlangenalter", reisstAbGrenze: false },
  { schluessel: "abgelehnteAnrufe", groesse: "abgelehnte_anrufe", reisstAbGrenze: false, fehltInAltenKurven: true },
]);

const STAU_SCHLUESSEL = Object.freeze(["dbPoolWartend", "warteschlangeAlterS"]);

function istGerissen({ schluessel, reisstAbGrenze }, wert, grenzen) {
  const grenze = grenzen[schluessel];
  return reisstAbGrenze ? wert >= grenze : wert > grenze;
}

export function gruendeFuerStau(endwerte, grenzen) {
  const gruende = GROESSEN.filter(({ schluessel }) => STAU_SCHLUESSEL.includes(schluessel)).flatMap((eintrag) => {
    const { wert, nichtGemessen } = endwerte[eintrag.schluessel];
    if (nichtGemessen !== undefined && nichtGemessen !== OHNE_REIHE) return [nichtGemessen];
    return !Number.isFinite(wert) || istGerissen(eintrag, wert, grenzen) ? [eintrag.groesse] : [];
  });
  return [...new Set(gruende)];
}

function pruefeGroesse(eintrag, punkt, grenzen) {
  const { schluessel, groesse, fehltInAltenKurven } = eintrag;
  const wert = punkt[schluessel];
  if (Number.isFinite(wert)) {
    return istGerissen(eintrag, wert, grenzen) ? [{ groesse, text: `${groesse} (Wert ${wert}, Grenze ${grenzen[schluessel]})` }] : [];
  }
  if (fehltInAltenKurven) return [];
  const messwert = punkt.ressourcen?.server[schluessel];
  const ursache = messwert?.nichtGemessen ?? K6_OHNE_WERT;
  return [{ groesse, text: `${groesse} (${ursache})`, fehlt: true }];
}

function pruefeSchwelle(grund) {
  if (!grund.startsWith(MESSLUECKE)) return { groesse: grund, text: grund };
  const groesse = grund.slice(MESSLUECKE.length);
  return { groesse, text: `${groesse} (${K6_OHNE_WERT})`, fehlt: true };
}

function pruefeStufe(punkt, grenzen) {
  const ausGroessen = GROESSEN.flatMap((eintrag) => pruefeGroesse(eintrag, punkt, grenzen));
  const schonGenannt = new Set(ausGroessen.map(({ groesse }) => groesse));
  const ausSchwellen = punkt.schwellen.map(pruefeSchwelle).filter(({ groesse }) => !schonGenannt.has(groesse));
  const befunde = [...ausGroessen, ...ausSchwellen];
  const nenne = (auswahl) => ({ stufe: punkt.anrufeJeMinute, gruende: auswahl.map(({ text }) => text) });
  const risse = befunde.filter(({ fehlt }) => !fehlt);
  const luecken = befunde.filter(({ fehlt }) => fehlt);
  const zeigtVersagen = ({ groesse }) => ZEIGT_VERSAGEN.includes(groesse);
  return {
    stufenart: punkt.stufenart,
    risse: nenne(risse),
    versagen: nenne(risse.filter(zeigtVersagen)),
    luecken: nenne(luecken),
    versagenNichtGemessen: nenne(luecken.filter(zeigtVersagen)),
  };
}

const hatGruende = ({ gruende }) => gruende.length > 0;

export function beurteileAnstieg(kurve, grenzen) {
  const stufen = kurve.map((punkt) => pruefeStufe(punkt, grenzen));
  const anstieg = stufen.filter(({ stufenart }) => stufenart === undefined);
  const mitUeberlast = stufen.filter(({ stufenart }) => stufenart === undefined || stufenart === STUFENART_UEBERLAST);
  const ersteGerissene = anstieg.findIndex(({ risse }) => hatGruende(risse));
  const vorDerGrenze = ersteGerissene < 0 ? anstieg : anstieg.slice(0, ersteGerissene);
  return {
    ersteGrenze: anstieg[ersteGerissene]?.risse,
    versagen: mitUeberlast.map(({ versagen }) => versagen).find(hatGruende),
    versagenNichtGemessen: anstieg.map(({ versagenNichtGemessen }) => versagenNichtGemessen).find(hatGruende),
    luecken: anstieg.map(({ luecken }) => luecken).filter(hatGruende),
    hoechsteStufeOhneEngpass: vorDerGrenze.findLast(({ luecken }) => !hatGruende(luecken))?.luecken.stufe ?? null,
  };
}

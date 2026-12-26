import { readFileSync } from "node:fs";

import { OHNE_REIHE } from "./metrik.mjs";
import { MAX_FEHLERQUOTE_PROZENT, MAX_WARTEZEIT_SEKUNDEN } from "./schwellen.mjs";

const ALARMREGELN = JSON.parse(readFileSync(new URL("../../docs/betrieb/grafana/alarmregeln.json", import.meta.url), "utf8"));
const SCHWELLE = "threshold";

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
});

const GROESSEN = Object.freeze([
  { schluessel: "fehlerquoteProzent", groesse: "fehlerquote", reisstAbGrenze: true },
  { schluessel: "httpP95Ms", groesse: "http_p95", reisstAbGrenze: false },
  { schluessel: "eventloopP99Ms", groesse: "eventloop_p99", reisstAbGrenze: false },
  { schluessel: "dbPoolWartend", groesse: "db_pool_wartend", reisstAbGrenze: false },
  { schluessel: "warteschlangeAlterS", groesse: "warteschlangenalter", reisstAbGrenze: false },
]);

const STAU_SCHLUESSEL = Object.freeze(["dbPoolWartend", "warteschlangeAlterS"]);

function reisst(wert, grenze, reisstAbGrenze) {
  if (!Number.isFinite(wert)) return true;
  return reisstAbGrenze ? wert >= grenze : wert > grenze;
}

function istGerissen({ schluessel, reisstAbGrenze }, werte, grenzen) {
  return reisst(werte[schluessel], grenzen[schluessel], reisstAbGrenze);
}

export function gruendeFuerStau(endwerte, grenzen) {
  const gruende = GROESSEN.filter(({ schluessel }) => STAU_SCHLUESSEL.includes(schluessel)).flatMap((eintrag) => {
    const { wert, nichtGemessen } = endwerte[eintrag.schluessel];
    if (nichtGemessen !== undefined && nichtGemessen !== OHNE_REIHE) return [nichtGemessen];
    return istGerissen(eintrag, { [eintrag.schluessel]: wert }, grenzen) ? [eintrag.groesse] : [];
  });
  return [...new Set(gruende)];
}

function beschreibeRiss({ schluessel, groesse }, punkt, grenzen) {
  const riss = { stufe: punkt.anrufeJeMinute, groesse, wert: punkt[schluessel], grenze: grenzen[schluessel] };
  if (Number.isFinite(riss.wert)) return riss;
  const messwert = punkt.ressourcen?.server[schluessel];
  const nichtGemessen = messwert?.nichtGemessen;
  return { ...riss, wert: null, ...(nichtGemessen === undefined ? {} : { nichtGemessen }) };
}

export function ersterEngpass(kurve, grenzen) {
  for (const punkt of kurve) {
    const gerissene = GROESSEN.filter((eintrag) => istGerissen(eintrag, punkt, grenzen));
    const belegt = gerissene.find(({ schluessel }) => Number.isFinite(punkt[schluessel]));
    if (gerissene.length > 0) return beschreibeRiss(belegt ?? gerissene[0], punkt, grenzen);
  }
  return undefined;
}

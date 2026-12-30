import { STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { DATENBANK_ID, renderMetriken } from "./render-metriken.js";
import { abschaltZeilen, logSeite, START_MS } from "./render-neustart-welt.js";
import { ART_SKALIEREN, laufend, renderAntwort } from "./staging-soll.js";
import { RENDER_LOKAL } from "./staging-zugaenge.js";

const SEKUNDE_MS = 1000;
const MINUTE_MS = 60_000;
export const STUFE_MIN = 5;
const VERKLEINERT_NACH_MIN = 3;
const SIGTERM_VOR_DEM_VERSCHWINDEN_MS = 20_000;
const ABSCHALTEN_MS = 2000;
const LOG_VERZUG_MS = 15_000;
const MESSPUNKT_ALLE_S = 30;
const MESSPUNKTE = 360;
const PROZENT = 100;
export const CPU_IN_DEN_STUFEN = 70;
export const CPU_BEIM_SCHRUMPFEN = 63;
const NEUER_SERVER_ANTWORTET_NACH_S = 45;
const DATENBANK_VON_STAGING = Object.freeze({ koerper: { id: DATENBANK_ID, name: "hermes-staging-db", plan: "basic_1gb" } });

export const WAECHST_IN_DER_ERSTEN_STUFE = ({ stufe, minute }) => (stufe === 1 && minute < 2 ? 2 : 3);
export const BLEIBT_BEI_ZWEI = () => 2;
export const BLEIBT_GROSS = () => Infinity;
const SCHRUMPFT_AUF_ZWEI = (minuteNachFreigabe) => (minuteNachFreigabe < VERKLEINERT_NACH_MIN ? Infinity : 2);
const OHNE_STOERUNG = () => undefined;

const verlaufVon = (wertUm) => Array.from({ length: MESSPUNKTE }, (_, nummer) => [nummer * MESSPUNKT_ALLE_S, wertUm(nummer * MESSPUNKT_ALLE_S)]);
const verbrauch = (prozentUm) => ({
  cpu: { einheit: "cpu", hoechstens: 1, instanzen: [verlaufVon((sekunde) => prozentUm(sekunde) / PROZENT)] },
  memory: { einheit: "GB", hoechstens: 1, instanzen: [verlaufVon(() => 0.5)] },
});

function beimSchrumpfenVonRender({ uhr, amEndeDerStufen, hoechstensVonBeginnAn = Infinity, hoechstensNachFreigabe = SCHRUMPFT_AUF_ZWEI, logs = (zeilen) => zeilen }) {
  const verschwunden = [];
  let zuletzt;
  let freigegebenUm;
  const hoechstens = () => (freigegebenUm === undefined ? Infinity : hoechstensNachFreigabe((uhr.jetzt() - freigegebenUm) / MINUTE_MS));
  return {
    gibFrei: () => {
      freigegebenUm ??= uhr.jetzt();
    },
    instanzen: () => {
      const laufende = laufend(Math.min(amEndeDerStufen(), hoechstensVonBeginnAn, hoechstens()));
      zuletzt ??= laufend(amEndeDerStufen()).map(({ id }) => id);
      const ids = laufende.map(({ id }) => id);
      const sigterm = uhr.jetzt() - SIGTERM_VOR_DEM_VERSCHWINDEN_MS;
      verschwunden.push(...zuletzt.filter((id) => !ids.includes(id)).map((instanz) => ({ instanz, sigterm })));
      zuletzt = ids;
      return laufende;
    },
    logs: (adresse) => {
      const zeilen = logs(verschwunden.flatMap(({ instanz, sigterm }) => abschaltZeilen(instanz, sigterm, sigterm + ABSCHALTEN_MS)));
      const sichtbar = zeilen.filter(({ um }) => um + LOG_VERZUG_MS <= uhr.jetzt());
      return logSeite(sichtbar, { suche: new URL(adresse).searchParams, jetzt: uhr.jetzt() });
    },
  };
}

function merkeStarts({ uhr, antwortetNachS }) {
  const gestartetUm = new Map();
  let gelistet = laufend(2);
  const antwortetSchon = ({ id }, nummer) => !gestartetUm.has(id) || uhr.jetzt() >= gestartetUm.get(id) + (antwortetNachS[nummer] ?? NEUER_SERVER_ANTWORTET_NACH_S) * SEKUNDE_MS;
  return {
    liste: (instanzen) => {
      const bekannte = new Set(laufend(2).map(({ id }) => id));
      for (const { id } of instanzen) if (!bekannte.has(id) && !gestartetUm.has(id)) gestartetUm.set(id, uhr.jetzt());
      gelistet = instanzen;
      return Response.json(instanzen.map((instanz) => (gestartetUm.has(instanz.id) ? { ...instanz, createdAt: new Date(gestartetUm.get(instanz.id)).toISOString() } : instanz)));
    },
    antwortende: () => gelistet.filter(antwortetSchon).map(({ id }) => id),
  };
}

export function baueSkalierRender({ uhr, stufen, schrumpfphasen, server, datenbankProzent, skalierungAntwort, instanzenStoerung = OHNE_STOERUNG, antwortetNachS = {}, beimSchrumpfen }) {
  const aenderungen = [];
  const starts = merkeStarts({ uhr, antwortetNachS });
  const abrufe = { last: 0, schrumpfen: 0 };
  const schrumpft = () => schrumpfphasen.length > 0;
  const schrumpfung = beimSchrumpfenVonRender({ ...beimSchrumpfen, uhr, amEndeDerStufen: () => server({ stufe: stufen.length, minute: STUFE_MIN }) });

  const instanzen = () => {
    if (schrumpft()) {
      abrufe.schrumpfen += 1;
      return beimSchrumpfen.instanzenStoerung?.(abrufe.schrumpfen) ?? starts.liste(schrumpfung.instanzen());
    }
    if (stufen.length === 0) return (aenderungen.length > 0 ? instanzenStoerung(0) : undefined) ?? starts.liste(laufend(2));
    abrufe.last += 1;
    return instanzenStoerung(abrufe.last) ?? starts.liste(laufend(server({ stufe: stufen.length, minute: (uhr.jetzt() - stufen.at(-1).um) / MINUTE_MS })));
  };
  const stelleSkalierungEin = (koerper) => {
    const antwort = skalierungAntwort(aenderungen.length);
    if (antwort.ok && schrumpft() && koerper.min === 2) schrumpfung.gibFrei();
    return antwort;
  };
  const cpuDerServer = (sekunde) => (START_MS + sekunde * SEKUNDE_MS < (schrumpfphasen[0]?.um ?? Infinity) ? CPU_IN_DEN_STUFEN : CPU_BEIM_SCHRUMPFEN);
  const metriken = (adresse, optionen) => renderMetriken({ [STAGING_DIENST]: verbrauch(cpuDerServer), [DATENBANK_ID]: verbrauch(() => datenbankProzent) })(adresse, optionen);

  const antworte = (adresse, optionen) => {
    const { method = "GET", body } = optionen;
    const pfad = String(adresse).slice(RENDER_LOKAL.length).split("?")[0];
    const koerper = body && JSON.parse(body);
    if (method !== "GET") aenderungen.push({ um: uhr.jetzt(), weg: `${method} ${pfad}`, koerper });
    if (pfad === "/logs") return schrumpfung.logs(adresse);
    if (pfad.startsWith("/metrics/")) return metriken(adresse, optionen);
    if (pfad.endsWith("/autoscaling")) return stelleSkalierungEin(koerper);
    return pfad.endsWith("/instances") ? instanzen() : renderAntwort(adresse, { art: ART_SKALIEREN, datenbank: DATENBANK_VON_STAGING });
  };
  return { antworte, aenderungen, antwortendeServer: starts.antwortende };
}

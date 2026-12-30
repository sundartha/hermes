import { OTLP_MESSWERTE_TOKEN } from "./erfundene-geheimnisse.js";
import { metrikenVon } from "./otlp-empfaenger.js";
import { warteBis } from "../pg-helpers.js";

export const WARTEZEIT = "hermes.wartezeit";

export const messwerteUmgebung = (empfaenger) => ({
  METRIKEN_OTLP_URL: empfaenger.url,
  METRIKEN_OTLP_BENUTZER: "123456",
  METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN,
  METRIKEN_INTERVALL_MS: "50",
});

export function exportNachJetzt(t, empfaenger, passt = () => true) {
  const sicherDanachErfasst = empfaenger.exporte.length + 1;
  return warteBis(t, { quellen: [empfaenger.ereignisse] }, () => empfaenger.exporte.slice(sicherDanachErfasst).find(passt));
}

export const wartezeitMetrik = (export_) => metrikenVon(export_).find(({ name }) => name === WARTEZEIT);

export const merkmaleVon = (punkt) => Object.fromEntries(punkt.attributes.map(({ key, value }) => [key, value.stringValue]));

export async function wartezeitenBisJetzt(t, empfaenger, strecke) {
  const punkte = wartezeitMetrik(await exportNachJetzt(t, empfaenger))?.histogram.dataPoints ?? [];
  const derStrecke = punkte.filter((punkt) => merkmaleVon(punkt).strecke === strecke);
  return {
    werte: derStrecke.reduce((summe, { count }) => summe + Number(count), 0),
    sekunden: derStrecke.reduce((summe, { sum }) => summe + sum, 0),
  };
}

import { metrikenVon } from "../gemeinsam/otlp-empfaenger.js";

const KENNZAHL = "hermes.cost.collect_failed";

const quelleVon = ({ attributes }) => attributes.find(({ key }) => key === "quelle").value.stringValue;

function fehlendeKostenIn(export_) {
  const punkte = metrikenVon(export_).flatMap(({ name, sum }) => (name === KENNZAHL ? sum.dataPoints : []));
  if (punkte.length === 0) return null;
  return Object.fromEntries(punkte.map((punkt) => [quelleVon(punkt), Number(punkt.asInt ?? punkt.asDouble)]));
}

export const ersterKostenstand = (exporte) => exporte.map(fehlendeKostenIn).find(Boolean);

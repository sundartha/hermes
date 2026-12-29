import { chatgptEgressStand } from "../../src/ui/registry.ts";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { metrikenVon, wert } from "./otlp-empfaenger.js";
import { exportNachJetzt, merkmaleVon } from "./wartezeit-export.js";

export const WERKZEUGAUFRUFE = "hermes.werkzeug.aufrufe";
export const CLAUDE_ADRESSE = "160.79.104.10";
const [CHATGPT_NETZ] = chatgptEgressStand().prefixes;
export const [CHATGPT_ADRESSE] = CHATGPT_NETZ.ipv4Prefix.split("/");

const reihe = (punkt) => {
  const { werkzeug, ergebnis, assistent, ...weitere } = merkmaleVon(punkt);
  return [werkzeug, ergebnis, assistent, ...Object.values(weitere)].join(" ");
};

export const werkzeugaufrufeIn = (export_) => {
  const punkte = metrikenVon(export_).find(({ name }) => name === WERKZEUGAUFRUFE)?.sum.dataPoints ?? [];
  return Object.fromEntries(punkte.map((punkt) => [reihe(punkt), wert([punkt])]));
};

export const werkzeugaufrufeBisJetzt = async (t, empfaenger) => werkzeugaufrufeIn(await exportNachJetzt(t, empfaenger));

export async function neueWerkzeugaufrufe(t, empfaenger, vorher) {
  const jetzt = Object.entries(await werkzeugaufrufeBisJetzt(t, empfaenger));
  return Object.fromEntries(jetzt.map(([name, anzahl]) => [name, anzahl - (vorher[name] ?? 0)]).filter(([, neu]) => neu !== 0));
}

export function mcpAnfrage(url, { nachricht, token, adresse = CLAUDE_ADRESSE, signal }) {
  return abrufMitFrist(url, {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "x-forwarded-for": adresse,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(nachricht),
  });
}

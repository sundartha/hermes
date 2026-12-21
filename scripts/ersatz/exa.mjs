import { antworteJson, HTTP_FEHLER, HTTP_OK } from "./hilfe.mjs";

const SUCHE_PFAD = "/search";

const TREFFER = Object.freeze([
  { title: "Ersatz-Treffer: Öffnungszeiten", url: "https://exa.ersatz.invalid/oeffnungszeiten", highlights: ["Montag bis Freitag von 8 bis 16 Uhr geöffnet."] },
  { title: "Ersatz-Treffer: Anfahrt", url: "https://exa.ersatz.invalid/anfahrt", highlights: ["Die Haltestelle liegt direkt vor dem Eingang."] },
]);

export function erzeugeExa() {
  return {
    name: "exa",
    fehler: (antwort) => antworteJson(antwort, HTTP_FEHLER, { error: "Ersatz: erfundener Fehler" }),
    passt: (methode, pfad) => methode === "POST" && pfad === SUCHE_PFAD,
    behandle: ({ antwort }) => antworteJson(antwort, HTTP_OK, { results: TREFFER }),
  };
}

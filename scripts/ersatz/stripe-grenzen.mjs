import { HTTP_ZU_VIELE } from "./hilfe.mjs";

const FENSTER_MS = 1000;
const JE_ART_HOECHSTENS = 25;
const INSGESAMT_HOECHSTENS = 100;

const imFenster = (bisher, jetztMs) => bisher.filter(({ zeitMs }) => zeitMs > jetztMs - FENSTER_MS);

export function aufrufErlaubt({ bisher, art, zeitMs }) {
  const laufende = imFenster(bisher, zeitMs);
  if (laufende.filter((aufruf) => aufruf.art === art).length >= JE_ART_HOECHSTENS) return { erlaubt: false, grund: "endpoint-rate" };
  if (laufende.length >= INSGESAMT_HOECHSTENS) return { erlaubt: false, grund: "global-rate" };
  return { erlaubt: true };
}

function weiseAb(antwort, grund) {
  antwort.writeHead(HTTP_ZU_VIELE, { "content-type": "application/json", "Stripe-Rate-Limited-Reason": grund });
  antwort.end(JSON.stringify({ error: { type: "invalid_request_error", code: "rate_limit", message: `Ersatz: zu viele Aufrufe in einer Sekunde (${grund})` } }));
}

export function erzeugeGrenzen(werte, abgewieseneAufrufe) {
  let angenommen = [];
  return (antwort, art, fuehreAus) => {
    if (werte.stripeGrenzen === "aus") return fuehreAus();
    const zeitMs = Date.now();
    angenommen = imFenster(angenommen, zeitMs);
    const { erlaubt, grund } = aufrufErlaubt({ bisher: angenommen, art, zeitMs });
    if (!erlaubt) {
      abgewieseneAufrufe.zaehle();
      return weiseAb(antwort, grund);
    }
    angenommen.push({ art, zeitMs });
    return fuehreAus();
  };
}

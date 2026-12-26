import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NICHT_UMGESETZT = 501;
const CPU_PROZENT = 5;
export const SETZEN_PFAD = "/ersatz/einstellungen";
export const WERTE_DER_LASTLAEUFE = Object.freeze({ fehlerquote: 0, rueckfrageAnteil: 10, gespraechMs: 50_000 });

const json = (wert, status = HTTP_OK) => new Response(JSON.stringify(wert), { status });

export const kenntDenWegNicht = () => json({ fehler: "vom Ersatz nicht umgesetzt" }, HTTP_NICHT_UMGESETZT);

export function baueErsatz({ vorher = {}, cpu = () => CPU_PROZENT, setzen, status = json } = {}) {
  const werte = { ...WERTE_DER_LASTLAEUFE, ...vorher };
  const aufrufe = [];
  const setze = ({ headers, body }) => {
    if (new Headers(headers).get("authorization") !== `Bearer ${ERSATZ_ZUGANG_TESTWERT}`) return json({ fehler: "Zugang fehlt oder ist falsch" }, HTTP_UNAUTHORIZED);
    return json(Object.assign(werte, JSON.parse(body)));
  };
  const wege = {
    [`POST ${SETZEN_PFAD}`]: setzen ?? setze,
    "GET /status": () => status({ cpu: cpu(), offeneAnfragen: 0, ...werte, commit: "", unbekanntePfade: [] }),
  };
  return {
    aufrufe,
    werte: () => ({ ...werte }),
    abfrage: async (adresse, optionen = {}) => {
      const weg = `${optionen.method ?? "GET"} ${new URL(adresse).pathname}`;
      aufrufe.push(weg);
      return (wege[weg] ?? kenntDenWegNicht)(optionen);
    },
  };
}

import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { COMMIT } from "./staging-zugaenge.js";

const HTTP_OK = 200;
const HTTP_UNGUELTIG = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NICHT_UMGESETZT = 501;
const CPU_PROZENT = 5;
export const SETZEN_PFAD = "/ersatz/einstellungen";
export const WERTE_DER_LASTLAEUFE = Object.freeze({ fehlerquote: 0, rueckfrageAnteil: 10, gespraechMs: 50_000, wartezeiten: "echt", stripeGrenzen: "aus" });
const FEHLERQUOTE_BEIM_AUFRAEUMEN = 5;
export const ersatzWerteDerArt = (art) => (art === "aufraeumen" ? { ...WERTE_DER_LASTLAEUFE, fehlerquote: FEHLERQUOTE_BEIM_AUFRAEUMEN } : WERTE_DER_LASTLAEUFE);

const json = (wert, status = HTTP_OK) => new Response(JSON.stringify(wert), { status });

export const kenntDenWegNicht = () => json({ fehler: "vom Ersatz nicht umgesetzt" }, HTTP_NICHT_UMGESETZT);

export function baueErsatz({ vorher = {}, cpu = () => CPU_PROZENT, setzen, status = json, commit = COMMIT } = {}) {
  const werte = { ...WERTE_DER_LASTLAEUFE, ...vorher };
  const aufrufe = [];
  const auflegebefehle = { gescheitert: 0 };
  const setze = ({ headers, body }) => {
    if (new Headers(headers).get("authorization") !== `Bearer ${ERSATZ_ZUGANG_TESTWERT}`) return json({ fehler: "Zugang fehlt oder ist falsch" }, HTTP_UNAUTHORIZED);
    const aenderungen = JSON.parse(body);
    if (Object.keys(aenderungen).length === 0) return json({ fehler: "erlaubt sind nur gueltige Werte" }, HTTP_UNGUELTIG);
    auflegebefehle.gescheitert = 0;
    return json(Object.assign(werte, aenderungen));
  };
  const wege = {
    [`POST ${SETZEN_PFAD}`]: setzen ?? setze,
    "GET /status": () => status({ cpu: cpu(), offeneAnfragen: 0, ...werte, gescheiterteAuflegebefehle: auflegebefehle.gescheitert, commit, unbekanntePfade: [], startkennung: "start-des-ersatzes", fehlerVonHermes: [] }),
  };
  return {
    aufrufe,
    werte: () => ({ ...werte }),
    lasseAuflegenScheitern: (anzahl) => {
      auflegebefehle.gescheitert += anzahl;
    },
    abfrage: async (adresse, optionen = {}) => {
      const weg = `${optionen.method ?? "GET"} ${new URL(adresse).pathname}`;
      aufrufe.push(weg);
      return (wege[weg] ?? kenntDenWegNicht)(optionen);
    },
  };
}

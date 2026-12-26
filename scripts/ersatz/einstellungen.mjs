import { availableParallelism } from "node:os";
import { env } from "node:process";

import { antworteJson, HTTP_OK, HTTP_UNGUELTIG, jsonVon, weg } from "./hilfe.mjs";

const STANDARD_FEHLERQUOTE = 2;
const STANDARD_RUECKFRAGE_ANTEIL = 0;
const STANDARD_GESPRAECH_MS = 50_000;
const STANDARD_WARTEZEIT_MS = 0;
const PROZENT_HOECHSTENS = 100;
export const GESPRAECH_HOECHSTENS_MS = 7_200_000;
const EINSTELLUNGEN_PFAD = "/ersatz/einstellungen";

const leerAlsFehlend = (wert) => (wert === "" ? undefined : wert);

export function liesEinstellungen() {
  return {
    PORT: env.PORT,
    RENDER_GIT_COMMIT: env.RENDER_GIT_COMMIT ?? "",
    HERMES_ADRESSE: env.HERMES_ADRESSE,
    ERSATZ_ZUGANG: env.ERSATZ_ZUGANG,
    ERSATZ_TELNYX_SCHLUESSEL: env.ERSATZ_TELNYX_SCHLUESSEL,
    ERSATZ_GESPRAECH_MS: leerAlsFehlend(env.ERSATZ_GESPRAECH_MS),
    ERSATZ_WARTEZEIT_MS_TELNYX: leerAlsFehlend(env.ERSATZ_WARTEZEIT_MS_TELNYX),
    ERSATZ_WARTEZEIT_MS_ELEVENLABS: leerAlsFehlend(env.ERSATZ_WARTEZEIT_MS_ELEVENLABS),
    ERSATZ_WARTEZEIT_MS_ANTHROPIC: leerAlsFehlend(env.ERSATZ_WARTEZEIT_MS_ANTHROPIC),
    ERSATZ_WARTEZEIT_MS_WORKOS: leerAlsFehlend(env.ERSATZ_WARTEZEIT_MS_WORKOS),
    ERSATZ_STRIPE_GEHEIMNIS: env.ERSATZ_STRIPE_GEHEIMNIS,
    STRIPE_STARTER_PRICE_ID: env.STRIPE_STARTER_PRICE_ID,
    STRIPE_BUSINESS_PRICE_ID: env.STRIPE_BUSINESS_PRICE_ID,
    ERSATZ_WARTEZEIT_MS_STRIPE: leerAlsFehlend(env.ERSATZ_WARTEZEIT_MS_STRIPE),
    ERSATZ_WARTEZEIT_MS_EXA: leerAlsFehlend(env.ERSATZ_WARTEZEIT_MS_EXA),
    ERSATZ_ADRESSE: leerAlsFehlend(env.ERSATZ_ADRESSE),
    ERSATZ_FEHLERQUOTE: leerAlsFehlend(env.ERSATZ_FEHLERQUOTE),
    ERSATZ_RUECKFRAGE_ANTEIL: leerAlsFehlend(env.ERSATZ_RUECKFRAGE_ANTEIL),
    RENDER_CPU_COUNT: env.RENDER_CPU_COUNT,
    ELEVENLABS_AGENT_ID: env.ELEVENLABS_AGENT_ID,
    ELEVENLABS_INIT_WEBHOOK_TOKEN: env.ELEVENLABS_INIT_WEBHOOK_TOKEN,
    ELEVENLABS_TOOL_TOKEN: env.ELEVENLABS_TOOL_TOKEN,
  };
}

const zahl = (wert, standard) => (wert === undefined ? standard : Number(wert));
const istProzent = (wert) => Number.isFinite(wert) && wert >= 0 && wert <= PROZENT_HOECHSTENS;
const istNichtNegativ = (wert) => Number.isFinite(wert) && wert >= 0;
const istGespraechsdauer = (wert) =>
  Number.isFinite(wert) && wert > 0 && wert <= GESPRAECH_HOECHSTENS_MS;

const REGELN = new Map([
  ["fehlerquote", istProzent],
  ["rueckfrageAnteil", istProzent],
  ["gespraechMs", istGespraechsdauer],
]);
const istGueltig = ([name, wert]) => REGELN.get(name)?.(wert) ?? false;

export const einstellbareWerte = (werte) =>
  Object.fromEntries([...REGELN.keys()].map((name) => [name, werte[name]]));

function wirksameCpuAnzahl(wert) {
  const anzahl = Number(wert);
  return Number.isFinite(anzahl) && anzahl > 0 ? anzahl : availableParallelism();
}

export function wirksameWerte(einstellungen) {
  return {
    cpuAnzahl: wirksameCpuAnzahl(einstellungen.RENDER_CPU_COUNT),
    fehlerquote: zahl(einstellungen.ERSATZ_FEHLERQUOTE, STANDARD_FEHLERQUOTE),
    rueckfrageAnteil: zahl(einstellungen.ERSATZ_RUECKFRAGE_ANTEIL, STANDARD_RUECKFRAGE_ANTEIL),
    gespraechMs: zahl(einstellungen.ERSATZ_GESPRAECH_MS, STANDARD_GESPRAECH_MS),
    wartezeitMs: {
      telnyx: zahl(einstellungen.ERSATZ_WARTEZEIT_MS_TELNYX, STANDARD_WARTEZEIT_MS),
      elevenlabs: zahl(einstellungen.ERSATZ_WARTEZEIT_MS_ELEVENLABS, STANDARD_WARTEZEIT_MS),
      anthropic: zahl(einstellungen.ERSATZ_WARTEZEIT_MS_ANTHROPIC, STANDARD_WARTEZEIT_MS),
      workos: zahl(einstellungen.ERSATZ_WARTEZEIT_MS_WORKOS, STANDARD_WARTEZEIT_MS),
      stripe: zahl(einstellungen.ERSATZ_WARTEZEIT_MS_STRIPE, STANDARD_WARTEZEIT_MS),
      exa: zahl(einstellungen.ERSATZ_WARTEZEIT_MS_EXA, STANDARD_WARTEZEIT_MS),
    },
  };
}

export function ungueltigeNamen(einstellungen) {
  const werte = wirksameWerte(einstellungen);
  const pruefungen = [
    ["ERSATZ_FEHLERQUOTE", istGueltig(["fehlerquote", werte.fehlerquote])],
    ["ERSATZ_RUECKFRAGE_ANTEIL", istGueltig(["rueckfrageAnteil", werte.rueckfrageAnteil])],
    ["ERSATZ_GESPRAECH_MS", istGueltig(["gespraechMs", werte.gespraechMs])],
    ["ERSATZ_WARTEZEIT_MS_TELNYX", istNichtNegativ(werte.wartezeitMs.telnyx)],
    ["ERSATZ_WARTEZEIT_MS_ELEVENLABS", istNichtNegativ(werte.wartezeitMs.elevenlabs)],
    ["ERSATZ_WARTEZEIT_MS_ANTHROPIC", istNichtNegativ(werte.wartezeitMs.anthropic)],
    ["ERSATZ_WARTEZEIT_MS_WORKOS", istNichtNegativ(werte.wartezeitMs.workos)],
    ["ERSATZ_WARTEZEIT_MS_STRIPE", istNichtNegativ(werte.wartezeitMs.stripe)],
    ["ERSATZ_WARTEZEIT_MS_EXA", istNichtNegativ(werte.wartezeitMs.exa)],
  ];
  return pruefungen.filter(([, gueltig]) => !gueltig).map(([name]) => name);
}

export function erzeugeEinstellungsWeg(werte) {
  return {
    name: "ersatz",
    zugang: () => "bearer",
    wege: [weg("POST", EINSTELLUNGEN_PFAD)],
    behandle({ roh, antwort }) {
      const aenderungen = Object.entries(jsonVon(roh));
      if (aenderungen.length === 0 || !aenderungen.every(istGueltig))
        return antworteJson(antwort, HTTP_UNGUELTIG, {
          fehler: `erlaubt sind nur gueltige Werte fuer ${[...REGELN.keys()].join(", ")}`,
        });
      Object.assign(werte, Object.fromEntries(aenderungen));
      return antworteJson(antwort, HTTP_OK, einstellbareWerte(werte));
    },
  };
}

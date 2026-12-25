import { availableParallelism } from "node:os";
import { env } from "node:process";

const STANDARD_FEHLERQUOTE = 2;
const STANDARD_RUECKFRAGE_ANTEIL = 0;
const STANDARD_WARTEZEIT_MS = 0;
const PROZENT_HOECHSTENS = 100;

const leerAlsFehlend = (wert) => (wert === "" ? undefined : wert);

export function liesEinstellungen() {
  return {
    PORT: env.PORT,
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

function wirksameCpuAnzahl(wert) {
  const anzahl = Number(wert);
  return Number.isFinite(anzahl) && anzahl > 0 ? anzahl : availableParallelism();
}

export function wirksameWerte(einstellungen) {
  return {
    cpuAnzahl: wirksameCpuAnzahl(einstellungen.RENDER_CPU_COUNT),
    fehlerquote: zahl(einstellungen.ERSATZ_FEHLERQUOTE, STANDARD_FEHLERQUOTE),
    rueckfrageAnteil: zahl(einstellungen.ERSATZ_RUECKFRAGE_ANTEIL, STANDARD_RUECKFRAGE_ANTEIL),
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
    ["ERSATZ_FEHLERQUOTE", istProzent(werte.fehlerquote)],
    ["ERSATZ_RUECKFRAGE_ANTEIL", istProzent(werte.rueckfrageAnteil)],
    ["ERSATZ_WARTEZEIT_MS_TELNYX", istNichtNegativ(werte.wartezeitMs.telnyx)],
    ["ERSATZ_WARTEZEIT_MS_ELEVENLABS", istNichtNegativ(werte.wartezeitMs.elevenlabs)],
    ["ERSATZ_WARTEZEIT_MS_ANTHROPIC", istNichtNegativ(werte.wartezeitMs.anthropic)],
    ["ERSATZ_WARTEZEIT_MS_WORKOS", istNichtNegativ(werte.wartezeitMs.workos)],
    ["ERSATZ_WARTEZEIT_MS_STRIPE", istNichtNegativ(werte.wartezeitMs.stripe)],
    ["ERSATZ_WARTEZEIT_MS_EXA", istNichtNegativ(werte.wartezeitMs.exa)],
  ];
  return pruefungen.filter(([, gueltig]) => !gueltig).map(([name]) => name);
}

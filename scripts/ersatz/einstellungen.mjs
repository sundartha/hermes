import { availableParallelism } from "node:os";
import { env } from "node:process";

import { antworteJson, HTTP_OK, HTTP_UNGUELTIG, jsonVon, weg } from "./hilfe.mjs";

const STARTWERTE = Object.freeze({
  fehlerquote: 0,
  rueckfrageAnteil: 0,
  gespraechMs: 50_000,
  wartezeiten: "aus",
  stripeGrenzen: "aus",
  mitschrift: "aus",
});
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
    ERSATZ_STRIPE_GEHEIMNIS: env.ERSATZ_STRIPE_GEHEIMNIS,
    STRIPE_STARTER_PRICE_ID: env.STRIPE_STARTER_PRICE_ID,
    STRIPE_PLUS_PRICE_ID: env.STRIPE_PLUS_PRICE_ID,
    STRIPE_BUSINESS_PRICE_ID: env.STRIPE_BUSINESS_PRICE_ID,
    ERSATZ_ADRESSE: leerAlsFehlend(env.ERSATZ_ADRESSE),
    RENDER_CPU_COUNT: env.RENDER_CPU_COUNT,
    ELEVENLABS_AGENT_ID: env.ELEVENLABS_AGENT_ID,
    ELEVENLABS_INIT_WEBHOOK_TOKEN: env.ELEVENLABS_INIT_WEBHOOK_TOKEN,
    ELEVENLABS_TOOL_TOKEN: env.ELEVENLABS_TOOL_TOKEN,
    ELEVENLABS_WEBHOOK_SECRET: env.ELEVENLABS_WEBHOOK_SECRET,
    TELNYX_SIP_TRUNK_CONNECTION_ID: env.TELNYX_SIP_TRUNK_CONNECTION_ID,
  };
}

const istProzent = (wert) => Number.isFinite(wert) && wert >= 0 && wert <= PROZENT_HOECHSTENS;
const istGespraechsdauer = (wert) =>
  Number.isFinite(wert) && wert > 0 && wert <= GESPRAECH_HOECHSTENS_MS;
const istEchtOderAus = (wert) => wert === "echt" || wert === "aus";
const istMitschrift = (wert) => wert === "an" || wert === "aus";

const REGELN = new Map([
  ["fehlerquote", istProzent],
  ["rueckfrageAnteil", istProzent],
  ["gespraechMs", istGespraechsdauer],
  ["wartezeiten", istEchtOderAus],
  ["stripeGrenzen", istEchtOderAus],
  ["mitschrift", istMitschrift],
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
    ...STARTWERTE,
  };
}

export function erzeugeEinstellungsWeg(werte, { verzoegerung, gescheitertesAuflegen, mitschrift }) {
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
      gescheitertesAuflegen.beginneVonVorn();
      if (aenderungen.some(([name]) => name === "wartezeiten")) verzoegerung.beginneVonVorn();
      if (werte.mitschrift === "aus") mitschrift.leere();
      return antworteJson(antwort, HTTP_OK, einstellbareWerte(werte));
    },
  };
}

import { randomBytes } from "node:crypto";

import { antworteJson, HOECHSTENS_KUNDEN, HTTP_NICHT_GEFUNDEN, HTTP_UNGUELTIG, HTTP_ZU_VIELE } from "./hilfe.mjs";

export const KENNUNG_BYTES = 9;
const MS_JE_SEKUNDE = 1000;

export const kennung = (vorsatz) => `${vorsatz}_${randomBytes(KENNUNG_BYTES).toString("hex")}`;
export const jetztS = () => Math.floor(Date.now() / MS_JE_SEKUNDE);
export const stempel = () => ({ created: jetztS(), livemode: false });
export const aufGebaut = (map) => (map.size >= HOECHSTENS_KUNDEN ? null : map);

export const unterfelder = (roh, vorsatz) => {
  const ergebnis = {};
  for (const [name, wert] of new URLSearchParams(roh)) if (name.startsWith(vorsatz)) ergebnis[name.slice(vorsatz.length).replace(/\]$/, "")] = wert;
  return ergebnis;
};

export const lehneAb = (antwort, message) => antworteJson(antwort, HTTP_UNGUELTIG, { error: { message } });
export const vollBeiStripe = (antwort, message) => antworteJson(antwort, HTTP_ZU_VIELE, { error: { message } });
export const fehltBeiStripe = (antwort) => antworteJson(antwort, HTTP_NICHT_GEFUNDEN, { error: { code: "resource_missing", message: "nicht gefunden" } });

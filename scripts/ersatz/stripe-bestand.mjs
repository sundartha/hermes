import { randomBytes } from "node:crypto";

import { antworteJson, HOECHSTENS_KUNDEN, HTTP_NICHT_GEFUNDEN, HTTP_OK, HTTP_UNGUELTIG, HTTP_ZU_VIELE } from "./hilfe.mjs";

export const KENNUNG_BYTES = 9;
export const WAEHRUNG = "eur";
const MS_JE_SEKUNDE = 1000;

export const ABRECHNUNGSART = Object.freeze({ type: "flexible" });
export const AUSSTELLER = Object.freeze({ issuer: { type: "self" } });

export const istGefuellt = (eintraege, passt) => Array.isArray(eintraege) && eintraege.length > 0 && eintraege.every(passt);
export const nenntPreis = (posten) => typeof posten?.price === "string";
export const kennung = (vorsatz) => `${vorsatz}_${randomBytes(KENNUNG_BYTES).toString("hex")}`;
export const jetztS = () => Math.floor(Date.now() / MS_JE_SEKUNDE);
export function plusMonate(zeitpunktS, monate) {
  const ziel = new Date(zeitpunktS * MS_JE_SEKUNDE);
  const tag = ziel.getUTCDate();
  ziel.setUTCMonth(ziel.getUTCMonth() + monate);
  if (ziel.getUTCDate() !== tag) ziel.setUTCDate(0);
  return ziel.getTime() / MS_JE_SEKUNDE;
}
export const stempel = () => ({ created: jetztS(), livemode: false });
export const aufGebaut = (map, neue = 1) => (map.size + neue > HOECHSTENS_KUNDEN ? null : map);
export const liste = (url, data) => ({ object: "list", has_more: false, url, data });

export const unterfelder = (roh, vorsatz) => {
  const ergebnis = {};
  for (const [name, wert] of new URLSearchParams(roh)) if (name.startsWith(vorsatz)) ergebnis[name.slice(vorsatz.length).replace(/\]$/, "")] = wert;
  return ergebnis;
};

export const lehneAb = (antwort, message) => antworteJson(antwort, HTTP_UNGUELTIG, { error: { message } });
export const vollBeiStripe = (antwort, message) => antworteJson(antwort, HTTP_ZU_VIELE, { error: { message } });
export const fehltBeiStripe = (antwort) => antworteJson(antwort, HTTP_NICHT_GEFUNDEN, { error: { code: "resource_missing", message: "nicht gefunden" } });

class FalschesExpand extends Error {}

function klappeAuf(verweise, wert, teile) {
  if (Array.isArray(wert)) return wert.map((eintrag) => klappeAuf(verweise, eintrag, teile));
  const [feld, ...rest] = teile;
  if (feld === undefined || wert === null || typeof wert !== "object") return wert;
  const inhalt = wert[feld];
  const istVerweis = typeof inhalt === "string";
  if (inhalt === undefined || (istVerweis && !verweise[feld])) throw new FalschesExpand(`This property cannot be expanded (${feld}).`);
  return { ...wert, [feld]: klappeAuf(verweise, istVerweis ? (verweise[feld].get(inhalt) ?? inhalt) : inhalt, rest) };
}

export function zeigeAufgeklappt(antwort, { verweise, abfrage, objekt }) {
  try {
    const pfade = abfrage.getAll("expand[]").map((pfad) => pfad.split("."));
    return antworteJson(antwort, HTTP_OK, pfade.reduce((stand, teile) => klappeAuf(verweise, stand, teile), objekt));
  } catch (fehler) {
    if (fehler instanceof FalschesExpand) return lehneAb(antwort, fehler.message);
    throw fehler;
  }
}

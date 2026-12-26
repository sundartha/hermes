import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

import { fahreEchtenLastlaufSchritt } from "./lasttest-lauf-welt.js";

const RUNDUNG_MS = 1;
const MINUTE_MS = 60_000;
export const STUNDE_MS = 60 * MINUTE_MS;
export const TAG_MS = 24 * STUNDE_MS;
export const um = (uhrzeit) => Date.parse(`2027-01-15T${uhrzeit}Z`);
const KURZ = { beginnMs: um("04:30:05"), dauerMs: 5 * MINUTE_MS };
const LAST = { beginnMs: um("06:00:05"), dauerMs: 15 * MINUTE_MS };
export const IM_KURZ = um("04:32:00");
export const IM_LAST = um("06:05:00");
export const WEICHT_AB = "weicht ab";
export const ZU_WENIGE = "zu wenige Messungen";
export const zur = (umMs, ...gruppen) => gruppen.map(([anzahl, ms]) => ({ umMs, anzahl, ms }));

async function miss(art, uhr) {
  const aufraeumen = [];
  try {
    const lauf = await fahreEchtenLastlaufSchritt({ after: (raeumeAuf) => aufraeumen.push(raeumeAuf) }, art, { uhr });
    assert.equal(lauf.status, 0, lauf.ausgabe);
    return { hochgeladen: { [basename(lauf.ergebnisDatei)]: readFileSync(lauf.ergebnisDatei, "utf8") } };
  } finally {
    for (const raeumeAuf of aufraeumen) raeumeAuf();
  }
}

export async function missKurzUndLast() {
  const [kurz, last] = await Promise.all([miss("kurz", KURZ), miss("last", LAST)]);
  return { kurz, last };
}

function zeigtMs(zelle, soll, was) {
  if (typeof soll === "string") return assert.ok(zelle?.includes(soll), `${was} ist ${soll}, da steht „${zelle}“`);
  const [, zahl] = /(\d+(?:[.,]\d+)?) ms/.exec(zelle ?? "") ?? [];
  return assert.ok(Math.abs(Number(zahl?.replace(",", ".")) - soll) <= RUNDUNG_MS, `${was} ist ${soll} ms, da steht „${zelle}“`);
}

export function zeigtWerte(zeile, { test: imTestlauf, produktion }) {
  for (const [seite, werte] of Object.entries({ test: imTestlauf, produktion })) {
    if (werte === undefined) continue;
    zeigtMs(zeile[seite].durchschnitt, werte[0], `Durchschnitt, ${seite}, in „${zeile.text}“`);
    zeigtMs(zeile[seite].p95, werte[1], `p95, ${seite}, in „${zeile.text}“`);
  }
}

export const zeigtKeineZahl = ({ durchschnitt, p95 }) => assert.doesNotMatch(`${durchschnitt} ${p95.replace("p95", "")}`, /\d/, "ein fehlender Wert ist nie 0 ms");

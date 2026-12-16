import assert from "node:assert/strict";

import * as bausteine from "../../tools/bausteine.mjs";
import { echteKarte } from "./bausteinkarte.js";

const karte = bausteine.karteAus(echteKarte());

export function alsModule(kanten) {
  const nachQuelle = new Map();
  for (const { von, nach } of kanten) {
    if (!nachQuelle.has(von)) nachQuelle.set(von, []);
    nachQuelle.get(von).push({ resolved: nach });
  }
  return [...nachQuelle].map(([source, dependencies]) => ({ source, dependencies }));
}

export function kartenPruefungAusModulen(modules, dateien = []) {
  assert.equal(typeof bausteine.innereienImporte, "function", "tools/bausteine.mjs muss innereienImporte exportieren");
  const ergebnis = bausteine.bausteinPruefung(karte, { dateien, importe: bausteine.srcImporte(modules), innereienImporte: bausteine.innereienImporte(modules) });
  assert.ok(Array.isArray(ergebnis.innereien), "die Karten-Prüfung muss die Befundart innereien liefern");
  return ergebnis;
}

export function kartenPruefung(kanten) {
  return kartenPruefungAusModulen(alsModule(kanten));
}

export function innereienBefunde(von, nach) {
  return kartenPruefung([{ von, nach }]).innereien.filter((befund) => befund.startsWith(`${von} → ${nach}: `));
}

export function neueBefunde(kanten) {
  const ohne = kartenPruefung([]);
  const mit = kartenPruefung(kanten);
  return Object.entries(mit).flatMap(([art, liste]) => (Array.isArray(liste) ? liste.filter((befund) => !ohne[art].includes(befund)).map((befund) => `${art}: ${befund}`) : []));
}

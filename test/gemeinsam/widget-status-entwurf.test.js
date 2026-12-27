import assert from "node:assert/strict";
import { test } from "node:test";

import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { LAUFENDE_ANIMATIONEN, OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const STATUS = (await ausgelieferteWidgets())["agent-status"];
const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };

const ANGABEN = { owner: "Antonio", number: "+49 211 5550142", callsThisMonth: 19, permissions: "Shares no data" };
const mitNutzung = (planUsagePercent) => ({ structuredContent: { ...ANGABEN, planUsagePercent } });
const karte = (werkzeugergebnis, bewegung = "reduce", nachrichten = []) => ({ html: STATUS, breite: 420, bewegung, werkzeugergebnis, nachrichten });

const BALKEN = `(doc) => {
  const stil = (wahl) => doc.defaultView.getComputedStyle(doc.querySelector(wahl));
  const kasten = (wahl) => doc.querySelector(wahl).getBoundingClientRect();
  const linie = kasten(".balken .linie");
  const kreis = kasten(".balken .knob");
  const anteil = (px) => Math.round((px / linie.width) * 100);
  return {
    fuellung: anteil(kasten(".balken .fill").width),
    kreis: stil(".balken .knob").visibility === "hidden" ? null : anteil(kreis.left + kreis.width / 2 - linie.left),
    satz: stil(".nutzung .satz").display !== "none",
    prozentzeichen: stil(".nutzung .proz").display !== "none",
  };
}`;

const beiProzent = (prozent) => ({ fuellung: prozent, kreis: prozent, satz: true, prozentzeichen: true });
const OHNE_WERT = { fuellung: 0, kreis: null, satz: false, prozentzeichen: false };

const NUTZUNG = [
  ["0 %", mitNutzung(0), beiProzent(0)],
  ["38 %", mitNutzung(38), beiProzent(38)],
  ["100 %", mitNutzung(100), beiProzent(100)],
  ["137 % bleiben am Ende der Linie", mitNutzung(137), beiProzent(100)],
  ["unter 0 gilt als kein Wert", mitNutzung(-5), OHNE_WERT],
  ["kein Wert im Ergebnis", { structuredContent: ANGABEN }, OHNE_WERT],
  ["noch kein Ergebnis", null, OHNE_WERT],
];

test("Statuskarte: kommt ein neuer Nutzungswert, folgt der Balken", OPTIONS, async () => {
  const neuerWert = { method: "ui/notifications/tool-result", params: mitNutzung(42) };
  assert.deepEqual(await zeigeKarten(chrome, [karte(mitNutzung(80), "reduce", [neuerWert])], BALKEN), [beiProzent(42)]);
});

test("Statuskarte: der Balken zeigt die Monatsnutzung und bleibt in seinen Grenzen, ohne Wert fehlen Satz, Prozentzeichen und Kreis", OPTIONS, async () => {
  const gemessen = await zeigeKarten(chrome, NUTZUNG.map(([, ergebnis]) => karte(ergebnis)), BALKEN);
  const erwartet = Object.fromEntries(NUTZUNG.map(([name, , balken]) => [name, balken]));
  assert.deepEqual(Object.fromEntries(NUTZUNG.map(([name], i) => [name, gemessen[i]])), erwartet);
});

test("Statuskarte: Inhaber, Nummer, Anrufe und Berechtigungen stehen in dieser Reihenfolge, vor dem Ergebnis je ein Strich", OPTIONS, async () => {
  const angaben = `(doc) => [...doc.querySelectorAll(".angaben dd")].map((feld) => feld.innerText.trim())`;
  const [mitErgebnis, ohneErgebnis] = await zeigeKarten(chrome, [karte(mitNutzung(38)), karte(null)], angaben);
  assert.deepEqual(mitErgebnis, ["Antonio", "+49 211 5550142", "19 this month", "Shares no data"]);
  assert.deepEqual(ohneErgebnis, ["—", "—", "—", "—"]);
});

test("Statuskarte: wer reduzierte Bewegung eingestellt hat, sieht keine Animation", OPTIONS, async () => {
  const faelle = ["no-preference", "reduce"].map((bewegung) => karte(mitNutzung(38), bewegung));
  const [normal, reduziert] = await zeigeKarten(chrome, faelle, LAUFENDE_ANIMATIONEN);
  assert.ok(normal.length > 0, "ohne die Einstellung bewegt sich die Karte, sonst misst dieser Fall nichts");
  assert.deepEqual(reduziert, []);
});

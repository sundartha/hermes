import assert from "node:assert/strict";
import { test } from "node:test";

import { alleBefunde, ausgeliefert, messe, mitBruch, REGELN } from "./widget-designregeln.mjs";
import { findChrome } from "./widget-im-rahmen.js";

const chrome = findChrome();
const OPTIONS = { timeout: 300000 };

const ROTPROBEN = [
  { regel: "Höhe", zustand: "liste-leer", thema: "hell", breite: "schmal", bruch: ".w{min-height:900px;max-height:none}" },
  { regel: "Fremdfläche", zustand: "liste-leer", thema: "hell", breite: "schmal", bruch: "body{padding:6px;background:#ffffff}" },
  { regel: "Farben", zustand: "liste-leer", thema: "hell", breite: "schmal", bruch: ".w h1{color:#ff0000}" },
  { regel: "Abstände", zustand: "liste-leer", thema: "hell", breite: "schmal", bruch: ".w h1{margin-top:7px}" },
  { regel: "Überlauf", zustand: "liste-viele", thema: "hell", breite: "schmal", bruch: '.liste .cell[data-field="counterparty"]{white-space:nowrap;overflow-wrap:normal}' },
];

test("Jede Regel hat genau eine Rotprobe", () => {
  assert.deepEqual(ROTPROBEN.map((probe) => probe.regel).sort(), Object.keys(REGELN).sort());
});

for (const { regel, zustand, thema, breite, bruch } of ROTPROBEN) {
  test(`Rotprobe ${regel}: ${bruch} in ${zustand}, ${thema}, ${breite} meldet nur Regel ${regel}`, OPTIONS, async () => {
    assert.ok(chrome, "kein Chromium gefunden (CHROME_BIN setzen): die Rotproben laufen nie ohne Browser");
    const ungebrochen = alleBefunde(await messe(chrome, { zustand, thema, breite }));
    const leer = Object.fromEntries(Object.keys(REGELN).map((name) => [name, []]));
    assert.deepEqual(ungebrochen, leer, `${zustand}, ${thema}, ${breite}: die ungebrochene Fassung soll alle fünf Regeln erfüllen`);
    const html = mitBruch(await ausgeliefert(zustand), bruch);
    const gebrochen = alleBefunde(await messe(chrome, { zustand, thema, breite, html }));
    assert.ok(gebrochen[regel].length > 0, `der Bruch ${bruch} soll in Regel ${regel} mindestens einen Befund melden`);
    const andere = Object.fromEntries(Object.entries(gebrochen).filter(([name]) => name !== regel));
    const andereLeer = Object.fromEntries(Object.keys(andere).map((name) => [name, []]));
    assert.deepEqual(andere, andereLeer, `der Bruch ${bruch} soll nur Regel ${regel} melden, nicht die anderen vier`);
  });
}

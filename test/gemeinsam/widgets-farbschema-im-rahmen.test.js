import { test } from "node:test";
import assert from "node:assert/strict";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { befundeImRahmen, findChrome, renderInFrame } from "./widget-im-rahmen.js";

const WIDGET_IDS = ["agent-status", "my-number", "calls", "call"];
const CHAT_FRAME = 735;
const SKIP = findChrome() ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const chrome = findChrome();
const OPTIONS = { skip: SKIP, timeout: 120000 };

const GASTSEITEN = [
  { name: "dunkler Chat (color-scheme dark, theme dark)", colorScheme: "dark", theme: "dark" },
  { name: "heller Chat (color-scheme light, theme light)", colorScheme: "light", theme: "light" },
  { name: "Gastgeber ohne Farbschema und ohne theme" },
];
const VORLIEBEN = [
  { name: "hell eingestelltem Gerät", prefersColorScheme: "light" },
  { name: "dunkel eingestelltem Gerät", prefersColorScheme: "dark" },
];

for (const gastseite of GASTSEITEN) {
  for (const vorliebe of VORLIEBEN) {
    test(`${gastseite.name} auf ${vorliebe.name}: Karte füllt den 735-px-Rahmen, außerhalb nur der Gastgrund`, OPTIONS, async () => {
      const widgets = await ausgelieferteWidgets();
      assert.deepEqual(Object.keys(widgets).sort(), [...WIDGET_IDS].sort());
      const frame = { width: CHAT_FRAME, colorScheme: gastseite.colorScheme, theme: gastseite.theme, prefersColorScheme: vorliebe.prefersColorScheme };
      const befunde = [];
      for (const id of WIDGET_IDS) {
        const shot = await renderInFrame(chrome, widgets[id], frame);
        for (const befund of befundeImRahmen(shot, CHAT_FRAME)) befunde.push(`${id}: ${befund}`);
      }
      assert.deepEqual(befunde, [], "Rahmen durchsichtig und voll gefüllt: Ecken zeigen den Gastgrund, Karte bis zum rechten Rand");
    });
  }
}

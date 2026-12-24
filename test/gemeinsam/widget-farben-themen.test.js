import assert from "node:assert/strict";
import { test } from "node:test";

import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { farbtokensJeKarte, OHNE_CHROMIUM } from "./widget-schmal-messen.mjs";

const WIDGETS = await ausgelieferteWidgets();
const WIDGET_IDS = ["agent-status", "my-number", "calls", "call"];
const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const AA = 4.5;
const STIL = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
const VAR = /var\(\s*(--[\w-]+)\s*\)/g;
const REGEL = /([^{}]+)\{([^{}]*)\}/g;
const TEXTFARBE = /(?<![\w-])color\s*:\s*([^;}]+)/;
const HINTERGRUND = /(?<![\w-])background\s*:\s*([^;}]+)/;
const HEX = /#([0-9a-fA-F]{6})(?![0-9a-zA-Z])/;
const RGB = /rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([\d.]+)\s*)?\)/;
const THEMEN = ["nacht", "stein"];
const HOST_SCHEMA = { nacht: "dark", stein: "light" };
const VORLAGE = {
  nacht: { "--bg": "#15130f", "--fg": "#f2ece3", "--fg2": "#b9af9f", "--line2": "#746b5e", "--accent": "#c8a673" },
  stein: { "--bg": "#e8e0d4", "--fg": "#1e1b17", "--fg2": "#4a433b", "--line2": "#8c8273", "--accent": "#76592f" },
};
const KARTEN = Object.fromEntries(WIDGET_IDS.map((id) => [id, WIDGETS[id]]));
const gemessen = new Map();

function tokens(thema) {
  if (!gemessen.has(thema)) gemessen.set(thema, farbtokensJeKarte(chrome, KARTEN, HOST_SCHEMA[thema]));
  return gemessen.get(thema);
}

function stile(html) {
  return [...html.matchAll(STIL)].map((m) => m[1]).join("\n");
}

function aufloesen(wert, props) {
  const neu = wert.replace(VAR, (_, name) => props.get(name) ?? "");
  return neu === wert ? neu : aufloesen(neu, props);
}

function farbe(wert) {
  const hex = HEX.exec(wert);
  if (hex) return { rgb: [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)), alpha: 1 };
  const fn = RGB.exec(wert);
  if (fn) return { rgb: [fn[1], fn[2], fn[3]].map(Number), alpha: Number(fn[4] ?? 1) };
  return null;
}

function luminanz(rgb) {
  const [r, g, b] = rgb.map((k) => {
    const s = k / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function kontrast(a, b) {
  const [hell, dunkel] = [luminanz(a), luminanz(b)].sort((x, y) => y - x);
  return (hell + 0.05) / (dunkel + 0.05);
}

function mischen(vorn, alpha, hinten) {
  return vorn.map((k, i) => k * alpha + hinten[i] * (1 - alpha));
}

function gruende(props) {
  const bg = farbe(aufloesen("var(--bg)", props)).rgb;
  const glas = farbe(aufloesen("var(--glass)", props));
  return [bg, mischen(glas.rgb, glas.alpha, bg)];
}

function textmessungen(css, props) {
  const grundflaechen = gruende(props);
  return [...css.matchAll(REGEL)].flatMap(([, selektor, inhalt]) => {
    const text = TEXTFARBE.exec(inhalt);
    if (!text || !/var\(--(fg2?|bg)\)/.test(text[1])) return [];
    const eigen = HINTERGRUND.exec(inhalt);
    const eigenerGrund = eigen ? farbe(aufloesen(eigen[1].trim(), props)) : null;
    const gruendeDieserRegel = eigenerGrund && eigenerGrund.alpha === 1 ? [eigenerGrund.rgb] : grundflaechen;
    const vorn = farbe(aufloesen(text[1].trim(), props));
    return gruendeDieserRegel.map((grund) => ({ selektor: selektor.trim(), wert: text[1].trim(), vorn, grund }));
  });
}

for (const thema of THEMEN) {
  test("Thema " + thema + ": Grund, Text, zweiter Text, Linie und Akzent der Karte sind die Werte der Designvorlage", OPTIONS, async () => {
    const jeKarte = await tokens(thema);
    for (const id of WIDGET_IDS) {
      const props = jeKarte[id];
      const werte = Object.fromEntries(Object.keys(VORLAGE[thema]).map((name) => [name, props.get(name)]));
      assert.deepEqual(werte, VORLAGE[thema], id + ": Farbwerte im Thema " + thema);
    }
  });

  test("Thema " + thema + ": jede Textfarbe erreicht auf dem Grund der Karte und auf Glas mindestens 4,5:1", OPTIONS, async () => {
    const jeKarte = await tokens(thema);
    for (const id of WIDGET_IDS) {
      const messungen = textmessungen(stile(WIDGETS[id]), jeKarte[id]);
      assert.ok(messungen.length >= 4, id + ": zu wenige Textfarben (" + messungen.length + ")");
      for (const m of messungen) {
        const wert = kontrast(mischen(m.vorn.rgb, m.vorn.alpha, m.grund), m.grund);
        assert.ok(wert >= AA, id + " " + thema + " " + m.selektor + " " + m.wert + " nur " + wert.toFixed(2) + ":1");
      }
    }
  });
}

test("Thema stein: die Variablen unterscheiden sich von Nacht in Grund, Text und Akzent", OPTIONS, async () => {
  const [nachtJeKarte, steinJeKarte] = [await tokens("nacht"), await tokens("stein")];
  for (const id of WIDGET_IDS) {
    for (const name of ["--bg", "--fg", "--fg2", "--accent"]) {
      assert.notEqual(steinJeKarte[id].get(name), nachtJeKarte[id].get(name), id + ": " + name + " gleich in beiden Themen");
    }
  }
});

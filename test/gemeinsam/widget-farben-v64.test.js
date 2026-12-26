import { test } from "node:test";
import assert from "node:assert/strict";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { farbtokensJeKarte, OHNE_CHROMIUM } from "./widget-schmal-messen.mjs";

const WIDGETS = await ausgelieferteWidgets();
const WIDGET_IDS = ["agent-status", "my-number", "calls", "call"];
const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const KARTEN = Object.fromEntries(WIDGET_IDS.map((id) => [id, WIDGETS[id]]));

const AA = 4.5;
const STEIN_BLOCK = /@media\s*\(prefers-color-scheme\s*:\s*light\)\s*\{/;

const HEX = /(?:#|%23)([0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![0-9a-zA-Z])/g;
const RGB_FUNKTION = /rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([\d.]+)\s*)?\)/g;
const STIL = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
const EIGENSCHAFT = /(--[\w-]+)\s*:\s*([^;{}]+);/g;
const VAR = /var\(\s*(--[\w-]+)\s*\)/g;
const TEXTFARBE = /(?<![\w-])color\s*:\s*([^;}]+)/g;

function hexZuRgb(hex) {
  const voll = hex.length === 3 ? [...hex].map((z) => z + z).join("") : hex;
  return [0, 2, 4].map((i) => parseInt(voll.slice(i, i + 2), 16));
}

function stile(html) {
  return [...html.matchAll(STIL)].map((m) => m[1]).join("\n");
}

function ohneSteinBlock(css) {
  const m = STEIN_BLOCK.exec(css);
  if (!m) return css;
  let tiefe = 1;
  let i = m.index + m[0].length;
  while (tiefe > 0 && i < css.length) {
    if (css[i] === "{") tiefe += 1;
    if (css[i] === "}") tiefe -= 1;
    i += 1;
  }
  return ohneSteinBlock(css.slice(0, m.index) + css.slice(i));
}

function eigenschaften(css) {
  return new Map([...css.matchAll(EIGENSCHAFT)].map((m) => [m[1], m[2].trim()]));
}

function aufloesen(wert, props, tiefe = 0) {
  if (tiefe > 10) return wert;
  const neu = wert.replace(VAR, (_, name) => props.get(name) ?? "");
  return neu === wert ? neu : aufloesen(neu, props, tiefe + 1);
}

function regel(css, selektor) {
  const start = css.indexOf(selektor + "{");
  assert.notEqual(start, -1, "Regel " + selektor + " fehlt");
  return css.slice(start + selektor.length + 1, css.indexOf("}", start));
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

function hellsteKartenstelle(css, props) {
  const grund = aufloesen(regel(css, ".card").match(/background:([^;]+);/)[1], props);
  const flaechen = [...grund.matchAll(HEX)].map((m) => hexZuRgb(m[1]));
  const hellste = flaechen.sort((a, b) => luminanz(b) - luminanz(a))[0];
  return [...grund.matchAll(RGB_FUNKTION)]
    .map((m) => ({ rgb: [m[1], m[2], m[3]].map(Number), alpha: Number(m[4] ?? 1) }))
    .reduce((unten, schicht) => mischen(schicht.rgb, schicht.alpha, unten), hellste);
}

const REGEL_BLOCK = /([^{}]+)\{([^{}]*)\}/g;
const HINTERGRUND = /(?<![\w-])background\s*:\s*([^;}]+)/;

function farbwerte(wert) {
  const hex = [...wert.matchAll(HEX)].map((m) => ({ wert, rgb: hexZuRgb(m[1]), alpha: 1 }));
  const fn = [...wert.matchAll(RGB_FUNKTION)].map((m) => ({ wert, rgb: [m[1], m[2], m[3]].map(Number), alpha: Number(m[4] ?? 1) }));
  return [...hex, ...fn];
}

function textfarben(css, props, kartenstelle) {
  return [...css.matchAll(REGEL_BLOCK)].flatMap(([, , inhalt]) => {
    const eigener = HINTERGRUND.exec(inhalt);
    const flaechen = eigener ? farbwerte(aufloesen(eigener[1].trim(), props)) : [];
    const grund = flaechen.length === 1 && flaechen[0].alpha === 1 ? flaechen[0].rgb : kartenstelle;
    return [...inhalt.matchAll(TEXTFARBE)].flatMap((m) =>
      farbwerte(aufloesen(m[1].trim(), props)).map((f) => ({ ...f, grund })),
    );
  });
}

test("v64: jede Textfarbe erreicht auf der hellsten Kartenstelle mindestens 4,5:1", OPTIONS, async () => {
  const nacht = await farbtokensJeKarte(chrome, KARTEN, "dark");
  for (const id of WIDGET_IDS) {
    const css = ohneSteinBlock(stile(WIDGETS[id]));
    const props = new Map([...eigenschaften(css), ...nacht[id]]);
    const grund = hellsteKartenstelle(css, props);
    const farben = textfarben(css, props, grund);
    assert.ok(farben.length > 3, id + ": keine Textfarben gefunden");
    for (const f of farben) {
      const wert = kontrast(mischen(f.rgb, f.alpha, f.grund), f.grund);
      assert.ok(wert >= AA, id + ": " + f.wert + " nur " + wert.toFixed(2) + ":1");
    }
  }
});

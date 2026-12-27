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
const EIGENSCHAFT = /(--[\w-]+)\s*:\s*([^;{}]+);/g;
const KARTENGRUND = /\.card\{[^}]*?background:([^;]+);/;
const NUR_AUF_DUNKEL = /var\(--color-(?:white|on-night-\d)\)/;
const HINTERGRUND = /(?<![\w-])background\s*:\s*([^;}]+)/;
const HEX = /#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![0-9a-zA-Z])/;
const RGB = /rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([\d.]+)\s*)?\)/;
const THEMEN = ["nacht", "stein"];
const HOST_SCHEMA = { nacht: "dark", stein: "light" };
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
  if (hex) {
    const voll = hex[1].length === 3 ? [...hex[1]].map((z) => z + z).join("") : hex[1];
    return { rgb: [0, 2, 4].map((i) => parseInt(voll.slice(i, i + 2), 16)), alpha: 1 };
  }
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

function alleFarben(wert) {
  return [...wert.matchAll(new RegExp(`${HEX.source}|${RGB.source}`, "g"))].map(([treffer]) => farbe(treffer));
}

function hellsteKartenstelle(css, props) {
  const farben = alleFarben(aufloesen(KARTENGRUND.exec(css)[1], props));
  const [hellste] = farben.filter((f) => f.alpha === 1).sort((a, b) => luminanz(b.rgb) - luminanz(a.rgb));
  return farben.filter((f) => f.alpha < 1).reduce((unten, schicht) => mischen(schicht.rgb, schicht.alpha, unten), hellste.rgb);
}

function gruende(css, props, thema) {
  const bg = farbe(aufloesen("var(--bg)", props)).rgb;
  const glas = farbe(aufloesen("var(--glass)", props));
  const flaechen = [bg, mischen(glas.rgb, glas.alpha, bg)];
  return thema === "nacht" ? [...flaechen, hellsteKartenstelle(css, props)] : flaechen;
}

function textmessungen(css, tokensDerKarte, thema) {
  const props = new Map([...[...css.matchAll(EIGENSCHAFT)].map((m) => [m[1], m[2].trim()]), ...tokensDerKarte]);
  const grundflaechen = gruende(css, props, thema);
  return [...css.matchAll(REGEL)].flatMap(([, selektor, inhalt]) => {
    const text = TEXTFARBE.exec(inhalt);
    if (!text || (thema === "stein" && NUR_AUF_DUNKEL.test(text[1]))) return [];
    const eigen = HINTERGRUND.exec(inhalt);
    const eigenerGrund = eigen ? farbe(aufloesen(eigen[1].trim(), props)) : null;
    const gruendeDieserRegel = eigenerGrund && eigenerGrund.alpha === 1 ? [eigenerGrund.rgb] : grundflaechen;
    const vorn = farbe(aufloesen(text[1].trim(), props));
    assert.ok(vorn, `${selektor.trim()}: Textfarbe ${text[1].trim()} ist nicht lesbar`);
    return gruendeDieserRegel.map((grund) => ({ selektor: selektor.trim(), wert: text[1].trim(), vorn, grund }));
  });
}

for (const thema of THEMEN) {
  test("Thema " + thema + ": jede Textfarbe erreicht auf dem Grund der Karte und auf Glas mindestens 4,5:1", OPTIONS, async () => {
    const jeKarte = await tokens(thema);
    for (const id of WIDGET_IDS) {
      const messungen = textmessungen(stile(WIDGETS[id]), jeKarte[id], thema);
      assert.ok(messungen.length >= 4, id + ": zu wenige Textfarben (" + messungen.length + ")");
      for (const m of messungen) {
        const wert = kontrast(mischen(m.vorn.rgb, m.vorn.alpha, m.grund), m.grund);
        assert.ok(wert >= AA, id + " " + thema + " " + m.selektor + " " + m.wert + " nur " + wert.toFixed(2) + ":1");
      }
    }
  });
}

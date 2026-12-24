import assert from "node:assert/strict";
import { test } from "node:test";

import { STATUS_VIEW } from "../../src/ui/widgets/call/ansichten.ts";
import { FAILURE_REASON_LABELS } from "../../src/ui/widgets/call/konstanten.ts";
import { ausgelieferteWidgets } from "../gemeinsam/ausgelieferte-widgets.js";
import { findChrome } from "../gemeinsam/widget-im-rahmen.js";
import { farbtokensJeKarte, OHNE_CHROMIUM } from "../gemeinsam/widget-schmal-messen.mjs";

const ANRUF = (await ausgelieferteWidgets()).call;
const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const LESBAR = 4.5;
const HOST_SCHEMA = { hell: "light", dunkel: "dark" };

function leuchtdichte(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function kontrast(a, b) {
  const [hell, dunkel] = [leuchtdichte(a), leuchtdichte(b)].sort((x, y) => y - x);
  return (hell + 0.05) / (dunkel + 0.05);
}

async function thema(name) {
  const { call } = await farbtokensJeKarte(chrome, { call: ANRUF }, HOST_SCHEMA[name]);
  return Object.fromEntries(call);
}

async function pruefeEndzustand(name) {
  const v = await thema(name);
  assert.ok(v["--bg"] && v["--fg"] && v["--fg2"], "Hintergrund und beide Textfarben sind aufgelöst");
  assert.ok(kontrast(v["--fg"], v["--bg"]) >= LESBAR, `Phasentext und Grundwert (--fg) im ${name}en Thema lesbar`);
  assert.ok(kontrast(v["--fg2"], v["--bg"]) >= LESBAR, `Beschriftung Reason (--fg2) im ${name}en Thema lesbar`);
}

test("widget-endzustand: Texte des nicht angenommenen Anrufs stehen im Widget", () => {
  assert.equal(STATUS_VIEW.failed.hudPhase, "Nobody picked up.", "Phasentext des nicht angenommenen Anrufs");
  assert.equal(FAILURE_REASON_LABELS["no-answer"], "No answer", "Fehlergrund no-answer heißt No answer");
});

test("widget-endzustand: dunkles Thema, Phasentext und Grund haben mindestens 4.5:1 gegen den Hintergrund", OPTIONS, async () => {
  await pruefeEndzustand("dunkel");
});

test("widget-endzustand: helles Thema, Phasentext und Grund haben mindestens 4.5:1 gegen den Hintergrund", OPTIONS, async () => {
  await pruefeEndzustand("hell");
});

test("widget-endzustand: Kontrastrechnung trennt lesbar von unlesbar", () => {
  assert.ok(kontrast("#000000", "#ffffff") > 20.9 && kontrast("#000000", "#ffffff") < 21.1);
  assert.ok(kontrast("#777777", "#808080") < LESBAR);
});

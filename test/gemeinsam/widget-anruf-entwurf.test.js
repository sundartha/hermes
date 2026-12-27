import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufkarteOhneBrowser } from "../helpers/anrufkarte-ohne-browser.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const ANRUF = (await ausgelieferteWidgets()).call;
const SKRIPT = kartenSkript(ANRUF);
const chrome = findChrome();
const IM_BROWSER = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };

test("widget-anruf Zustände: die Karte trägt je Status die Klasse ph-dial, ph-live, ph-done, ph-fail oder ph-cancel", () => {
  const neueKarte = () => {
    const { melde, hole } = anrufkarteOhneBrowser(SKRIPT);
    return { melde, klasse: () => hole(".w").className };
  };
  assert.equal(neueKarte().klasse(), "w ph-dial");
  const erwartet = { in_progress: "w ph-live", completed: "w ph-done", failed: "w ph-fail", cancelled: "w ph-cancel", dialing: "w ph-dial" };
  for (const [status, name] of Object.entries(erwartet)) {
    const karte = neueKarte();
    karte.melde(status);
    assert.equal(karte.klasse(), name, status);
  }
  const imGespraech = neueKarte();
  imGespraech.melde("in_progress");
  imGespraech.melde("unbekannt");
  assert.equal(imGespraech.klasse(), "w ph-live");
});

const LAUFZEIT = `(doc) => {
  for (const lauf of doc.getAnimations()) if (Number.isFinite(lauf.effect.getComputedTiming().endTime)) lauf.finish();
  const zeit = doc.querySelector("[data-duration-display]");
  const { left, right, top, bottom } = zeit.getBoundingClientRect();
  const zuSehen = (x) => doc.elementFromPoint(x, (top + bottom) / 2) === zeit;
  return { text: zeit.textContent, anfang: zuSehen(left + 1), ende: zuSehen(right - 1) };
}`;

test("Die Laufzeit ist im Gespräch und danach ganz zu sehen, nichts ist abgeschnitten", IM_BROWSER, async () => {
  const angaben = [
    { status: "in_progress", answered_at: "2026-12-24T10:00:00.000Z", server_time: "2026-12-24T10:12:00.000Z" },
    { status: "completed", duration_s: 754 },
  ];
  const faelle = angaben.map((anruf) => ({ html: ANRUF, breite: 420, werkzeugergebnis: { structuredContent: { call_id: "c1", ...anruf } } }));
  const [imGespraech, danach] = await zeigeKarten(chrome, faelle, LAUFZEIT);
  assert.match(imGespraech.text, /^12:\d\d$/);
  assert.equal(danach.text, "12:34");
  for (const { anfang, ende } of [imGespraech, danach]) assert.deepEqual({ anfang, ende }, { anfang: true, ende: true });
});

import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import { widgetPins } from "../../src/ui/registry.ts";
import { kartenFluegel, referenzBilder } from "../helpers/anrufkarte-fluegel.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";

const ANRUF = (await ausgelieferteWidgets()).call;
const NEUE_VERSION = 68;
const ERGEBNIS = "ui/notifications/tool-result";
const KURVE = "cubic-bezier(.22,1,.36,1)";
const BILDER_VOR_DEM_ANSTOSS = 5;
const BILDER_NACH_DEM_ANSTOSS = 8;

function stil() {
  const bloecke = [...ANRUF.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
  return bloecke.join("\n").replace(/\s+/g, "");
}

function regel(css, selektor) {
  const name = selektor.replace(/\s+/g, "");
  const start = css.indexOf("}" + name + "{");
  assert.notEqual(start, -1, "Regel " + selektor + " fehlt");
  return css.slice(start + name.length + 2, css.indexOf("}", start + 1));
}

function knoten() {
  return { className: "", style: {}, _text: "", children: [], firstChild: null, get textContent() { return this._text; }, set textContent(w) { this._text = w; }, setAttribute() {}, removeAttribute() {}, addEventListener() {} };
}

function karte(optionen = {}) {
  const anstoss = knoten();
  const takt = [];
  anstoss.addEventListener = (art, f) => takt.push({ art, f });
  const fluegel = kartenFluegel();
  const elemente = { "[data-wing-nudge]": anstoss, ".w": knoten(), "[data-wing-canvas]": knoten(), "[data-wing] img": knoten(), "[data-wing]": knoten() };
  const hoerer = [];
  const kartenDokument = { documentElement: { lang: "" }, querySelectorAll: () => [], querySelector: (sel) => elemente[sel] ?? null, createElement: knoten };
  const fenster = {
    document: optionen.ohneEngine ? kartenDokument : fluegel.dokument(kartenDokument),
    addEventListener: (art, f) => hoerer.push({ art, f }),
    parent: { postMessage() {} },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: (f) => (f(), 1),
    clearTimeout() {},
    ...(optionen.ohneEngine ? {} : fluegel.globale),
  };
  fenster.window = fenster;
  const kontext = vm.createContext(fenster);
  vm.runInContext(kartenSkript(ANRUF), kontext);
  if (!optionen.ohneEngine) fluegel.naechstesBild();
  const melde = (status) => hoerer.filter((h) => h.art === "message").forEach((h) => h.f({ data: { method: ERGEBNIS, params: { structuredContent: { call_id: "c1", status } } } }));
  return { melde, takt, fluegel };
}

test("widget-anruf K5: der Punkt wandert beim Wählen in 2,1 s mit der Kurve (.65,0,.35,1) von links nach rechts und blendet an den Enden aus", () => {
  const css = stil();
  assert.match(css, /@keyframesrun\{0%\{left:0;opacity:0\}12%\{opacity:1\}88%\{opacity:1\}100%\{left:100%;opacity:0\}\}/);
  assert.match(regel(css, ".ph-dial .runner"), /^display:block;animation:run2\.1scubic-bezier\(\.65,0,\.35,1\)infinite$/);
});

test("widget-anruf K5: die Pille hat festen 96-px-Platz und wächst in 0,7 s mit der Standardkurve über clip-path, nie über width", () => {
  const css = stil();
  const kurve = KURVE.replace(/[\\().,]/g, "\\$&");
  assert.match(regel(css, ".pill"), /(^|;)width:96px;/);
  assert.match(regel(css, ".pill"), new RegExp("clip-path:inset\\(00052px(?:round22px)?\\);transition:clip-path\\.7s" + kurve + ",background-color\\.5sease,border-color\\.5sease,color\\.5sease$"));
  assert.match(regel(css, ".ph-live .pill,.ph-done .pill"), /^clip-path:inset\(0round22px\)$/);
  assert.doesNotMatch(css, /transition:[^}]*width/);
});

test("widget-anruf K5: Inhalt und Linie folgen über transform in 0,7 s, der Rand blendet über opacity", () => {
  const css = stil();
  const kurve = KURVE.replace(/[\\().,]/g, "\\$&");
  assert.equal(regel(css, ".pill>*"), "transform:translateX(26px);transition:transform.7s" + KURVE);
  assert.equal(regel(css, ".ph-live .pill>*,.ph-done .pill>*"), "transform:none");
  assert.match(regel(css, ".track::after"), new RegExp("left:100%;width:56px;height:1px;.*transition:transform\\.7s" + kurve + "$"));
  assert.equal(regel(css, ".ph-live .track::after,.ph-done .track::after"), "transform:scaleX(0)");
  assert.match(regel(css, ".pill::before"), new RegExp("transition:opacity\\.7s" + kurve + ",border-color\\.5sease$"));
  assert.equal(regel(css, ".ph-live .pill::before,.ph-done .pill::before"), "opacity:0");
  assert.match(regel(css, ".ph-fail .pill::before,.ph-cancel .pill::before"), /^border-color:var\(--line2\);box-shadow:none$/);
  assert.match(regel(css, ".track"), new RegExp("transition:transform\\.7s" + kurve + "$"));
  assert.match(regel(css, ".ph-fail .track,.ph-cancel .track"), /transform:scaleX\(\.5\)/);
});

test("widget-anruf K6: bei reduzierter Bewegung stehen Punkt, Pille, Linie und Flügel-Anstoß still", () => {
  assert.match(stil(), /@media\(prefers-reduced-motion:reduce\)\{\.runner,\.anstoss\{animation:none!important\}\.pill,\.pill>\*,\.pill::before,\.track,\.track::after\{transition:none\}\}/);
});

test("widget-anruf K5: der Flügel wird beim Wählen alle 2 s mit connecting neu angestoßen, nur beim Wählen und nicht bei reduzierter Bewegung", () => {
  const css = stil();
  assert.match(regel(css, ".ph-dial .anstoss"), /^display:block;animation:anstoss2slinearinfinite$/);
  assert.match(regel(css, ".anstoss"), /^display:none;/);
  assert.match(css, /@keyframesanstoss\{to\{opacity:\.01\}\}/);
  assert.match(css, /\{\.runner,\.anstoss\{animation:none!important\}/);
  const s = karte();
  assert.deepEqual(s.takt.map((t) => t.art), ["animationiteration"]);
  const vorher = s.fluegel.bilder(BILDER_VOR_DEM_ANSTOSS);
  s.takt[0].f();
  const danach = s.fluegel.bilder(BILDER_NACH_DEM_ANSTOSS);
  const [erwartetVorher, erwartetIdle, erwartetDanach] = referenzBilder({
    bild: s.fluegel.bild,
    schritte: [["connecting", BILDER_VOR_DEM_ANSTOSS], ["idle", 0], ["connecting", BILDER_NACH_DEM_ANSTOSS]],
  });
  assert.ok(danach.length > 0, "die Engine der Karte zeichnet nach dem Anstoß");
  assert.deepEqual([vorher, danach], [erwartetVorher, [...erwartetIdle, ...erwartetDanach]], "der Anstoß setzt die Engine auf idle und dann wieder auf connecting");
  assert.match(ANRUF, /<span class="anstoss" data-wing-nudge aria-hidden="true"><\/span>/);
});

test("widget-anruf K5: ohne Flügel-Engine bleibt der Anstoß ohne Wirkung und ohne Fehler", () => {
  const s = karte({ ohneEngine: true });
  assert.doesNotThrow(() => s.takt[0].f());
  assert.deepEqual(s.fluegel.neueLeinwaende, []);
});

test("widget-anruf K8: call hat Version 38, die alten Pins bleiben", () => {
  const pins = widgetPins();
  assert.equal(Object.keys(pins.call).length, NEUE_VERSION);
  assert.match(pins.call[NEUE_VERSION], /^[0-9a-f]{64}$/);
  assert.equal(pins.call["36"], "d815d8f193472aaed4dacd088732bea4b3f0d781a01f3187e0ea94a5b02ab31c");
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { schluesselbestandAus } from "../helpers/widget-schluesselbestand.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";

const karte = await import("../../src/ui/widgets/agent-status/karte.ts").catch(() => ({}));

const WIDGETS = await ausgelieferteWidgets();
const WIDGET_SCHLUESSEL = schluesselbestandAus(WIDGETS["agent-status"]);
const STATUS = WIDGETS["agent-status"];

function stil(html) {
  return [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join("\n");
}

function regel(css, selektor) {
  const start = css.indexOf(selektor + "{");
  assert.notEqual(start, -1, "Regel " + selektor + " fehlt");
  return css.slice(start + selektor.length + 1, css.indexOf("}", start)).replace(/\s+/g, "");
}

function knoten(tag) {
  return {
    tag,
    text: "",
    beobachter: [],
    klassen: new Set(),
    eigenschaften: {},
    style: {
      setProperty(name, wert) {
        this.gesetzt[name] = wert;
      },
      gesetzt: {},
    },
    classList: {
      toggle(name, an) {
        if (an) this.menge.add(name);
        else this.menge.delete(name);
      },
      menge: null,
    },
    get textContent() {
      return this.text;
    },
    set textContent(wert) {
      this.text = wert;
      this.beobachter.forEach((b) => b());
    },
  };
}

function seiteMitStatus() {
  const quelle = knoten("span");
  quelle.text = "—";
  const nutzung = knoten("div");
  nutzung.classList.menge = new Set();
  const balken = knoten("div");
  balken.classList.menge = new Set();
  const document = {
    querySelector(sel) {
      if (sel === '[data-mcp="planUsagePercent"]') return quelle;
      if (sel === ".nutzung") return nutzung;
      if (sel === ".balken") return balken;
      return null;
    },
  };
  class MutationObserver {
    constructor(rueckruf) {
      this.rueckruf = rueckruf;
    }
    observe(ziel) {
      ziel.beobachter.push(this.rueckruf);
    }
  }
  assert.equal(typeof karte.nutzungZeigen, "function", "src/ui/widgets/agent-status/karte.ts stellt nutzungZeigen(dokument, Beobachter) bereit");
  karte.nutzungZeigen(document, MutationObserver);
  return { quelle, nutzung, balken };
}

function nach(wert) {
  const seite = seiteMitStatus();
  seite.quelle.textContent = wert;
  const { gesetzt } = seite.balken.style;
  const { menge } = seite.nutzung.classList;
  return { wert: gesetzt["--wert"], bereit: menge.has("bereit") };
}

test("widget-status-entwurf K2: die Monatsnutzung steht als 40-px-Zahl über einer Linie mit Füllung in Akzent und mitlaufendem Kreis", () => {
  const css = stil(STATUS);
  const zahl = regel(css, ".nutzung .zahl b");
  assert.match(zahl, /font-size:40px;line-height:44px;font-weight:500/);
  assert.match(zahl, /font-variant-numeric:tabular-nums/);
  assert.match(regel(css, ".balken .fill"), /background:var\(--accent\)/);
  assert.match(css.replace(/\s+/g, ""), /\.bereit\.fill\{[^}]*animation:grow1\.2scubic-bezier\(\.22,1,\.36,1\)\.2sboth/);
  assert.match(css.replace(/\s+/g, ""), /\.bereit\.knob\{[^}]*animation:slide1\.2scubic-bezier\(\.22,1,\.36,1\)\.2sboth/);
  assert.match(regel(css, ".balken .knob"), /width:9px;height:9px;margin-left:-4px;border-radius:50%/);
  assert.match(regel(css, "@keyframes grow"), /scaleX\(0\)/);
  assert.match(STATUS, /<div class="balken" aria-hidden="true"><span class="linie"><\/span><span class="fill"><\/span><span class="knob"><\/span><\/div>/);
});

test("widget-status-entwurf K2: Füllung und Kreis stehen beim Wert, auf 100 % begrenzt, erst dann läuft die Animation", () => {
  assert.deepEqual(nach("38"), { wert: "38%", bereit: true });
  assert.deepEqual(nach("0"), { wert: "0%", bereit: true });
  assert.deepEqual(nach("100"), { wert: "100%", bereit: true });
  assert.deepEqual(nach("137"), { wert: "100%", bereit: true });
  assert.deepEqual(nach("37.5"), { wert: "37.5%", bereit: true });
  assert.ok(!STATUS.includes("innerHTML"));
});

test("widget-status-entwurf K2: darunter stehen Inhaber, Nummer, Anrufe, Berechtigungen in dieser Reihenfolge auf Glas, mit 96 px breiter Etikettspalte", () => {
  const felder = [...STATUS.matchAll(/<dd data-mcp="(\w+)">/g)].map((m) => m[1]);
  assert.deepEqual(felder, ["owner", "number", "callsThisMonth", "permissions"]);
  assert.match(STATUS, /<dl class="sheet angaben">/);
  assert.match(regel(stil(STATUS), ".angaben"), /--spalte:96px/, "die Etikettspalte der Angaben ist 96 px breit, damit eine gegliederte Nummer bei 320 px in eine Zeile passt");
  assert.equal(
    (stil(STATUS).replace(/\s+/g, "").match(/--spalte:/g) || []).length,
    1,
    "die Etikettspalte wird nur an .angaben gesetzt, keine zweite Regel überdeckt den Wert",
  );
  assert.match(STATUS, /<div class="zeile rise d1"><dt data-i18n="Owner">Owner<\/dt>/);
  assert.match(regel(stil(STATUS), ".sheet"), /border-radius:24px.*backdrop-filter:blur\(26px\)saturate\(1\.5\)/);
});

test("widget-status-entwurf K6: Lichtszene, beide Themen, Drift 17/23/29 s und Ruhe bei reduzierter Bewegung", () => {
  const css = stil(STATUS);
  assert.match(regel(css, ".ga"), /animation:driftA17sease-in-outinfinitealternate/);
  assert.match(regel(css, ".gb"), /animation:driftB23sease-in-outinfinitealternate/);
  assert.match(regel(css, ".gc"), /animation:driftA29sease-in-outinfinitealternate-reverse/);
  assert.equal((STATUS.match(/<span class="glow g[abc]"/g) || []).length, 3);
  assert.match(STATUS, /<div class="w klein">/);
  assert.match(css.replace(/\s+/g, ""), /@media\(prefers-reduced-motion:reduce\)\{\.bereit\.fill,\.bereit\.knob\{animation:none!important\}\}/);
  assert.match(STATUS, /<b>Hermes<\/b>/);
  assert.match(STATUS, /class="wing-canvas-mount" data-wing-canvas/);
});

test("widget-status-entwurf K7: keine feste Überschrift „Hermes is ready.“, der Satz zur Nutzung steht englisch im Markup und im Schlüsselbestand, ohne eingecheckte Übersetzung", () => {
  assert.doesNotMatch(STATUS, /<h1\b/, "die Statuskarte hat keine feste Überschrift");
  assert.doesNotMatch(STATUS, /data-i18n="(Hermes is|ready\.)"/, "die Statuskarte behauptet nicht fest, dass Hermes bereit ist");
  for (const schluessel of ["Hermes is", "ready."]) {
    assert.ok(!WIDGET_SCHLUESSEL.includes(schluessel), "nicht mehr im Schlüsselbestand: " + schluessel);
  }
  assert.match(STATUS, /<span class="satz" data-i18n="of your monthly allowance is used\.">of your monthly allowance is used\.<\/span>/);
  for (const schluessel of ["of your monthly allowance is used.", "Owner"]) {
    assert.ok(WIDGET_SCHLUESSEL.includes(schluessel), "Schlüsselbestand: " + schluessel);
  }
  for (const text of ["deines Monatskontingents sind verbraucht.", "de votre quota mensuel sont utilisés."]) {
    assert.ok(!STATUS.includes(text), "keine eingecheckte Übersetzung im Widget: " + text);
  }
});

test("widget-status-entwurf K9: ohne Nutzungswert steht ein ruhiger Strich, ohne Satz und ohne laufende Linie", () => {
  assert.deepEqual(nach("—"), { wert: "0%", bereit: false });
  assert.deepEqual(nach(""), { wert: "0%", bereit: false });
  assert.deepEqual(nach("abc"), { wert: "0%", bereit: false });
  assert.match(regel(stil(STATUS), ".nutzung:not(.bereit) .satz,.nutzung:not(.bereit) .proz"), /display:none/);
  assert.match(STATUS, /<b><span data-mcp="planUsagePercent">—<\/span><span class="proz"> %<\/span><\/b>/);
  for (const feld of ["owner", "number", "callsThisMonth", "permissions"]) {
    assert.match(STATUS, new RegExp('<dd data-mcp="' + feld + '">—</dd>'));
  }
  assert.doesNotMatch(STATUS.slice(STATUS.indexOf("<body>"), STATUS.indexOf("<script")), /undefined|null/);
});

test("widget-status-entwurf #4204: die Karte trägt keine Pillen-Marke, nur die Kartenwurzel .w", () => {
  assert.ok(!STATUS.includes("data-status-pill"));
  assert.ok(!WIDGETS["my-number"].includes("data-status-pill"));
});

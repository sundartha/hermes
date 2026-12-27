import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";

import * as registry from "../../src/ui/registry.ts";

const MARKE_AUSSEHEN = "/*__AUSSEHEN__*/";
const MARKE_CODE = "<!--__CODE__-->";
const GERUEST = `<!doctype html><html><head><style>${MARKE_AUSSEHEN}</style></head><body><main id="probe">Probe</main>${MARKE_CODE}</body></html>`;
const AUSSEHEN = "main { color: rebeccapurple; }\n";
const GEHEIMER_WERT = "geheimwert-darf-nie-in-die-seite-7f3a";
const AKTIVER_MUTANT = "7";
const STRYKER_KOPF = [
  "function stryNS_9fa48() {",
  "  var g = typeof globalThis === 'object' && globalThis && globalThis.Math === Math && globalThis || new Function(\"return this\")();",
  "  var ns = g.__stryker__ || (g.__stryker__ = {});",
  "  if (ns.activeMutant === undefined && g.process && g.process.env && g.process.env.__STRYKER_ACTIVE_MUTANT__) {",
  "    ns.activeMutant = g.process.env.__STRYKER_ACTIVE_MUTANT__;",
  "  }",
  "  function retrieveNS() { return ns; }",
  "  stryNS_9fa48 = retrieveNS;",
  "  return retrieveNS();",
  "}",
  "stryNS_9fa48();",
  "function stryMutAct_9fa48(id) { return stryNS_9fa48().activeMutant === id; }",
].join("\n");

const PROBE_START = [
  'import { verdopple } from "../gemeinsam/verdopple.ts";',
  'const zeichen = ["$&", "$\'"];',
  "globalThis.ergebnis = { zahl: verdopple(21), zeichen };",
  "",
].join("\n");
const PROBE_VERDOPPLE = "export function verdopple(zahl) {\n  return zahl * 2;\n}\n";

function seiteBauenVorhanden() {
  assert.equal(typeof registry.seiteBauen, "function", "src/ui/registry.ts reicht seiteBauen weiter, das aus einem Widget-Ordner unter src/ui/widgets/ eine fertige Seite baut");
}

function seiteBauen(eingabe) {
  seiteBauenVorhanden();
  return registry.seiteBauen(eingabe);
}

function legeAn(arbeitsordner, pfad, inhalt) {
  mkdirSync(dirname(join(arbeitsordner, pfad)), { recursive: true });
  writeFileSync(join(arbeitsordner, pfad), inhalt);
}

function probeWidget(arbeitsordner, { start = PROBE_START, geruest = GERUEST, widget = "probe" } = {}) {
  legeAn(arbeitsordner, `src/ui/widgets/${widget}/start.ts`, start);
  legeAn(arbeitsordner, `src/ui/widgets/${widget}/geruest.html`, geruest);
  legeAn(arbeitsordner, `src/ui/widgets/${widget}/aussehen.css`, AUSSEHEN);
  legeAn(arbeitsordner, "src/ui/widgets/gemeinsam/verdopple.ts", PROBE_VERDOPPLE);
}

function mitArbeitsordner(ablauf) {
  const arbeitsordner = realpathSync(mkdtempSync(join(tmpdir(), "widget-seite-")));
  try {
    return ablauf(arbeitsordner);
  } finally {
    rmSync(arbeitsordner, { recursive: true, force: true });
  }
}

function skriptDerSeite(seite) {
  const treffer = /<script>\n([\s\S]*)\n<\/script>/.exec(seite);
  assert.ok(treffer, "die Seite trägt den Code als <script>\\n<Bündel>\\n</script>");
  return treffer[1];
}

function fuehreAus(seite, kontext = {}) {
  const sandbox = vm.createContext(kontext);
  vm.runInContext(skriptDerSeite(seite), sandbox);
  return JSON.parse(JSON.stringify(sandbox.ergebnis));
}

function scheitert(arbeitsordner, widget) {
  seiteBauenVorhanden();
  let seite;
  let fehler;
  try {
    seite = registry.seiteBauen({ arbeitsordner, widget });
  } catch (geworfen) {
    fehler = geworfen;
  }
  assert.equal(seite, undefined, "seiteBauen liefert in diesem Fall keine Seite");
  assert.ok(fehler instanceof Error, "seiteBauen wirft in diesem Fall einen Fehler");
  return fehler;
}

function textDesFehlers(fehler) {
  return [fehler.message, fehler.stack, String(fehler.cause ?? ""), fehler.cause?.message ?? ""].join("\n");
}

test("Ein Widget-Ordner wird zu einer Seite mit Gerüst, Aussehen an seiner Marke und genau einem Skript mit dem gebündelten Code", () => {
  mitArbeitsordner((arbeitsordner) => {
    probeWidget(arbeitsordner);
    const seite = seiteBauen({ arbeitsordner, widget: "probe" });
    assert.ok(seite.startsWith(`<!doctype html><html><head><style>${AUSSEHEN}</style></head><body><main id="probe">Probe</main><script>\n`), "Aussehen steht an der Marke des Aussehens, das Skript an der Marke des Codes");
    assert.ok(seite.endsWith("\n</script></body></html>"), "nach dem Skript folgt der Rest des Gerüsts");
    assert.equal(seite.split("<script").length - 1, 1, "die Seite hat genau ein <script>");
    assert.equal(seite.includes(MARKE_AUSSEHEN), false);
    assert.equal(seite.includes(MARKE_CODE), false);
    assert.deepEqual(fuehreAus(seite), { zahl: 42, zeichen: ["$&", "$'"] });
  });
});

test("Code mit $& und $' im Bündel steht unverändert in der Seite", () => {
  mitArbeitsordner((arbeitsordner) => {
    probeWidget(arbeitsordner);
    const seite = seiteBauen({ arbeitsordner, widget: "probe" });
    assert.ok(seite.includes('"$&"'), "$& steht wörtlich im Skript der Seite");
    assert.ok(seite.includes(`"$'"`), "$' steht wörtlich im Skript der Seite");
    assert.equal(seite.split("<!doctype html>").length - 1, 1, "das Gerüst steht nur einmal in der Seite");
  });
});

test("Zwei Bauläufe, auch aus zwei Arbeitsordnern mit gleichem Inhalt, liefern byte-gleiche Seiten ohne den absoluten Pfad des Arbeitsordners", () => {
  mitArbeitsordner((erster) => {
    mitArbeitsordner((zweiter) => {
      probeWidget(erster);
      probeWidget(zweiter);
      const seite = seiteBauen({ arbeitsordner: erster, widget: "probe" });
      assert.equal(seiteBauen({ arbeitsordner: erster, widget: "probe" }), seite);
      assert.equal(seiteBauen({ arbeitsordner: zweiter, widget: "probe" }), seite);
      assert.equal(seite.includes(erster), false, "der absolute Pfad des Arbeitsordners steht nicht in der Seite");
      assert.equal(seite.includes(tmpdir()), false, "kein absoluter Pfad des Servers steht in der Seite");
    });
  });
});

for (const [fall, start, weitere] of [
  ["direkt aus start.ts", 'import { GEHEIM } from "../../../geheim.ts";\nglobalThis.ergebnis = GEHEIM;\n', {}],
  ["über eine Datei in src/ui/widgets/gemeinsam/", 'import { weiter } from "../gemeinsam/weiter.ts";\nglobalThis.ergebnis = weiter();\n', { "src/ui/widgets/gemeinsam/weiter.ts": 'import { GEHEIM } from "../../../geheim.ts";\nexport function weiter() {\n  return GEHEIM;\n}\n' }],
]) {
  test(`Ein Import von src/geheim.ts ${fall} bricht den Bau mit dem Pfad im Fehler ab, ohne den Inhalt zu zeigen`, () => {
    mitArbeitsordner((arbeitsordner) => {
      probeWidget(arbeitsordner, { start });
      legeAn(arbeitsordner, "src/geheim.ts", `export const GEHEIM = "${GEHEIMER_WERT}";\n`);
      for (const [pfad, inhalt] of Object.entries(weitere)) legeAn(arbeitsordner, pfad, inhalt);
      const fehler = scheitert(arbeitsordner, "probe");
      assert.match(fehler.message, /src\/geheim\.ts/, "der Fehler nennt die fremde Datei");
      assert.equal(textDesFehlers(fehler).includes(GEHEIMER_WERT), false, "der Inhalt der fremden Datei steht nicht im Fehler");
    });
  });
}

for (const fremd of ["node:fs", "zod"]) {
  test(`Ein Import von ${fremd} bricht den Bau mit dem Namen im Fehler ab`, () => {
    mitArbeitsordner((arbeitsordner) => {
      probeWidget(arbeitsordner, { start: `import * as fremd from "${fremd}";\nglobalThis.ergebnis = fremd;\n` });
      const fehler = scheitert(arbeitsordner, "probe");
      assert.ok(textDesFehlers(fehler).includes(fremd), `der Fehler nennt ${fremd}`);
    });
  });
}

for (const [fall, geruest] of [
  ["ohne Marke des Codes", GERUEST.replace(MARKE_CODE, "")],
  ["ohne Marke des Aussehens", GERUEST.replace(MARKE_AUSSEHEN, "")],
  ["mit doppelter Marke des Codes", GERUEST.replace(MARKE_CODE, MARKE_CODE + MARKE_CODE)],
  ["mit doppelter Marke des Aussehens", GERUEST.replace(MARKE_AUSSEHEN, MARKE_AUSSEHEN + MARKE_AUSSEHEN)],
]) {
  test(`Ein Gerüst ${fall} bricht den Bau ab`, () => {
    mitArbeitsordner((arbeitsordner) => {
      probeWidget(arbeitsordner, { geruest });
      scheitert(arbeitsordner, "probe");
    });
  });
}

for (const widget of ["../x", "../widgets/probe", "gemeinsam"]) {
  test(`Der Widget-Name ${widget} bricht den Bau ab`, () => {
    mitArbeitsordner((arbeitsordner) => {
      probeWidget(arbeitsordner);
      probeWidget(arbeitsordner, { widget: "gemeinsam" });
      legeAn(arbeitsordner, "src/ui/x/start.ts", PROBE_START);
      legeAn(arbeitsordner, "src/ui/x/geruest.html", GERUEST);
      legeAn(arbeitsordner, "src/ui/x/aussehen.css", AUSSEHEN);
      scheitert(arbeitsordner, widget);
    });
  });
}

test("Widget-Dateien mit dem Kopf, den Stryker beim Mutieren schreibt, laufen in der gebauten Seite ohne ReferenceError", () => {
  mitArbeitsordner((arbeitsordner) => {
    const start = [STRYKER_KOPF, 'import { schalter } from "../gemeinsam/schalter.ts";', `globalThis.ergebnis = [stryMutAct_9fa48("${AKTIVER_MUTANT}") ? "an" : "aus", schalter()];`, ""].join("\n");
    probeWidget(arbeitsordner, { start });
    legeAn(arbeitsordner, "src/ui/widgets/gemeinsam/schalter.ts", [STRYKER_KOPF, `export function schalter() {\n  return stryMutAct_9fa48("${AKTIVER_MUTANT}") ? "an" : "aus";\n}`, ""].join("\n"));
    const seite = seiteBauen({ arbeitsordner, widget: "probe" });
    assert.deepEqual(fuehreAus(seite), ["aus", "aus"]);
    assert.deepEqual(fuehreAus(seite, { process: { env: { __STRYKER_ACTIVE_MUTANT__: AKTIVER_MUTANT } } }), ["an", "an"]);
  });
});

for (const widget of ["probe/unter", "probe.alt"]) {
  test(`Der Widget-Name ${widget} beginnt mit einem gültigen Namen und bricht den Bau trotzdem ab, auch wenn dort ein vollständiges Widget liegt`, () => {
    mitArbeitsordner((arbeitsordner) => {
      probeWidget(arbeitsordner);
      probeWidget(arbeitsordner, { widget, start: "globalThis.ergebnis = 1;\n" });
      scheitert(arbeitsordner, widget);
    });
  });
}

test("In der gebauten Seite steht die letzte Zeile des Bündels direkt vor </script>, ohne Leerzeile dazwischen", () => {
  mitArbeitsordner((arbeitsordner) => {
    probeWidget(arbeitsordner);
    const seite = seiteBauen({ arbeitsordner, widget: "probe" });
    assert.equal(seite.includes("\n\n</script>"), false, "vor </script> steht keine Leerzeile");
    assert.match(skriptDerSeite(seite), /\S$/, "das Skript der Seite endet mit dem letzten Zeichen des Bündels, nicht mit Leerraum");
  });
});

test("widgetSeite wirft bei einem ungültigen Namen und bei einem Namen ohne Widget-Ordner, auch beim zweiten Aufruf, und liefert nie undefined", () => {
  assert.equal(typeof registry.widgetSeite, "function", "src/ui/registry.ts reicht widgetSeite weiter");
  assert.throws(() => registry.widgetSeite("../x"), Error, "widgetSeite wirft bei einem ungültigen Widget-Namen");
  assert.throws(() => registry.widgetSeite("gibt-es-nicht"), Error, "widgetSeite wirft bei einem Namen ohne Widget-Ordner");
  assert.throws(() => registry.widgetSeite("gibt-es-nicht"), Error, "widgetSeite merkt sich keinen Fehlschlag und wirft beim zweiten Aufruf wieder");
});

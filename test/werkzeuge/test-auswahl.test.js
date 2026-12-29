import assert from "node:assert/strict";
import { test } from "node:test";

import { testAuswahl } from "../../tools/test-auswahl.mjs";

const LEER = "export {};\n";
const LIEST_ORDNER = 'const ORDNER = new URL("./fassungen/", import.meta.url);\nexport const lies = (name) => new URL(`${name}.json`, ORDNER);\n';

const UNBETEILIGT = {
  "package.json": "{}\n",
  "package-lock.json": "{}\n",
  "README.md": "Probe\n",
  "src/unbeteiligt.ts": LEER,
  "test/unbeteiligt.test.js": 'import "../src/unbeteiligt.ts";\n',
};

function auswahlNach({ dateien = {}, geaendert = [], geloescht = [] }) {
  const bestand = { ...UNBETEILIGT, ...dateien };
  const lies = (pfad) => {
    assert.ok(Object.hasOwn(bestand, pfad), `Die Auswahl liest ${pfad}, die Datei gibt es nicht`);
    return bestand[pfad];
  };
  return testAuswahl({ pfade: Object.keys(bestand), lies, geaenderte: [...geaendert, ...geloescht] });
}

for (const { geaendertIst, dateien, geaendert, geloescht, laufen } of [
  {
    geaendertIst: "eine Testdatei selbst",
    dateien: { "test/a.test.js": LEER },
    geaendert: ["test/a.test.js"],
    laufen: ["test/a.test.js"],
  },
  {
    geaendertIst: "eine Hilfe, die ein Test importiert",
    dateien: { "test/a.test.js": 'import "./hilfe.js";\n', "test/hilfe.js": LEER },
    geaendert: ["test/hilfe.js"],
    laufen: ["test/a.test.js"],
  },
  {
    geaendertIst: "eine Hilfe, die ein Test über eine weitere Hilfe importiert",
    dateien: { "test/a.test.js": 'import "./hilfe.js";\n', "test/hilfe.js": 'export * from "./tiefer.js";\n', "test/tiefer.js": LEER },
    geaendert: ["test/tiefer.js"],
    laufen: ["test/a.test.js"],
  },
  {
    geaendertIst: "ein Skript, das ein Test als ./kind.mjs startet",
    dateien: { "test/a.test.js": 'fork(new URL("./kind.mjs", import.meta.url));\n', "test/kind.mjs": LEER },
    geaendert: ["test/kind.mjs"],
    laufen: ["test/a.test.js"],
  },
  {
    geaendertIst: "ein Skript, das ein Test als ../gemeinsam/kind.js startet",
    dateien: { "test/anrufe/a.test.js": 'fork(new URL("../gemeinsam/kind.js", import.meta.url));\n', "test/gemeinsam/kind.js": LEER },
    geaendert: ["test/gemeinsam/kind.js"],
    laufen: ["test/anrufe/a.test.js"],
  },
  {
    geaendertIst: "ein Skript, das ein Test mit seinem Pfad ab dem Wurzelordner startet",
    dateien: { "test/anrufe/a.test.js": 'spawn("node", ["test/gemeinsam/kind.js"]);\n', "test/gemeinsam/kind.js": LEER },
    geaendert: ["test/gemeinsam/kind.js"],
    laufen: ["test/anrufe/a.test.js"],
  },
  {
    geaendertIst: "ein Skript, das eine von zwei Tests importierte Hilfe als eigenen Prozess startet",
    dateien: {
      "test/a.test.js": 'import "./hilfe.js";\n',
      "test/anrufe/b.test.js": 'import "../hilfe.js";\n',
      "test/hilfe.js": 'fork(new URL("./gemeinsam/kind.js", import.meta.url));\n',
      "test/gemeinsam/kind.js": LEER,
    },
    geaendert: ["test/gemeinsam/kind.js"],
    laufen: ["test/a.test.js", "test/anrufe/b.test.js"],
  },
  {
    geaendertIst: "eine Datei, die ein Test nur mit ihrem Dateinamen nennt",
    dateien: { "betrieb/render.yaml": "services: []\n", "test/a.test.js": 'readFileSync(join(ORDNER, "render.yaml"));\n' },
    geaendert: ["betrieb/render.yaml"],
    laufen: ["test/a.test.js"],
  },
  {
    geaendertIst: "eine Datei, deren Ordner eine Hilfe nennt und deren Namen sie zusammensetzt",
    dateien: { "test/last/a.test.js": 'import "./pruefung.js";\n', "test/last/pruefung.js": LIEST_ORDNER, "test/last/fassungen/telnyx.json": "{}\n" },
    geaendert: ["test/last/fassungen/telnyx.json"],
    laufen: ["test/last/a.test.js"],
  },
  {
    geaendertIst: "eine Datei, die ein Test nennt, während eine Hilfe nur ihren Ordner nennt",
    dateien: {
      "test/last/a.test.js": 'import "./pruefung.js";\n',
      "test/last/nennt-datei.test.js": 'readFileSync(new URL("./fassungen/telnyx.json", import.meta.url));\n',
      "test/last/pruefung.js": LIEST_ORDNER,
      "test/last/fassungen/telnyx.json": "{}\n",
    },
    geaendert: ["test/last/fassungen/telnyx.json"],
    laufen: ["test/last/nennt-datei.test.js"],
  },
  {
    geaendertIst: "ein Skript, das nur sich selbst nennt und dessen Ordner ein Test nennt",
    dateien: { "scripts/melden/abend.mjs": 'console.log("scripts/melden/abend.mjs");\n', "test/a.test.js": 'const ORDNER = "scripts/melden/";\n' },
    geaendert: ["scripts/melden/abend.mjs"],
    laufen: ["test/a.test.js"],
  },
  {
    geaendertIst: "ein Werkzeug, das ein Test über seinen Pfad startet",
    dateien: { "tools/messen.mjs": LEER, "test/werkzeuge/a.test.js": 'resolve(import.meta.dirname, "../../tools/messen.mjs");\n' },
    geaendert: ["tools/messen.mjs"],
    laufen: ["test/werkzeuge/a.test.js"],
  },
  {
    geaendertIst: "ein Skript, das ein Test über ein zweites Werkzeug startet",
    dateien: {
      "scripts/zaehlen.mjs": LEER,
      "tools/messen.mjs": 'spawn("node", ["scripts/zaehlen.mjs"]);\n',
      "test/werkzeuge/a.test.js": 'resolve(import.meta.dirname, "../../tools/messen.mjs");\n',
    },
    geaendert: ["scripts/zaehlen.mjs"],
    laufen: ["test/werkzeuge/a.test.js"],
  },
  {
    geaendertIst: "ein Text, den Hermes-Code liest, den ein Test importiert",
    dateien: {
      "texte/agb.md": "AGB\n",
      "src/billing/agb.ts": 'export const agb = readFileSync(new URL("../../texte/agb.md", import.meta.url));\n',
      "test/a.test.js": 'import "../src/billing/agb.ts";\n',
    },
    geaendert: ["texte/agb.md"],
    laufen: ["test/a.test.js"],
  },
  {
    geaendertIst: "eine Datei der Website, die ein Test mit ?besuch-1 am Ende importiert",
    dateien: { "apps/web/src/preis.mjs": LEER, "test/a.test.js": 'await import("../apps/web/src/preis.mjs?besuch-1");\n' },
    geaendert: ["apps/web/src/preis.mjs"],
    laufen: ["test/a.test.js"],
  },
  {
    geaendertIst: "eine Datei, die ein Test über TypeScript mit enum erreicht, das Node nicht in JavaScript umwandeln kann",
    dateien: {
      "apps/labor/farben.json": "{}\n",
      "apps/labor/status.ts": 'import farben from "./farben.json";\nexport enum Status { An, Aus }\n',
      "test/a.test.js": 'import "../apps/labor/status.ts";\n',
    },
    geaendert: ["apps/labor/farben.json"],
    laufen: ["test/a.test.js"],
  },
  {
    geaendertIst: "eine gelöschte Hilfe, die ein Test noch nennt",
    dateien: { "test/a.test.js": 'import "./hilfe.js";\n' },
    geloescht: ["test/hilfe.js"],
    laufen: ["test/a.test.js"],
  },
  {
    geaendertIst: "eine Testdatei, deren Ordner ein anderer Test nennt",
    dateien: { "test/anrufe/a.test.js": LEER, "test/liest-ordner.test.js": 'readdirSync("test/anrufe/");\n' },
    geaendert: ["test/anrufe/a.test.js"],
    laufen: ["test/anrufe/a.test.js"],
  },
]) {
  test(`Test-Auswahl: Geändert ist ${geaendertIst}. Es laufen nur ${laufen.join(" und ")}`, () => {
    const { alle, dateien: gewaehlt } = auswahlNach({ dateien, geaendert, geloescht });
    assert.deepEqual({ alle, dateien: [...gewaehlt].sort() }, { alle: false, dateien: laufen });
  });
}

for (const { geaendertIst, dateien, geaendert, geloescht } of [
  { geaendertIst: "gar nichts" },
  {
    geaendertIst: "ein Text, den niemand nennt und dessen Ordner niemand nennt",
    dateien: { "docs/notiz.md": "Notiz\n" },
    geaendert: ["docs/notiz.md"],
  },
  {
    geaendertIst: "ein Text, dessen Ordner ein Test nur als Wort ohne Schrägstrich nennt",
    dateien: { "docs/notiz.md": "Notiz\n", "test/a.test.js": 'const THEMA = "docs";\n' },
    geaendert: ["docs/notiz.md"],
  },
  {
    geaendertIst: "ein Text in einem Unterordner des Ordners, den ein Test nennt",
    dateien: { "docs/alt/notiz.md": "Notiz\n", "test/a.test.js": 'readdirSync("docs/");\n' },
    geaendert: ["docs/alt/notiz.md"],
  },
  {
    geaendertIst: "ein Text im Wurzelordner, während ein Test den Wurzelordner nennt",
    dateien: { "test/a.test.js": 'const WURZEL = new URL("../", import.meta.url);\n' },
    geaendert: ["README.md"],
  },
  {
    geaendertIst: "eine gelöschte Testdatei, deren Ordner ein anderer Test nennt",
    dateien: { "test/liest-ordner.test.js": 'readdirSync("test/anrufe/");\n' },
    geloescht: ["test/anrufe/a.test.js"],
  },
  {
    geaendertIst: "die package.json der Website",
    dateien: { "apps/web/package.json": "{}\n" },
    geaendert: ["apps/web/package.json"],
  },
  {
    geaendertIst: "ein Website-Test, denn er gehört zum Job Web-Tests",
    dateien: { "apps/web/test/seite.test.js": LEER },
    geaendert: ["apps/web/test/seite.test.js"],
  },
]) {
  test(`Test-Auswahl: Geändert ist ${geaendertIst}. Es läuft kein Hermes-Test`, () => {
    assert.deepEqual(auswahlNach({ dateien, geaendert, geloescht }), { alle: false, dateien: [] });
  });
}

for (const { geaendertIst, geaendert, geloescht } of [
  { geaendertIst: "eine Datei unter src/", geaendert: ["src/unbeteiligt.ts"] },
  { geaendertIst: "eine gelöschte Datei unter src/", geloescht: ["src/weg.ts"] },
  { geaendertIst: "neben einem Text auch eine Datei unter src/", geaendert: ["README.md", "src/unbeteiligt.ts"] },
  { geaendertIst: "eine Datei unter elevenlabs/", geaendert: ["elevenlabs/agent.json"] },
  { geaendertIst: "eine Datei unter .github/", geaendert: [".github/workflows/ci.yml"] },
  { geaendertIst: "package.json", geaendert: ["package.json"] },
  { geaendertIst: "package-lock.json", geaendert: ["package-lock.json"] },
]) {
  test(`Test-Auswahl: Geändert ist ${geaendertIst}. Es laufen alle Hermes-Tests`, () => {
    const dateien = { "elevenlabs/agent.json": "{}\n", ".github/workflows/ci.yml": "name: CI\n" };
    assert.equal(auswahlNach({ dateien, geaendert, geloescht }).alle, true);
  });
}

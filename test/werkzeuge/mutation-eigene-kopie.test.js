import assert from "node:assert/strict";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { gemerkt, imRepo, IM_TESTLAUF, legeAn, mitProbe, mutation, quelldateien, TESTLAUF, TESTLAUF_IMPORTIERT_TESTDATEI, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const quelle = (ausdruck) => `// Summe\nexport function summe(wert) {\n  return ${ausdruck};\n}\n`;
const ORIGINAL = quelle("wert + 1");
const MIT_FEHLER = quelle("wert - 1");

const urteil = ({ ergebnisse }) => ergebnisse.map(({ stelle, ergebnis, test: toeter }) => ({ stelle, ergebnis, test: toeter }));

const PRUEFT_SKRIPT_OHNE_PROCESS = `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
assert.equal(vm.runInNewContext(readFileSync("src/karte.js", "utf8") + "; [preis(), typeof process].join()", {}), "42,undefined");
`;

test("Prüft ein Test ein Skript in einer vm-Umgebung ohne process, bemerkt er den eingebauten Fehler", ZEITGRENZE, async () => {
  const vorher = { "src/karte.js": "function preis() {\n  return 42;\n}\n", "test/karte.test.js": PRUEFT_SKRIPT_OHNE_PROCESS, [TESTLAUF]: TESTLAUF_IMPORTIERT_TESTDATEI };
  await mitProbe({ vorher, nachher: { "src/karte.js": "function preis() {\n  return 40 + 2;\n}\n" } }, async (probe) => {
    assert.deepEqual(urteil(await mutation(probe)), [{ stelle: "src/karte.js:2", ergebnis: "getötet", test: "test/karte.test.js" }]);
  });
});

const MERKT_QUELLTEXT = `import { readFileSync } from "node:fs";
import { merke } from ${JSON.stringify(IM_TESTLAUF)};
merke("quelltexte.jsonl", JSON.stringify(readFileSync("src/summe.js", "utf8")));
`;

test("Wer die Quelldatei als Text liest, wie ein Browser oder der Bau der Website, bekommt den aktuellen Stand mit genau einem Fehler als gewöhnlichem Code", ZEITGRENZE, async () => {
  const vorher = { "src/summe.js": quelle("wert"), "test/a.test.js": "", [TESTLAUF]: MERKT_QUELLTEXT };
  await mitProbe({ vorher, nachher: { "src/summe.js": ORIGINAL } }, async (probe) => {
    await mutation(probe);
    assert.deepEqual(gemerkt(probe, "quelltexte.jsonl").map((zeile) => JSON.parse(zeile)), [MIT_FEHLER]);
  });
});

const KONTROLLE_NEBEN_FEHLERLAUF = `import { existsSync, readFileSync } from "node:fs";
import { gemerkteLaeufe, merke, merkeLauf, testdatei } from ${JSON.stringify(IM_TESTLAUF)};
const quelltext = () => readFileSync("src/summe.js", "utf8");
merkeLauf();
if (testdatei === "test/immer-rot.test.js") {
  const laeufe = gemerkteLaeufe().filter((lauf) => lauf.testdatei === testdatei).length;
  if (laeufe === 2) merke("kontrolle.jsonl", JSON.stringify(quelltext()));
  process.exitCode = 1;
} else {
  await new Promise((kontrolleBegonnen) => {
    const takt = setInterval(() => existsSync(process.env.PROBE_MERK + "/kontrolle.jsonl") && (clearInterval(takt), kontrolleBegonnen()), 10);
  });
  process.exitCode = quelltext().includes("wert - 1") ? 1 : 0;
}
`;

test("Läuft die Kontrolle eines immer roten Tests neben einem Test mit Fehler, sieht sie den Originaltext, und nur der andere Test gilt als Treffer", ZEITGRENZE, async () => {
  const vorher = { "src/summe.js": quelle("wert"), "test/immer-rot.test.js": "", "test/prueft-summe.test.js": "", [TESTLAUF]: KONTROLLE_NEBEN_FEHLERLAUF };
  await mitProbe({ vorher, nachher: { "src/summe.js": ORIGINAL } }, async (probe) => {
    assert.deepEqual(urteil(await mutation(probe)), [{ stelle: "src/summe.js:3", ergebnis: "getötet", test: "test/prueft-summe.test.js" }]);
    assert.deepEqual(gemerkt(probe, "kontrolle.jsonl").map((zeile) => JSON.parse(zeile)), [ORIGINAL]);
  });
});

const NUR_IM_ARBEITSORDNER_GRUEN = "process.exitCode = process.cwd() === process.env.PROBE_REPO ? 0 : 1;\n";

test("Ein Test, der in jeder Kopie rot und nur im Arbeitsordner grün ist, zählt nicht als Treffer und steht als Basis rot da", ZEITGRENZE, async () => {
  const vorher = { "src/summe.js": quelle("wert"), "test/ortsgebunden.test.js": "", [TESTLAUF]: NUR_IM_ARBEITSORDNER_GRUEN };
  await mitProbe({ vorher, nachher: { "src/summe.js": ORIGINAL } }, async (probe) => {
    const lauf = await mutation(probe);
    assert.deepEqual(urteil(lauf), [{ stelle: "src/summe.js:3", ergebnis: "nicht zu Ende geprüft, 0 von 1 Tests, 1 ausgeschlossen, weil schon ohne Fehler rot", test: "" }]);
    assert.match(lauf.stdout, /^Basis rot: test\/ortsgebunden\.test\.js war bei src\/summe\.js:3\/\d+ zweimal ohne Mutant rot/m);
  });
});

const MERKT_BEIDE_QUELLTEXTE = `import { readFileSync } from "node:fs";
import { merke } from ${JSON.stringify(IM_TESTLAUF)};
merke("staende.jsonl", JSON.stringify(["src/eins.js", "src/zwei.js"].map((datei) => readFileSync(datei, "utf8").trim())));
`;

test("Beim zweiten Fehler steht der erste nicht mehr im Code, auch wenn beide in verschiedenen Dateien liegen", ZEITGRENZE, async () => {
  const vorher = { "src/eins.js": "export {};\n", "src/zwei.js": "export {};\n", "test/a.test.js": "", [TESTLAUF]: MERKT_BEIDE_QUELLTEXTE };
  await mitProbe({ vorher, nachher: { "src/eins.js": "export const eins = 1 + 1;\n", "src/zwei.js": "export const zwei = 2 + 2;\n" } }, async (probe) => {
    await mutation(probe);
    assert.deepEqual(gemerkt(probe, "staende.jsonl").map((zeile) => JSON.parse(zeile)).sort(), [
      ["export const eins = 1 + 1;", "export const zwei = 2 - 2;"],
      ["export const eins = 1 - 1;", "export const zwei = 2 + 2;"],
    ]);
  });
});

test("Nach einem Lauf ist der Arbeitsordner unverändert, auch nicht eingecheckte Änderungen, und im Temp-Ordner bleibt nichts liegen", ZEITGRENZE, async () => {
  await mitProbe({ vorher: { "src/summe.js": quelle("wert"), "test/a.test.js": "" }, nachher: { "src/summe.js": ORIGINAL, "src/neu.js": "export const neu = true;\n" } }, async (probe) => {
    const stand = () => ({ quellen: quelldateien(probe), git: imRepo(probe.repo, "status", "--porcelain") });
    const vorDemLauf = stand();
    await mutation(probe);
    assert.deepEqual(stand(), vorDemLauf);
    assert.deepEqual(readdirSync(probe.temp), []);
  });
});

const MERKT_VORHANDENE_DATEIEN = `import { existsSync } from "node:fs";
import { merke } from ${JSON.stringify(IM_TESTLAUF)};
merke("dateien.txt", ["test/neue-hilfe.js", "test/geloescht.js", ".env"].filter((datei) => existsSync(datei)).join());
process.exitCode = 1;
`;

test("Testläufe mit und ohne Fehler sehen neue, nicht eingecheckte Dateien, aber weder gelöschte noch die ignorierte .env", ZEITGRENZE, async () => {
  const vorher = { ".gitignore": "node_modules\n.env\n", "src/summe.js": quelle("wert"), "test/a.test.js": "", "test/geloescht.js": "", [TESTLAUF]: MERKT_VORHANDENE_DATEIEN };
  await mitProbe({ vorher, nachher: { "src/summe.js": ORIGINAL } }, async (probe) => {
    legeAn(probe.repo, { "test/neue-hilfe.js": "", ".env": "ERFUNDEN=1\n" });
    rmSync(join(probe.repo, "test/geloescht.js"));
    await mutation(probe);
    assert.deepEqual(gemerkt(probe, "dateien.txt"), ["test/neue-hilfe.js", "test/neue-hilfe.js", "test/neue-hilfe.js"], "ein Lauf mit Fehler und zwei Kontrollen");
  });
});

const MERKT_ORT_DES_PAKETS = `import { realpathSync } from "node:fs";
import { relative } from "node:path";
import { merke } from ${JSON.stringify(IM_TESTLAUF)};
merke("pakete.txt", relative(realpathSync("."), realpathSync("node_modules/paket/index.js")));
process.exitCode = 1;
`;

test("Testläufe mit und ohne Fehler finden die Pakete in ihrem eigenen Ordner, damit auch ein Docker-Container, der nur diesen Ordner einhängt, sie hat", ZEITGRENZE, async () => {
  const vorher = { "src/summe.js": quelle("wert"), "test/a.test.js": "", [TESTLAUF]: MERKT_ORT_DES_PAKETS };
  await mitProbe({ vorher, nachher: { "src/summe.js": ORIGINAL }, pakete: { "paket/index.js": "export {};\n" } }, async (probe) => {
    await mutation(probe);
    assert.deepEqual(gemerkt(probe, "pakete.txt"), ["node_modules/paket/index.js", "node_modules/paket/index.js", "node_modules/paket/index.js"], "ein Lauf mit Fehler und zwei Kontrollen");
  });
});

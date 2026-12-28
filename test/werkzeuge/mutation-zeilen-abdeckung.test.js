import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { before, test } from "node:test";

import { ausgefuehrteStellen, mutantReihenfolge, mutationUrteil } from "../../tools/pruefen.mjs";
import { eintrag } from "../helpers/abdeckung-im-plan.mjs";
import { gelaufen, IM_TESTLAUF, legeAn, messen, mitProbe, mutation, mutationNachMessung, TESTLAUF, testsJeFehler, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const ELTERNWAECHTER = resolve(import.meta.dirname, "../gemeinsam/elternwaechter.mjs");
const quelle = (eins, zwei, drei) => ["export function eins(wert) {", `  return ${eins};`, "}", "export function zwei(wert) {", `  return ${zwei};`, "}", "export function drei(wert) {", `  return ${drei};`, "}", ""].join("\n");
const QUELLE = quelle("wert + 1", "wert / 2", "wert * 3");
const STELLE_IN_EINS = QUELLE.indexOf("wert + 1");

async function mitOrdner(ablauf) {
  const ordner = mkdtempSync(join(tmpdir(), "mutation-zeilen-"));
  try {
    return await ablauf(ordner);
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Ein Mutant gilt als ausgeführt, wenn der Test seine Stelle erreicht, und sonst nicht", async () => {
  await mitOrdner(async (ordner) => {
    const pfad = join(ordner, "quelle.mjs");
    writeFileSync(pfad, QUELLE);
    writeFileSync(join(ordner, "test.mjs"), 'import { eins } from "./quelle.mjs";\neins();\n');
    const abdeckung = join(ordner, "abdeckung");
    const lauf = spawnSync(process.execPath, [join(ordner, "test.mjs")], { env: { ...process.env, NODE_V8_COVERAGE: abdeckung } });
    assert.equal(lauf.status, 0);
    const prozesse = readdirSync(abdeckung).map((name) => JSON.parse(readFileSync(join(abdeckung, name), "utf8")).result);
    assert.deepEqual(ausgefuehrteStellen(prozesse, { eins: { datei: realpathSync(pfad), offset: STELLE_IN_EINS }, zwei: { datei: realpathSync(pfad), offset: QUELLE.indexOf("wert / 2") } }), ["eins"]);
  });
});

const testdatei = (aufruf) => ['import { test } from "node:test";', 'import * as quelle from "../src/quelle.mjs";', `test("probe", () => ${aufruf});`, ""].join("\n");
const TESTDATEIEN = { "test/eins.test.js": testdatei("void quelle.eins(1)"), "test/keins.test.js": testdatei("undefined"), "test/zwei.test.js": testdatei("void quelle.zwei(1)") };
const NUR_EINS_PRUEFT_DAS_ERGEBNIS = `import { merkeLauf, testdatei } from ${JSON.stringify(IM_TESTLAUF)};
import { pathToFileURL } from "node:url";
const { eins } = await import(pathToFileURL("src/quelle.mjs").href);
merkeLauf();
process.exitCode = testdatei === "test/eins.test.js" && eins(1) !== 2 ? 1 : 0;
`;
const VORHER = { "src/quelle.mjs": quelle("wert", "wert", "wert"), [TESTLAUF]: NUR_EINS_PRUEFT_DAS_ERGEBNIS, ...TESTDATEIEN };
const ohneNummer = ({ stelle, ergebnis, test: toeter, laeufe }) => ({ stelle, ergebnis, test: toeter, laeufe });

let nachMessung;
before(async () => {
  nachMessung = await mitProbe({ vorher: VORHER, nachher: { "src/quelle.mjs": QUELLE } }, async (probe) => {
    const teile = [];
    for (const [index, datei] of Object.keys(TESTDATEIEN).entries()) teile.push(await messen(probe, [datei], index + 1));
    for (const { status, ausgabe } of teile) assert.equal(status, 0, ausgabe);
    const lauf = await mutationNachMessung(probe).then(({ ergebnisse }) => ({ ergebnisse: ergebnisse.map(ohneNummer) }), (fehler) => ({ fehler }));
    return { ...lauf, teile: teile.map(({ abdeckung }) => abdeckung), tests: testsJeFehler(probe) };
  });
});

function ergebnisIn(zeile) {
  assert.ifError(nachMessung.fehler);
  return nachMessung.ergebnisse.find(({ stelle }) => stelle === `src/quelle.mjs:${zeile}`);
}

test("Ein Mutant in einer Zeile, die nur eine Testdatei ausführt, wird von genau dieser getötet; keine andere läuft", () => {
  assert.deepEqual(ergebnisIn(2), { stelle: "src/quelle.mjs:2", ergebnis: "getötet", test: "test/eins.test.js", laeufe: 2 });
  assert.deepEqual(nachMessung.tests["return wert - 1;"], ["test/eins.test.js"]);
});

test("Ein Mutant, den die Testdatei mit seiner Zeile nicht tötet, überlebt; die anderen Dateien laufen nicht", () => {
  assert.deepEqual(ergebnisIn(5), { stelle: "src/quelle.mjs:5", ergebnis: "überlebt", test: "", laeufe: 1 });
  assert.deepEqual(nachMessung.tests["return wert * 2;"], ["test/zwei.test.js"]);
});

test("Eine Zeile, die keine Testdatei ausführt, überlebt, ohne dass eine Testdatei läuft", () => {
  assert.deepEqual(ergebnisIn(8), { stelle: "src/quelle.mjs:8", ergebnis: "überlebt", test: "", laeufe: 0 });
  assert.equal(nachMessung.tests["return wert / 3;"], undefined);
});

test("Die Messung eines Teils deckt nur dessen Testdateien ab", () => {
  const jeTeil = nachMessung.teile.map((teil) => Object.keys(TESTDATEIEN).filter((datei) => eintrag(teil, datei) !== undefined));
  assert.deepEqual(jeTeil, [["test/eins.test.js"], ["test/keins.test.js"], ["test/zwei.test.js"]]);
});

test("Passt eine Testdatei nicht mehr ins Zeitbudget, heißt der unbemerkte Mutant „nicht zu Ende geprüft, 2 von 3 Tests“", ZEITGRENZE, async () => {
  await mitProbe({ vorher: VORHER, nachher: { "src/quelle.mjs": quelle("wert", "wert / 2", "wert") } }, async (probe) => {
    legeAn(probe.ablage, { "dauer-1.json": JSON.stringify({ "test/keins.test.js": 86_400_000 }) });
    legeAn(probe.repo, { [TESTLAUF]: `import { merkeLauf } from ${JSON.stringify(IM_TESTLAUF)};\nmerkeLauf();\n` });
    const { ergebnisse } = await mutation(probe, { umgebung: { MUTATION_ABDECKUNG: probe.ablage } });
    assert.deepEqual(ergebnisse.map(ohneNummer), [{ stelle: "src/quelle.mjs:5", ergebnis: "nicht zu Ende geprüft, 2 von 3 Tests", test: "", laeufe: 2 }]);
    assert.deepEqual(testsJeFehler(probe), { "return wert * 2;": ["test/eins.test.js", "test/zwei.test.js"] });
  });
});

test("Ein Import mit Query oder Hash zählt als dieselbe Datei", () => {
  const skript = (url) => [{ url, functions: [{ ranges: [{ startOffset: 0, endOffset: 99, count: 1 }] }] }];
  const orte = { 1: { datei: "/quelle.mjs", offset: 5 } };
  for (const url of ["file:///quelle.mjs?x", "file:///quelle.mjs#y", "file:///quelle.mjs?x=1#y"]) assert.deepEqual(ausgefuehrteStellen([skript(url)], orte), ["1"]);
  assert.deepEqual(ausgefuehrteStellen([skript("file:///quelle.mjs2?x")], orte), []);
});

test("Eine Zeile, die nur ein vom Elternwächter sanft beendeter Kindprozess mit frischer Umgebung ausführt, zählt als ausgeführt", async () => {
  const ordner = realpathSync(mkdtempSync(join(tmpdir(), "mutation-zeilen-")));
  try {
    const pfad = join(ordner, "quelle.mjs");
    writeFileSync(pfad, QUELLE);
    const eintrag = join(ordner, "kind.mjs");
    writeFileSync(eintrag, [`import { starteElternwaechter } from ${JSON.stringify(ELTERNWAECHTER)};`, "starteElternwaechter({ sanft: true });", 'const { eins } = await import("./quelle.mjs?x");', "eins();", 'process.stdout.write("bereit");', "setInterval(() => {}, 1000);", ""].join("\n"));
    const abdeckung = join(ordner, "abdeckung");
    const kind = spawn(process.execPath, [eintrag], { env: { PATH: process.env.PATH, NODE_V8_COVERAGE: abdeckung }, stdio: ["pipe", "pipe", "ignore"] });
    kind.stdout.once("data", () => kind.stdin.end());
    const [code, signal] = await once(kind, "exit");
    assert.equal(signal, null);
    assert.equal(code, 143);
    const prozesse = readdirSync(abdeckung).map((name) => JSON.parse(readFileSync(join(abdeckung, name), "utf8")).result);
    assert.deepEqual(ausgefuehrteStellen(prozesse, { eins: { datei: pfad, offset: STELLE_IN_EINS } }), ["eins"]);
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
});

const ROT_UND_WACKEL = `import { gemerkteLaeufe, merkeLauf, mitFehler, OHNE_FEHLER, testdatei } from ${JSON.stringify(IM_TESTLAUF)};
merkeLauf();
const kontrollen = gemerkteLaeufe().filter((lauf) => lauf.testdatei === testdatei && lauf.fehlerzeile === OHNE_FEHLER).length;
process.exitCode = testdatei === "test/rot.test.js" || (testdatei === "test/wackel.test.js" && (mitFehler() || kontrollen === 1)) ? 1 : 0;
`;

test("Ein Mutant, den nur ein zuvor einmal wackelnder Test tötet, wird getötet", ZEITGRENZE, async () => {
  await mitProbe({ vorher: { "src/quelle.mjs": quelle("wert", "wert", "wert"), "test/wackel.test.js": "", [TESTLAUF]: ROT_UND_WACKEL }, nachher: { "src/quelle.mjs": quelle("wert + 1", "wert", "wert") } }, async (probe) => {
    const { ergebnisse } = await mutation(probe);
    assert.deepEqual(ergebnisse.map(ohneNummer), [{ stelle: "src/quelle.mjs:2", ergebnis: "getötet", test: "test/wackel.test.js", laeufe: 3 }]);
  });
});

test("Eine Testdatei, die zweimal ohne Mutant rot ist, fliegt mit Logzeile für den Rest des Jobs raus; jeder weitere Mutant nennt sie als ausgeschlossen statt „überlebt“", ZEITGRENZE, async () => {
  await mitProbe({ vorher: { "src/quelle.mjs": quelle("wert", "wert", "wert"), "test/rot.test.js": "", "test/zwei.test.js": "", [TESTLAUF]: ROT_UND_WACKEL }, nachher: { "src/quelle.mjs": quelle("wert + 1", "wert / 2", "wert") } }, async (probe) => {
    const { ergebnisse, stdout } = await mutation(probe);
    const ergebnis = "nicht zu Ende geprüft, 1 von 2 Tests, 1 ausgeschlossen, weil schon ohne Fehler rot";
    assert.deepEqual(ergebnisse.map(ohneNummer), [{ stelle: "src/quelle.mjs:2", ergebnis, test: "", laeufe: 4 }, { stelle: "src/quelle.mjs:5", ergebnis, test: "", laeufe: 1 }]);
    assert.deepEqual(stdout.split("\n").filter((zeile) => zeile.startsWith("Basis rot: ")), ["Basis rot: test/rot.test.js war bei src/quelle.mjs:2/0 zweimal ohne Mutant rot und ist für den Rest des Jobs ausgeschlossen"]);
    assert.equal(gelaufen(probe).filter(({ testdatei: datei }) => datei === "test/rot.test.js").length, 3, "ein Lauf mit Fehler und zwei Kontrollen, beim zweiten Fehler keiner mehr");
  });
});

test("Die Reihenfolge je Mutant: geänderte Testdateien zuerst, dann nach Treffern der Mutantenzeile, sonst nach Namen", async () => {
  await mitOrdner(async (ordner) => {
    const [alpha, beta, ohne, geaendert] = ["alpha.test.js", "beta.test.js", "ohne.test.js", "geaendert.test.js"].map((name) => join(ordner, name));
    writeFileSync(alpha, 'assert("alpha-text");');
    writeFileSync(beta, 'assert("beta-text");');
    writeFileSync(ohne, "");
    writeFileSync(geaendert, "");
    const plan = { tests: [ohne, beta, alpha, geaendert], geaendert: [geaendert] };
    assert.deepEqual(mutantReihenfolge(plan, '  return "alpha-text";'), [geaendert, alpha, beta, ohne]);
    assert.deepEqual(mutantReihenfolge(plan, '  return "beta-text";'), [geaendert, beta, alpha, ohne]);
    assert.deepEqual(mutantReihenfolge({ tests: [beta, alpha] }, "  return 1;"), [alpha, beta]);
  });
});

for (const { fall, zeile, merkmal } of [
  { fall: "ein Name neben einem Text", zeile: '  if (normalized === "true") return 1;', merkmal: "normalized" },
  { fall: "ein Text hinter einem leeren Text", zeile: '  return "" || "beta-text";', merkmal: "beta-text" },
]) {
  test(`Die Testdatei mit dem Merkmal der Mutantenzeile läuft zuerst: ${fall}`, async () => {
    await mitOrdner(async (ordner) => {
      const [leer, mit] = ["aaa.test.js", "mit.test.js"].map((name) => join(ordner, name));
      writeFileSync(leer, "");
      writeFileSync(mit, merkmal);
      assert.deepEqual(mutantReihenfolge({ tests: [leer, mit] }, zeile), [mit, leer]);
    });
  });
}

async function reihenfolgeIm(dateien, plan, zeile) {
  return mitOrdner(async (ordner) => {
    legeAn(ordner, dateien);
    const vorherCwd = process.cwd();
    process.chdir(ordner);
    try {
      return mutantReihenfolge(plan, zeile);
    } finally {
      process.chdir(vorherCwd);
    }
  });
}

const [AAA, BBB, MIT] = ["test/x/aaa.test.js", "test/x/bbb.test.js", "test/x/mit.test.js"];

for (const { fall, genannt, json } of [
  { fall: "ein Pfad ab dem Arbeitsordner", genannt: '"test/x/texte.json"', json: "test/x/texte.json" },
  { fall: "ein Pfad neben der Testdatei", genannt: '"./texte.json"', json: "test/x/texte.json" },
  { fall: "ein Pfad im Ordner über der Testdatei", genannt: '"../texte.json"', json: "test/texte.json" },
  { fall: "ein bloßer Dateiname neben der Testdatei", genannt: '"texte.json"', json: "test/x/texte.json" },
  { fall: "neben einer Datei, die es nicht gibt", genannt: '"./fehlt.json", "./texte.json"', json: "test/x/texte.json" },
]) {
  test(`Steht der geänderte Text nur in einer JSON-Datei, läuft der Test zuerst, der sie nennt: ${fall}`, async () => {
    const dateien = { [AAA]: "", [MIT]: `vergleicheMit(${genannt});`, [json]: '{ "satz": "beta-text" }' };
    assert.deepEqual(await reihenfolgeIm(dateien, { tests: [AAA, MIT] }, '  return "beta-text";'), [MIT, AAA]);
  });
}

for (const { fall, dateien, plan, erwartet } of [
  { fall: "ohne Treffer in der Zeile läuft der Test mit dem Nachbartext zuerst", dateien: { [AAA]: "", [MIT]: "nachbar-text" }, plan: { tests: [AAA, MIT] }, erwartet: [MIT, AAA] },
  { fall: "ein Treffer in der Zeile schlägt mehrere in den Nachbarzeilen", dateien: { [AAA]: "", [BBB]: "nachbar-text weiterer-text dritter-text", [MIT]: "zeilen-text" }, plan: { tests: [AAA, BBB, MIT] }, erwartet: [MIT, BBB, AAA] },
  { fall: "geänderte Tests bleiben vorn, langsame hinten, ohne Treffer gilt der Name", dateien: { "test/geaendert.test.js": "", "test/langsam.test.js": "nachbar-text", [AAA]: "", [BBB]: "", [MIT]: "nachbar-text" }, plan: { tests: ["test/langsam.test.js", BBB, AAA, MIT, "test/geaendert.test.js"], geaendert: ["test/geaendert.test.js"], dauer: { "test/langsam.test.js": 86_400_000 } }, erwartet: ["test/geaendert.test.js", MIT, AAA, BBB, "test/langsam.test.js"] },
]) {
  test(`Bei Gleichstand entscheiden die Nachbarzeilen des Fehlers: ${fall}`, async () => {
    const umfeld = ['  "nachbar-text",', '  "zeilen-text",', '  "weiterer-text", "dritter-text",'].join("\n");
    assert.deepEqual(await reihenfolgeIm(dateien, { ...plan, umfeld }, '  "zeilen-text",'), erwartet);
  });
}

test("Ein nicht getöteter Mutant bleibt rot, auch bei abgelaufener Frist", () => {
  const mutant = (ergebnis) => ({ schluessel: "src/quelle.mjs:3/1", mutation: "StringLiteral: \"\"", ergebnis });
  assert.equal(mutationUrteil([mutant("getötet")], 1), true);
  for (const ergebnis of ["überlebt", "nicht zu Ende geprüft, 40 von 872 Tests, Frist abgelaufen"]) assert.equal(mutationUrteil([mutant(ergebnis)], 1), false);
});

test("Eine Begründung im PR-Text macht weder einen überlebenden Mutanten noch einen mit abgelaufener Frist grün", () => {
  const mutant = (ergebnis) => ({ schluessel: "src/quelle.mjs:3/1", mutation: "StringLiteral: \"\"", ergebnis });
  const vorher = process.env.PR_TEXT;
  process.env.PR_TEXT = "## Überlebende Mutanten\n\n- `src/quelle.mjs:3/1`: äquivalent, der Text ändert nur die Anzeige und kein Ergebnis\n";
  try {
    assert.equal(mutationUrteil([mutant("überlebt")], 1), false, "Ein überlebender Mutant bleibt rot, auch mit Begründung im PR-Text");
    assert.equal(mutationUrteil([mutant("nicht zu Ende geprüft, 40 von 872 Tests, Frist abgelaufen")], 1), false);
  } finally {
    if (vorher === undefined) delete process.env.PR_TEXT;
    else process.env.PR_TEXT = vorher;
  }
});

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { ausgefuehrteStellen, schutzOrte } from "../../tools/pruefen.mjs";
import { abdeckungImPlan, eintrag, testlaufMessen } from "../helpers/abdeckung-im-plan.mjs";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const ELTERNWAECHTER = resolve(import.meta.dirname, "../gemeinsam/elternwaechter.mjs");
const QUELLE = [
  "const stryMutAct_9fa48 = () => false;",
  "export function eins() {",
  '  return stryMutAct_9fa48("1") ? 0 : 1;',
  "}",
  "export function zwei() {",
  '  return stryMutAct_9fa48("2") ? 0 : 2;',
  "}",
  "",
].join("\n");
const TESTLAUF = [
  'import { appendFileSync } from "node:fs";',
  "const datei = process.argv[3];",
  'appendFileSync("ausgefuehrt.txt", datei + "\\n");',
  'const quelle = await import("../src/quelle.mjs");',
  'if (datei === "test/eins.test.js") quelle.eins();',
  'if (datei === "test/zwei.test.js") quelle.zwei();',
  'process.exitCode = datei === "test/eins.test.js" && process.env.__STRYKER_ACTIVE_MUTANT__ === "1" ? 1 : 0;',
  "",
].join("\n");

async function mitOrdner(ablauf) {
  const ordner = mkdtempSync(join(tmpdir(), "mutation-zeilen-"));
  try {
    return await ablauf(ordner);
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Ein Mutant gilt als ausgeführt, wenn der Test seinen Schutzaufruf erreicht, und sonst nicht", async () => {
  await mitOrdner(async (ordner) => {
    const quelle = join(ordner, "quelle.mjs");
    writeFileSync(quelle, QUELLE);
    writeFileSync(join(ordner, "test.mjs"), 'import { eins } from "./quelle.mjs";\neins();\n');
    const abdeckung = join(ordner, "abdeckung");
    const lauf = spawnSync(process.execPath, [join(ordner, "test.mjs")], { env: { ...process.env, NODE_V8_COVERAGE: abdeckung } });
    assert.equal(lauf.status, 0);
    const prozesse = readdirSync(abdeckung).map((name) => JSON.parse(readFileSync(join(abdeckung, name), "utf8")).result);
    assert.deepEqual(ausgefuehrteStellen(prozesse, schutzOrte([quelle])), ["1"]);
  });
});

function aufbauen(ordner, abdeckung = {}) {
  mkdirSync(join(ordner, "src"));
  mkdirSync(join(ordner, "test"));
  writeFileSync(join(ordner, "src/quelle.mjs"), QUELLE);
  writeFileSync(join(ordner, "test/testbaenke-run.mjs"), TESTLAUF);
  for (const datei of ["eins", "zwei", "keins"]) writeFileSync(join(ordner, `test/${datei}.test.js`), "");
  const plan = { frist: Date.now() + 600_000, tests: ["test/eins.test.js", "test/keins.test.js", "test/zwei.test.js"], dateien: ["src/quelle.mjs"], eingebettete: {}, abdeckung, protokoll: join(ordner, "protokoll.jsonl"), basisRot: join(ordner, "basis-rot.json") };
  writeFileSync(join(ordner, "plan.json"), JSON.stringify(plan));
  return plan;
}

function mutantLauf(ordner, mutant) {
  spawnSync(process.execPath, [PRUEFEN, "mutant"], { cwd: ordner, env: { ...process.env, TEIL: "0", TEILE: "1", __STRYKER_ACTIVE_MUTANT__: mutant, MUTATION_PLAN: join(ordner, "plan.json") } });
  const zeilen = readFileSync(join(ordner, "protokoll.jsonl"), "utf8").trim().split("\n");
  const { dauer, ...urteil } = JSON.parse(zeilen.at(-1));
  assert.equal(typeof dauer, "number");
  return urteil;
}

const MESS_TESTDATEIEN = {
  "test/eins.test.js": ['import { test } from "node:test";', 'import { eins } from "../src/quelle.mjs";', 'test("eins", () => {', "  eins();", "});", ""].join("\n"),
  "test/zwei.test.js": ['import { test } from "node:test";', 'import { zwei } from "../src/quelle.mjs";', 'test("zwei", () => {', "  zwei();", "});", ""].join("\n"),
  "test/keins.test.js": ['import { test } from "node:test";', 'import "../src/quelle.mjs";', 'test("keins", () => {});', ""].join("\n"),
};
const MUTANTEN_DER_QUELLE = ["1", "2"];

function messbar(ordner) {
  writeFileSync(join(ordner, "package.json"), JSON.stringify({ type: "module" }));
  for (const [datei, inhalt] of Object.entries(MESS_TESTDATEIEN)) writeFileSync(join(ordner, datei), inhalt);
  writeFileSync(join(ordner, "src/quelle.mjs"), "export {};\n");
  imRepo(ordner, "init", "-q");
  imRepo(ordner, "add", "--", ".");
  imRepo(ordner, "commit", "-q", "-m", "basis");
  writeFileSync(join(ordner, "src/quelle.mjs"), QUELLE);
  return String(imRepo(ordner, "rev-parse", "HEAD")).trim();
}

async function messen(ordner, teile = [Object.keys(MESS_TESTDATEIEN)]) {
  const basis = messbar(ordner);
  const ablage = join(ordner, "testlauf");
  const laeufe = [];
  for (const [index, dateien] of teile.entries()) laeufe.push(await testlaufMessen({ repo: ordner, basis, dateien, ablage, teil: index + 1 }));
  for (const lauf of laeufe) assert.equal(lauf.status, 0, lauf.ausgabe);
  const { abdeckung } = await abdeckungImPlan({ repo: ordner, basis, arbeit: join(ordner, "plan-arbeit"), ablage, mutanten: MUTANTEN_DER_QUELLE.map((kennung) => ({ datei: "src/quelle.mjs", kennung })) });
  return { abdeckung, teile: laeufe.map(({ abdeckung: datei }) => datei) };
}

function enthaeltGemessen(abdeckung) {
  for (const [datei, kennungen] of Object.entries(GEMESSEN)) {
    for (const kennung of kennungen) assert.ok(abdeckung[datei] === null || abdeckung[datei]?.includes(kennung), `${datei} führt laut neuer Zuordnung mindestens den Mutanten ${kennung} aus wie in der bisherigen Messung`);
  }
}

function imRepo(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))) });
}

function ausgefuehrt(ordner) {
  const zaehler = {};
  const datei = join(ordner, "ausgefuehrt.txt");
  for (const name of existsSync(datei) ? readFileSync(datei, "utf8").trim().split("\n") : []) zaehler[name] = (zaehler[name] ?? 0) + 1;
  return zaehler;
}

const GEMESSEN = { "test/eins.test.js": ["1"], "test/zwei.test.js": ["2"], "test/keins.test.js": [] };

test("Ein Mutant in einer Zeile, die nur eine Testdatei ausführt, wird von genau dieser getötet; keine andere läuft", async () => {
  await mitOrdner(async (ordner) => {
    aufbauen(ordner, GEMESSEN);
    assert.deepEqual(mutantLauf(ordner, "1"), { id: "1", ergebnis: "getötet", test: "test/eins.test.js", laeufe: 2 });
    assert.deepEqual(ausgefuehrt(ordner), { "test/eins.test.js": 2 });
  });
});

test("Ein Mutant, den die Testdatei mit seiner Zeile nicht tötet, überlebt; die anderen Dateien laufen nicht", async () => {
  await mitOrdner(async (ordner) => {
    aufbauen(ordner, GEMESSEN);
    assert.deepEqual(mutantLauf(ordner, "2"), { id: "2", ergebnis: "überlebt", unbemerkt: true, laeufe: 1 });
    assert.deepEqual(ausgefuehrt(ordner), { "test/zwei.test.js": 1 });
  });
});

test("Eine Zeile, die keine Testdatei ausführt, überlebt, ohne dass eine Testdatei läuft", async () => {
  await mitOrdner(async (ordner) => {
    aufbauen(ordner, GEMESSEN);
    assert.deepEqual(mutantLauf(ordner, "9"), { id: "9", ergebnis: "überlebt", unbemerkt: true, laeufe: 0 });
    assert.deepEqual(ausgefuehrt(ordner), {});
  });
});

test("Eine Testdatei ohne Abdeckung oder mit null zählt als alles und läuft für jeden Mutanten", async () => {
  await mitOrdner(async (ordner) => {
    aufbauen(ordner, { "test/eins.test.js": null });
    assert.deepEqual(mutantLauf(ordner, "2"), { id: "2", ergebnis: "überlebt", unbemerkt: true, laeufe: 3 });
    assert.deepEqual(ausgefuehrt(ordner), { "test/eins.test.js": 1, "test/keins.test.js": 1, "test/zwei.test.js": 1 });
  });
});

test("Passt eine Testdatei nicht mehr ins Zeitbudget, heißt der unbemerkte Mutant „nicht zu Ende geprüft, 2 von 3 Tests“", async () => {
  await mitOrdner(async (ordner) => {
    const plan = aufbauen(ordner);
    writeFileSync(join(ordner, "plan.json"), JSON.stringify({ ...plan, dauer: { "test/keins.test.js": 86_400_000 } }));
    assert.deepEqual(mutantLauf(ordner, "2"), { id: "2", ergebnis: "nicht zu Ende geprüft, 2 von 3 Tests", unbemerkt: true, laeufe: 2 });
    assert.deepEqual(ausgefuehrt(ordner), { "test/eins.test.js": 1, "test/zwei.test.js": 1 });
  });
});

test("Ein Mutant, den nur eine Testdatei tötet, die ihn laut Abdeckung ausführt, bleibt getötet, auch wenn Dateien davor ihn nicht ausführen", async () => {
  await mitOrdner(async (ordner) => {
    aufbauen(ordner, GEMESSEN);
    const { abdeckung } = await messen(ordner);
    enthaeltGemessen(abdeckung);
    const plan = JSON.parse(readFileSync(join(ordner, "plan.json"), "utf8"));
    writeFileSync(join(ordner, "plan.json"), JSON.stringify({ ...plan, abdeckung }));
    const { ergebnis, test: toetend } = mutantLauf(ordner, "1");
    assert.deepEqual({ ergebnis, test: toetend }, { ergebnis: "getötet", test: "test/eins.test.js" });
  });
});

test("Zählen und Teil nennen denselben Mutanten gleich: Die Abdeckung eines Teils ist nach den Schutzaufrufen der Quelle benannt, die der Mutantenlauf liest", async () => {
  await mitOrdner(async (ordner) => {
    const plan = aufbauen(ordner);
    const orte = Object.keys(schutzOrte([join(ordner, plan.dateien[0])]));
    const { abdeckung } = await messen(ordner);
    assert.deepEqual(orte.sort(), MUTANTEN_DER_QUELLE);
    assert.deepEqual([...new Set(Object.values(abdeckung).flat())].sort(), orte);
  });
});

test("Die Messung eines Sechstels deckt nur dessen Testdateien ab; alle Teile zusammen jede einmal", async () => {
  await mitOrdner(async (ordner) => {
    aufbauen(ordner);
    const { abdeckung, teile } = await messen(ordner, [["test/eins.test.js"], ["test/keins.test.js"], ["test/zwei.test.js"]]);
    const jeTeil = teile.map((teil) => Object.keys(GEMESSEN).filter((datei) => eintrag(teil, datei) !== undefined));
    assert.deepEqual(jeTeil, [["test/eins.test.js"], ["test/keins.test.js"], ["test/zwei.test.js"]]);
    assert.deepEqual(Object.keys(abdeckung).sort(), Object.keys(GEMESSEN).sort());
    enthaeltGemessen(abdeckung);
  });
});

test("Ein Import mit Query oder Hash zählt als dieselbe Datei", () => {
  const skript = (url) => [{ url, functions: [{ ranges: [{ startOffset: 0, endOffset: 99, count: 1 }] }] }];
  const orte = { 1: { datei: "/quelle.mjs", offset: 5 } };
  for (const url of ["file:///quelle.mjs?x", "file:///quelle.mjs#y", "file:///quelle.mjs?x=1#y"]) assert.deepEqual(ausgefuehrteStellen([skript(url)], orte), ["1"]);
  assert.deepEqual(ausgefuehrteStellen([skript("file:///quelle.mjs2?x")], orte), []);
});

test("Eine Zeile, die nur ein vom Elternwächter sanft beendeter Kindprozess mit frischer Umgebung ausführt, zählt als ausgeführt", async () => {
  const ordner = mkdtempSync(join(tmpdir(), "mutation-zeilen-"));
  try {
    const quelle = join(ordner, "quelle.mjs");
    writeFileSync(quelle, QUELLE);
    const eintrag = join(ordner, "kind.mjs");
    writeFileSync(eintrag, [`import { starteElternwaechter } from ${JSON.stringify(ELTERNWAECHTER)};`, "starteElternwaechter({ sanft: true });", 'const { eins } = await import("./quelle.mjs?x");', "eins();", 'process.stdout.write("bereit");', "setInterval(() => {}, 1000);", ""].join("\n"));
    const abdeckung = join(ordner, "abdeckung");
    const kind = spawn(process.execPath, [eintrag], { env: { PATH: process.env.PATH, NODE_V8_COVERAGE: abdeckung }, stdio: ["pipe", "pipe", "ignore"] });
    kind.stdout.once("data", () => kind.stdin.end());
    const [code, signal] = await once(kind, "exit");
    assert.equal(signal, null);
    assert.equal(code, 143);
    const prozesse = readdirSync(abdeckung).map((name) => JSON.parse(readFileSync(join(abdeckung, name), "utf8")).result);
    assert.deepEqual(ausgefuehrteStellen(prozesse, schutzOrte([quelle])), ["1"]);
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
});

import { basisRotZeilen, mutantReihenfolge, mutationUrteil } from "../../tools/pruefen.mjs";

const TESTLAUF_KONTROLLE = [
  'import { appendFileSync, readFileSync } from "node:fs";',
  "const datei = process.argv[3];",
  'appendFileSync("ausgefuehrt.txt", datei + "\\n");',
  'const quelle = await import("../src/quelle.mjs");',
  "quelle.eins();",
  "const mutant = process.env.__STRYKER_ACTIVE_MUTANT__;",
  'let rot = datei === "test/rot.test.js" || mutant === "1";',
  'if (datei === "test/wackel.test.js" && !mutant) {',
  '  appendFileSync("kontrollen.txt", "x");',
  '  rot = readFileSync("kontrollen.txt", "utf8").length === 1;',
  "}",
  "process.exitCode = rot ? 1 : 0;",
  "",
].join("\n");

function aufbauenMitKontrolle(ordner, tests) {
  const plan = { ...aufbauen(ordner), tests };
  writeFileSync(join(ordner, "plan.json"), JSON.stringify(plan));
  writeFileSync(join(ordner, "test/testbaenke-run.mjs"), TESTLAUF_KONTROLLE);
}

test("Ein Mutant, den nur ein zuvor einmal wackelnder Test tötet, wird getötet", async () => {
  await mitOrdner(async (ordner) => {
    aufbauenMitKontrolle(ordner, ["test/wackel.test.js"]);
    assert.deepEqual(mutantLauf(ordner, "1"), { id: "1", ergebnis: "getötet", test: "test/wackel.test.js", laeufe: 3 });
    assert.equal(ausgefuehrt(ordner)["test/wackel.test.js"], 3);
  });
});

test("Eine Testdatei, die zweimal ohne Mutant rot ist, fliegt mit Logzeile für den Rest des Jobs raus; jeder weitere Mutant nennt sie als ausgeschlossen statt „überlebt“", async () => {
  await mitOrdner(async (ordner) => {
    aufbauenMitKontrolle(ordner, ["test/rot.test.js", "test/zwei.test.js"]);
    const erster = mutantLauf(ordner, "2");
    assert.deepEqual(erster, { id: "2", ergebnis: "nicht zu Ende geprüft, 1 von 2 Tests, 1 ausgeschlossen, weil schon ohne Fehler rot", unbemerkt: true, ausgeschlossen: ["test/rot.test.js"], laeufe: 4 });
    assert.deepEqual(basisRotZeilen({ schluessel: "src/quelle.mjs:6/2", ...erster }), ["Basis rot: test/rot.test.js war bei src/quelle.mjs:6/2 zweimal ohne Mutant rot und ist für den Rest des Jobs ausgeschlossen"]);
    assert.equal(ausgefuehrt(ordner)["test/rot.test.js"], 3);
    assert.deepEqual(mutantLauf(ordner, "9"), { id: "9", ergebnis: "nicht zu Ende geprüft, 1 von 2 Tests, 1 ausgeschlossen, weil schon ohne Fehler rot", unbemerkt: true, laeufe: 1 });
    assert.equal(ausgefuehrt(ordner)["test/rot.test.js"], 3);
  });
});

test("Die Reihenfolge je Mutant: geänderte Testdateien zuerst, dann nach Treffern der Mutantenzeile", async () => {
  await mitOrdner(async (ordner) => {
    const [alpha, beta, ohne, geaendert] = ["alpha.test.js", "beta.test.js", "ohne.test.js", "geaendert.test.js"].map((name) => join(ordner, name));
    writeFileSync(alpha, 'assert("alpha-text");');
    writeFileSync(beta, 'assert("beta-text");');
    writeFileSync(ohne, "");
    writeFileSync(geaendert, "");
    const plan = { tests: [ohne, beta, alpha, geaendert], geaendert: [geaendert] };
    assert.deepEqual(mutantReihenfolge(plan, '  return stryMutAct_9fa48("1") ? "" : (stryCov_9fa48("1"), "alpha-text");'), [geaendert, alpha, beta, ohne]);
    assert.deepEqual(mutantReihenfolge(plan, '  return stryMutAct_9fa48("2") ? "" : (stryCov_9fa48("2"), "beta-text");'), [geaendert, beta, alpha, ohne]);
    assert.deepEqual(mutantReihenfolge({ tests: [beta, alpha] }, "stryMutAct_9fa48"), [alpha, beta]);
  });
});

test("Namen in einer echt instrumentierten Zeile mit zwei Schutzaufrufen sind Merkmale", async () => {
  await mitOrdner(async (ordner) => {
    const [leer, mit] = ["aaa.test.js", "mit.test.js"].map((name) => join(ordner, name));
    writeFileSync(leer, "");
    writeFileSync(mit, "normalized");
    const zeile = '  if (stryMutAct_9fa48("3") ? normalized !== "true" : (stryCov_9fa48("3"), normalized === "true")) return 1;';
    assert.deepEqual(mutantReihenfolge({ tests: [leer, mit] }, zeile), [mit, leer]);
  });
});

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

const QUELLE_MERKMAL = [QUELLE, "export function drei() {", '  return stryMutAct_9fa48("3") ? "" : "zeilen-merkmal";', "}", ""].join("\n");
const TESTLAUF_REIHENFOLGE = [
  'import { appendFileSync, readFileSync } from "node:fs";',
  "const datei = process.argv[3];",
  'appendFileSync("ausgefuehrt.txt", datei + "\\n");',
  'const quelle = await import("../src/quelle.mjs");',
  "quelle.drei();",
  "const mutant = process.env.__STRYKER_ACTIVE_MUTANT__;",
  'const vierteFruehereDateiGestartet = () => readFileSync("ausgefuehrt.txt", "utf8").split("\\n").filter((name) => name.startsWith("test/a")).length > 3;',
  'if (mutant && datei !== "test/z-treffer.test.js") await new Promise((bisEinUeberzaehligerLaufStartet) => { const takt = setInterval(() => vierteFruehereDateiGestartet() && (clearInterval(takt), bisEinUeberzaehligerLaufStartet()), 10); });',
  'process.exitCode = mutant && datei === "test/z-treffer.test.js" ? 1 : 0;',
  "",
].join("\n");

test("Die Zeile des Mutanten bestimmt, welche Testdateien zuerst laufen: Die Datei mit ihrem Merkmal steht vor vier früheren Namen", async () => {
  await mitOrdner(async (ordner) => {
    const plan = aufbauen(ordner);
    const tests = [...[1, 2, 3, 4, 5].map((nummer) => `test/a${nummer}.test.js`), "test/z-treffer.test.js"];
    writeFileSync(join(ordner, "src/quelle.mjs"), QUELLE_MERKMAL);
    writeFileSync(join(ordner, "test/testbaenke-run.mjs"), TESTLAUF_REIHENFOLGE);
    for (const datei of tests) writeFileSync(join(ordner, datei), datei.includes("treffer") ? '// prüft "zeilen-merkmal"\n' : "");
    writeFileSync(join(ordner, "plan.json"), JSON.stringify({ ...plan, tests }));
    assert.deepEqual(mutantLauf(ordner, "3"), { id: "3", ergebnis: "getötet", test: "test/z-treffer.test.js", laeufe: 5 });
    const FRUEHERE_DREI = ["test/a1.test.js", "test/a2.test.js", "test/a3.test.js"];
    assert.deepEqual(Object.keys(ausgefuehrt(ordner)).sort().filter((datei) => !FRUEHERE_DREI.includes(datei)), ["test/z-treffer.test.js"]);
  });
});

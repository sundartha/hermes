import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { eintrag, saubereUmgebung } from "../helpers/abdeckung-im-plan.mjs";

const TESTLAUF = resolve(import.meta.dirname, "../../test/testbaenke-run.mjs");
const ZEITGRENZE_MS = 240_000;
const EIGENE_MESSVARIABLEN = ["TESTABDECKUNG_ARBEIT", "TESTABDECKUNG_TESTDATEI"];
const VORLADEN_DER_MESSUNG = "abdeckung-vorladen.mjs";

const QUELLE = ["export function eins(wert) {", "  return wert + 1;", "}", ""].join("\n");

const INNERE_TESTDATEIEN = {
  "test/innen-eins.test.js": ['import { test } from "node:test";', 'import { eins } from "../src/quelle.mjs";', 'test("innen eins", () => {', "  eins(1);", "});", ""],
  "test/innen-im-kind.test.js": [
    'import assert from "node:assert/strict";',
    'import { spawnSync } from "node:child_process";',
    'import { resolve } from "node:path";',
    'import { test } from "node:test";',
    'import { pathToFileURL } from "node:url";',
    'test("innen im Kindprozess", () => {',
    '  const adresse = pathToFileURL(resolve("src/quelle.mjs")).href;',
    '  const kind = spawnSync(process.execPath, ["--input-type=module", "-e", `const { eins } = await import(${JSON.stringify(adresse)}); eins(1);`], { encoding: "utf8" });',
    "  assert.equal(kind.status, 0, kind.stderr);",
    "});",
    "",
  ],
};

const STARTET_TESTLAUF = [
  'import assert from "node:assert/strict";',
  'import { spawnSync } from "node:child_process";',
  'import { readFileSync, writeFileSync } from "node:fs";',
  'import { test } from "node:test";',
  `const TESTLAUF = ${JSON.stringify(TESTLAUF)};`,
  'test("startet selbst einen gemessenen Testlauf", () => {',
  '  const innen = JSON.parse(readFileSync("innen.json", "utf8"));',
  '  const eigene = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT"));',
  '  const lauf = spawnSync(process.execPath, [TESTLAUF, "regression", ...innen.dateien], { cwd: innen.repo, encoding: "utf8", env: { ...eigene, BASIS: innen.basis, TESTABDECKUNG_DATEI: innen.ziel } });',
  '  writeFileSync("innen-ausgabe.txt", lauf.stdout + lauf.stderr);',
  "  assert.equal(lauf.status, 0, lauf.stdout + lauf.stderr);",
  "});",
  "",
];

const STARTET_KIND = [
  'import { spawnSync } from "node:child_process";',
  'import { writeFileSync } from "node:fs";',
  'import { test } from "node:test";',
  'test("startet ein Kind mit der eigenen Umgebung", () => {',
  '  const kind = spawnSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify(process.env))"], { encoding: "utf8", env: { ...process.env } });',
  '  writeFileSync("kind-umgebung.json", kind.stdout);',
  "});",
  "",
];

const AEUSSERE_TESTDATEIEN = { "test/startet-testlauf.test.js": STARTET_TESTLAUF, "test/startet-kind.test.js": STARTET_KIND };

const ordner = [];
after(() => {
  for (const pfad of ordner) rmSync(pfad, { recursive: true, force: true });
});

function imRepo(repo, ...argumente) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...argumente], { cwd: repo, env: saubereUmgebung(), encoding: "utf8" }).trim();
}

function legeAn(wurzel, pfad, inhalt) {
  mkdirSync(dirname(join(wurzel, pfad)), { recursive: true });
  writeFileSync(join(wurzel, pfad), inhalt);
}

function repoMitGeaenderterQuelle(repo, testdateien) {
  mkdirSync(repo, { recursive: true });
  imRepo(repo, "init", "-q");
  legeAn(repo, "package.json", JSON.stringify({ type: "module" }));
  legeAn(repo, "src/quelle.mjs", "export {};\n");
  for (const [pfad, zeilen] of Object.entries(testdateien)) legeAn(repo, pfad, zeilen.join("\n"));
  imRepo(repo, "add", "--", ".");
  imRepo(repo, "commit", "-q", "-m", "basis");
  const basis = imRepo(repo, "rev-parse", "HEAD");
  legeAn(repo, "src/quelle.mjs", QUELLE);
  imRepo(repo, "add", "--", ".");
  imRepo(repo, "commit", "-q", "-m", "pr");
  return basis;
}

const lesen = (pfad) => (existsSync(pfad) ? JSON.parse(readFileSync(pfad, "utf8")) : undefined);

async function gemessenerAeussererLauf() {
  const arbeit = realpathSync(mkdtempSync(join(tmpdir(), "abdeckung-eigene-laeufe-")));
  ordner.push(arbeit);
  const innen = { repo: join(arbeit, "innen"), dateien: Object.keys(INNERE_TESTDATEIEN), ziel: join(arbeit, "innen-ablage/abdeckung-1.json") };
  innen.basis = repoMitGeaenderterQuelle(innen.repo, INNERE_TESTDATEIEN);
  mkdirSync(dirname(innen.ziel), { recursive: true });
  const repo = join(arbeit, "aussen");
  const basis = repoMitGeaenderterQuelle(repo, AEUSSERE_TESTDATEIEN);
  writeFileSync(join(repo, "innen.json"), JSON.stringify(innen));
  const anderesVorladen = join(arbeit, "anderes-vorladen.mjs");
  writeFileSync(anderesVorladen, "export {};\n");
  const ziel = join(arbeit, "aussen-ablage/abdeckung-1.json");
  mkdirSync(dirname(ziel), { recursive: true });
  const anderesEintrag = `--import=${pathToFileURL(anderesVorladen).href}`;
  const umgebung = saubereUmgebung({ NODE_ENV: "test", BASIS: basis, TESTABDECKUNG_DATEI: ziel, NODE_OPTIONS: anderesEintrag });
  const lauf = await skriptLauf("testbaenke-run.mjs regression", [process.execPath, TESTLAUF, "regression", ...Object.keys(AEUSSERE_TESTDATEIEN)], { cwd: repo, env: umgebung });
  const protokoll = join(repo, ".pruefung/regression.log");
  const innenAusgabe = join(repo, "innen-ausgabe.txt");
  const ausgabe = [lauf.stdout, lauf.stderr, existsSync(protokoll) ? readFileSync(protokoll, "utf8") : "", existsSync(innenAusgabe) ? readFileSync(innenAusgabe, "utf8") : ""].join("");
  return { ausgabe, anderesEintrag, innen: lesen(innen.ziel), aussen: lesen(ziel), kind: lesen(join(repo, "kind-umgebung.json")) };
}

let stand;
const gemessen = () => (stand ??= gemessenerAeussererLauf());

const hatMessung = (abdeckung, datei) => {
  const wert = eintrag(abdeckung, datei);
  return wert !== undefined && wert !== null;
};

test("Startet eine gemessene Testdatei selbst einen gemessenen Testlauf, hat dessen Abdeckungsdatei eine Messung je grüner innerer Testdatei und die äußere eine für die startende Testdatei", { timeout: ZEITGRENZE_MS }, async () => {
  const { innen, aussen, ausgabe } = await gemessen();
  assert.ok(innen !== undefined, `Der innere Testlauf schreibt seine Abdeckungsdatei: ${ausgabe.slice(-2000)}`);
  for (const datei of Object.keys(INNERE_TESTDATEIEN)) {
    assert.ok(hatMessung(innen, datei), `Die grüne innere Testdatei ${datei} hat in der inneren Abdeckungsdatei eine Messung, die äußere Messung erreicht den inneren Lauf nicht: ${ausgabe.slice(-2000)}`);
  }
  assert.ok(aussen !== undefined, `Der äußere Testlauf schreibt seine Abdeckungsdatei: ${ausgabe.slice(-2000)}`);
  assert.ok(hatMessung(aussen, "test/startet-testlauf.test.js"), `Die startende Testdatei hat in der äußeren Abdeckungsdatei eine Messung: ${ausgabe.slice(-2000)}`);
});

test("Ein Kind, das eine gemessene Testdatei mit ihrer Umgebung startet, erbt keine Messvariable und nicht das Vorladen der Messung; andere NODE_OPTIONS und NODE_V8_COVERAGE für die Messung der Kinder bleiben", { timeout: ZEITGRENZE_MS }, async () => {
  const { kind, aussen, anderesEintrag, ausgabe } = await gemessen();
  assert.ok(kind !== undefined, `Die Testdatei hat die Umgebung ihres Kindes festgehalten: ${ausgabe.slice(-2000)}`);
  for (const name of EIGENE_MESSVARIABLEN) {
    assert.equal(kind[name], undefined, `Das Kind der Testdatei erbt die Messvariable ${name} nicht`);
  }
  assert.ok(!(kind.NODE_OPTIONS ?? "").includes(VORLADEN_DER_MESSUNG), `NODE_OPTIONS des Kindes lädt ${VORLADEN_DER_MESSUNG} nicht mehr: ${kind.NODE_OPTIONS}`);
  assert.ok((kind.NODE_OPTIONS ?? "").includes(anderesEintrag), `Der andere Eintrag in NODE_OPTIONS bleibt beim Kind erhalten: ${kind.NODE_OPTIONS}`);
  assert.ok(kind.NODE_V8_COVERAGE, "Das Kind bekommt NODE_V8_COVERAGE, damit seine Ausführung für die Testdatei zählt");
  assert.ok(hatMessung(aussen, "test/startet-kind.test.js"), `Die Testdatei, die das Kind startet, hat in der äußeren Abdeckungsdatei eine Messung: ${ausgabe.slice(-2000)}`);
});

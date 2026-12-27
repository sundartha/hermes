import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const GESTELLTE_UHR = resolve(import.meta.dirname, "gestellte-uhr.mjs");
const ZEITGRENZE_MS = 120_000;
const FRIST_MS = 60_000;
const DATEIEN = Array.from({ length: 12 }, (_, nummer) => `test/haengt-${nummer}.test.js`);
const TESTLAUF = [
  'import { mkdirSync, renameSync, writeFileSync } from "node:fs";',
  'import { connect } from "node:net";',
  "const datei = process.argv[3];",
  "function alsErste() {",
  "  try {",
  '    mkdirSync("schon-gemeldet");',
  "    return true;",
  "  } catch {",
  "    return false;",
  "  }",
  "}",
  'if (process.env.__STRYKER_ACTIVE_MUTANT__ === "1") {',
  "  const unfertig = `unfertig-${process.pid}.txt`;",
  "  writeFileSync(unfertig, String(process.pid));",
  '  renameSync(unfertig, `pid-${datei.replaceAll("/", "_")}.txt`);',
  "  setInterval(() => {}, 1000);",
  "  if (alsErste()) {",
  `    connect("uhr").on("error", () => {}).write("${FRIST_MS}");`,
  "  }",
  "} else {",
  "  process.exitCode = 0;",
  "}",
  "",
].join("\n");

const pidDateien = (ordner) => readdirSync(ordner).filter((name) => name.startsWith("pid-"));

function lebt(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (fehler) {
    return fehler.code === "EPERM";
  }
}

test("Gibt es mehr Testdateien als Arbeiter und hängen alle, nennt der Aufruf an der Frist jede gerade laufende Datei in liefNoch", { timeout: ZEITGRENZE_MS }, async () => {
  const ordner = mkdtempSync(join(tmpdir(), "mutation-frist-alle-"));
  try {
    mkdirSync(join(ordner, "test"));
    writeFileSync(join(ordner, "test/testbaenke-run.mjs"), TESTLAUF);
    const protokoll = join(ordner, "protokoll.jsonl");
    const plan = { frist: FRIST_MS, tests: DATEIEN, dateien: [], eingebettete: {}, abdeckung: {}, protokoll, basisRot: join(ordner, "basis-rot.json") };
    writeFileSync(join(ordner, "plan.json"), JSON.stringify(plan));
    const { ausgabe } = await skriptLauf("pruefen.mjs mutant", [process.execPath, "--import", GESTELLTE_UHR, PRUEFEN, "mutant"], { cwd: ordner, env: { ...process.env, TEIL: "0", TEILE: "1", __STRYKER_ACTIVE_MUTANT__: "1", MUTATION_PLAN: join(ordner, "plan.json") } });
    assert.equal(existsSync(protokoll), true, `der Aufruf endet nicht von selbst an der Frist: ${ausgabe}`);
    const zeilen = readFileSync(protokoll, "utf8").trim().split("\n").map((zeile) => JSON.parse(zeile));
    assert.equal(zeilen.length, 1);
    assert.equal(zeilen[0].ergebnis, "nicht zu Ende geprüft, 0 von 12 Tests, Frist abgelaufen");
    const gestartet = DATEIEN.filter((datei) => existsSync(join(ordner, `pid-${datei.replaceAll("/", "_")}.txt`)));
    assert.ok(gestartet.length > 0, "es lief keine Datei");
    const genannt = zeilen[0].liefNoch.map(({ datei }) => datei);
    assert.equal(new Set(genannt).size, genannt.length);
    assert.ok(genannt.length > 1 && genannt.length < DATEIEN.length, `mehrere Dateien laufen gleichzeitig, aber nicht alle: ${genannt.join(", ")}`);
    assert.deepEqual(gestartet.filter((datei) => !genannt.includes(datei)), [], "eine laufende Datei fehlt in liefNoch");
    for (const name of pidDateien(ordner)) assert.equal(lebt(Number(readFileSync(join(ordner, name), "utf8"))), false);
  } finally {
    for (const name of pidDateien(ordner)) {
      const pid = Number(readFileSync(join(ordner, name), "utf8"));
      if (pid > 0 && lebt(pid)) process.kill(pid, "SIGKILL");
    }
    rmSync(ordner, { recursive: true, force: true });
  }
});

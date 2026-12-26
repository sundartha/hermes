import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { warteAufErgebnis } from "../gemeinsam/instanz-ausgabe.js";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import * as gruppe from "../gemeinsam/testgruppe.mjs";

const TESTLAUF = resolve(import.meta.dirname, "../testbaenke-run.mjs");
const GRUEN = 'import { test } from "node:test";\ntest("gruen", () => {});\n';
const TESTFRIST = { timeout: 120_000 };

function haengtAn(pfad) {
  return `import { connect } from "node:net";\nconnect(${JSON.stringify(pfad)});\nsetInterval(() => {}, 1000);\n`;
}

function umgebung(zusatz = {}) {
  const basis = { ...process.env, NODE_TEST_CONTEXT: undefined, ...zusatz };
  for (const name of ["GITHUB_ACTIONS", "HERMES_LOKAL_SCHWER", "TEST_TIEFE", "HERMES_AUFRUFER_PID"]) delete basis[name];
  return basis;
}

async function mitHaengendemLauf(t, zusatz, pruefe) {
  const ordner = mkdtempSync(join(tmpdir(), "lokaler-lauf-"));
  const server = createServer();
  try {
    server.listen(join(ordner, "s"));
    await once(server, "listening");
    const datei = join(ordner, "haengt.test.js");
    writeFileSync(datei, haengtAn(join(ordner, "s")));
    const verbunden = once(server, "connection");
    const lauf = spawn("node", [TESTLAUF, "regression", datei], { cwd: ordner, env: umgebung(zusatz), stdio: ["ignore", "ignore", "pipe"] });
    let fehlerausgabe = "";
    lauf.stderr.on("data", (stueck) => (fehlerausgabe += stueck));
    const gestartet = () => warteAufErgebnis(() => `Start der Testdatei ${datei}`, () => verbunden, t.signal);
    const keineTestdateiMehr = () => warteAufErgebnis(() => `Ende der Testdatei ${datei}`, () => new Promise((fertig) => server.close(fertig)), t.signal);
    await pruefe({ ordner, lauf, gestartet, keineTestdateiMehr, fehler: () => fehlerausgabe });
  } finally {
    server.close();
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Zeitgrenze: Standard 10 Minuten, Umgebung verkürzt, Meldung nennt Grenze und Datei", () => {
  assert.equal(gruppe.zeitgrenzeMinuten({}), 10);
  assert.equal(gruppe.zeitgrenzeMinuten({ HERMES_ZEITGRENZE_MINUTEN: "0.5" }), 0.5);
  const meldung = gruppe.grenzmeldung(10, ["--test", "--test-reporter=tap", "/a/b.test.js"]);
  assert.match(meldung, /10 Minuten/);
  assert.match(meldung, /\/a\/b\.test\.js/);
  assert.doesNotMatch(meldung, /--test/);
});

test("Ein hängender lokaler Testlauf wird nach der Zeitgrenze samt Gruppe beendet und endet rot", TESTFRIST, async (t) => {
  await mitHaengendemLauf(t, { HERMES_ZEITGRENZE_MINUTEN: "0.03" }, async ({ lauf, keineTestdateiMehr, fehler }) => {
    const [status] = await once(lauf, "close");
    assert.equal(status, 1);
    assert.match(fehler(), /Zeitgrenze von 0\.03 Minuten/);
    assert.match(fehler(), /haengt\.test\.js/);
    await keineTestdateiMehr();
  });
});

test("Endet der Elternprozess per SIGKILL, endet auch die Gruppe des Testlaufs", TESTFRIST, async (t) => {
  await mitHaengendemLauf(t, {}, async ({ lauf, gestartet, keineTestdateiMehr }) => {
    await gestartet();
    lauf.kill("SIGKILL");
    await keineTestdateiMehr();
  });
});

test("Ein zweiter lokaler Testlauf im selben Ordner wird sofort abgewiesen, solange der erste lebt", TESTFRIST, async (t) => {
  await mitHaengendemLauf(t, {}, async ({ ordner, lauf, gestartet, keineTestdateiMehr }) => {
    await gestartet();
    const gruen = join(ordner, "gruen.test.js");
    writeFileSync(gruen, GRUEN);
    const zweiter = await skriptLauf("zweiter Testlauf", ["node", TESTLAUF, "regression", gruen], { cwd: ordner, env: umgebung() });
    assert.equal(zweiter.status, 1);
    assert.match(zweiter.stderr, new RegExp(`läuft schon \\(PID ${lauf.pid}`));
    lauf.kill("SIGKILL");
    await keineTestdateiMehr();
  });
});

test("Mit der Sperre eines toten Vorgängers läuft der Testlauf und gibt die Sperre danach frei", TESTFRIST, async () => {
  const ordner = mkdtempSync(join(tmpdir(), "lokaler-lauf-"));
  try {
    const tot = spawnSync("node", ["-e", ""]).pid;
    spawnSync("mkdir", ["-p", join(ordner, ".pruefung")]);
    writeFileSync(join(ordner, ".pruefung", "lauf.pid"), String(tot));
    const datei = join(ordner, "gruen.test.js");
    writeFileSync(datei, GRUEN);
    const lauf = await skriptLauf("Testlauf nach totem Vorgänger", ["node", TESTLAUF, "regression", datei], { cwd: ordner, env: umgebung() });
    assert.equal(lauf.status, 0);
    assert.equal(existsSync(join(ordner, ".pruefung", "lauf.pid")), false);
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
});

const LANGE_LISTE = 25;
const GESPERRT = 3;
const NUR_AUF_GITHUB = /läuft nur auf GitHub Actions/;

function schreibtMarke(marke) {
  return `import { writeFileSync } from "node:fs";\nimport { test } from "node:test";\ntest("schreibt", () => writeFileSync(${JSON.stringify(marke)}, "lief"));\n`;
}

async function mitOrdner(pruefe) {
  const ordner = mkdtempSync(join(tmpdir(), "lokaler-lauf-"));
  try {
    return await pruefe(ordner);
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

function grueneDateien(ordner, anzahl) {
  return Array.from({ length: anzahl }, (_, nummer) => {
    const datei = join(ordner, `gruen-${nummer}.test.js`);
    writeFileSync(datei, GRUEN);
    return datei;
  });
}

function markierterOrdner(ordner, name) {
  const unterordner = join(ordner, name);
  spawnSync("mkdir", ["-p", unterordner]);
  const marke = join(ordner, `${name}.marke`);
  writeFileSync(join(unterordner, "markiert.test.js"), schreibtMarke(marke));
  return { unterordner, marke };
}

function lokalerLauf(ordner, argumente) {
  return skriptLauf("lokaler Testlauf", ["node", TESTLAUF, "regression", ...argumente], { cwd: ordner, env: umgebung() });
}

function assertGesperrt(lauf, marke) {
  assert.equal(lauf.status, GESPERRT, `lokal gesperrt mit Exit 3, war ${lauf.status}: ${lauf.stderr}`);
  assert.match(lauf.stderr, NUR_AUF_GITHUB);
  assert.equal(existsSync(marke), false, "kein Test darf laufen, wenn der Lauf gesperrt ist");
}

test("Eine Liste aus 25 einzelnen grünen Testdateien läuft lokal und endet grün", TESTFRIST, async () => {
  await mitOrdner(async (ordner) => {
    const lauf = await lokalerLauf(ordner, grueneDateien(ordner, LANGE_LISTE));
    assert.doesNotMatch(lauf.stderr, NUR_AUF_GITHUB, "eine Liste einzelner Dateien läuft lokal, gleich wie lang sie ist");
    assert.equal(lauf.status, 0, `25 grüne Dateien enden lokal mit Exit 0, war ${lauf.status}: ${lauf.stderr}`);
  });
});

test("Ohne Dateiliste ist die ganze Suite lokal gesperrt und kein Test läuft", TESTFRIST, async () => {
  await mitOrdner(async (ordner) => {
    const { marke } = markierterOrdner(ordner, "test");
    assertGesperrt(await lokalerLauf(ordner, []), marke);
  });
});

test("Ein Ordner als Argument ist lokal gesperrt und kein Test läuft", TESTFRIST, async () => {
  await mitOrdner(async (ordner) => {
    const { unterordner, marke } = markierterOrdner(ordner, "werkzeuge");
    assertGesperrt(await lokalerLauf(ordner, [unterordner]), marke);
  });
});

test("Ein Muster als Argument ist lokal gesperrt und kein Test läuft", TESTFRIST, async () => {
  await mitOrdner(async (ordner) => {
    const { marke } = markierterOrdner(ordner, "werkzeuge");
    assertGesperrt(await lokalerLauf(ordner, ["werkzeuge/**/*.test.js"]), marke);
  });
});

test("Ein einziger Ordner neben 25 einzelnen Dateien sperrt die ganze Liste lokal", TESTFRIST, async () => {
  await mitOrdner(async (ordner) => {
    const { unterordner, marke } = markierterOrdner(ordner, "werkzeuge");
    assertGesperrt(await lokalerLauf(ordner, [...grueneDateien(ordner, LANGE_LISTE), unterordner]), marke);
  });
});

test("Die Meldung der Sperre nennt keine Dateigrenze und als lokalen Weg mehrere einzelne Dateien", TESTFRIST, async () => {
  await mitOrdner(async (ordner) => {
    const lauf = await lokalerLauf(ordner, []);
    assert.match(lauf.stderr, NUR_AUF_GITHUB);
    assert.doesNotMatch(lauf.stderr, /mehr als/, "die Meldung nennt keine Dateigrenze");
    assert.doesNotMatch(lauf.stderr, /\d+\s*(Test)?[Dd]ateien/, "die Meldung nennt keine Zahl als Dateigrenze");
    assert.match(lauf.stderr, /npm test -- <datei>.*<datei>/, "die Meldung nennt als lokalen Weg eine Liste einzelner Testdateien");
  });
});

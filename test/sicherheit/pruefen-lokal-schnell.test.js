import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const WURZEL = resolve(import.meta.dirname, "../..");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const DIREKTE_TESTS = 22;
const MEHR_ALS_FRUEHER_ABGESCHNITTEN = 25;
const DEPCRUISE_AUFRUFE_OHNE_TESTSCHRITT = 3;
const WEB_ADRESSE = "https://gateway.example";
const SCHNELLE_SCHRITTE = ["lint", "bestaende", "typen", "architektur", "katalog", "einstellungen", "testschutz", "tests"];

const LEERER_STRYKER_BERICHT = `[ "$1" = stryker ] && node -e 'const fs = require("node:fs"); fs.writeFileSync(JSON.parse(fs.readFileSync(process.argv[1], "utf8")).jsonReporter.fileName, JSON.stringify({ files: {} }))' "$3"`;

function gitUmgebung() {
  const umgebung = { ...process.env };
  for (const name of Object.keys(umgebung)) if (name.startsWith("GIT_")) delete umgebung[name];
  return umgebung;
}

function git(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" }).trim();
}

function schreibe(ordner, dateien) {
  for (const [pfad, inhalt] of Object.entries(dateien)) {
    mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
    writeFileSync(join(ordner, pfad), inhalt);
  }
}

function attrappe(pfad, protokoll, rest = "") {
  writeFileSync(pfad, `#!/bin/sh\necho "\${0##*/} $*" >> "${protokoll}"\n${rest}\nexit 0\n`);
  chmodSync(pfad, 0o755);
}

function aufruf(protokoll) {
  return existsSync(protokoll) ? readFileSync(protokoll, "utf8").trim().split("\n") : [];
}

function probe(arbeit, { basisDateien = {}, aenderungen = {}, loeschen = [] } = {}) {
  const testName = (nummer) => `test/t${String(nummer).padStart(2, "0")}.test.js`;
  const direkte = Array.from({ length: DIREKTE_TESTS }, (leer, index) => testName(index + 1));
  const module = [
    ...direkte.map((pfad) => ({ source: pfad, dependencies: [{ resolved: "src/a.js" }] })),
    { source: "src/b.js", dependencies: [{ resolved: "src/a.js" }] },
    { source: "test/indirekt.test.js", dependencies: [{ resolved: "src/b.js" }] },
  ];
  const ordner = join(arbeit, "probe");
  mkdirSync(ordner);
  git(ordner, "init", "-q");
  schreibe(ordner, { "src/a.js": "export const a = 1;\n", "tools/katalog-pruefen.mjs": "", "tools/pflicht-einstellungen.mjs": "", ...basisDateien });
  git(ordner, "add", "--", ".");
  git(ordner, "commit", "-q", "-m", "basis");
  const basis = git(ordner, "rev-parse", "HEAD");
  writeFileSync(join(ordner, "src/a.js"), "export const a = 2;\n");
  schreibe(ordner, aenderungen);
  for (const pfad of loeschen) rmSync(join(ordner, pfad));
  git(ordner, "add", "-A", "--", ".");
  const protokolle = Object.fromEntries(["npm", "npx", "semgrep", "docker", "depcruise"].map((name) => [name, join(arbeit, `${name}.log`)]));
  const attrappen = join(arbeit, "attrappen");
  const kern = join(arbeit, "kern");
  mkdirSync(attrappen);
  mkdirSync(kern);
  symlinkSync(process.execPath, join(kern, "node"));
  symlinkSync(execFileSync("which", ["git"], { encoding: "utf8" }).trim(), join(kern, "git"));
  for (const name of ["npm", "docker"]) attrappe(join(attrappen, name), protokolle[name]);
  attrappe(join(attrappen, "npx"), protokolle.npx, LEERER_STRYKER_BERICHT);
  mkdirSync(join(ordner, "node_modules/.bin"), { recursive: true });
  attrappe(join(ordner, "node_modules/.bin/depcruise"), protokolle.depcruise, `printf '%s' '${JSON.stringify({ modules: module, summary: { violations: [] } })}'`);
  return { ordner, basis, protokolle, attrappen, kern, direkte };
}

function pruefen(umgebung, args, mitSemgrep = false) {
  const { ordner, basis, protokolle, attrappen, kern } = umgebung;
  if (mitSemgrep) attrappe(join(attrappen, "semgrep"), protokolle.semgrep);
  const env = { ...gitUmgebung(), PATH: `${attrappen}:${kern}` };
  delete env.PUBLIC_GATEWAY_URL;
  const ergebnis = spawnSync("node", [PRUEFEN, ...args, "--basis", basis], { cwd: ordner, env, encoding: "utf8" });
  return { gruen: ergebnis.status === 0, text: ergebnis.stdout + ergebnis.stderr };
}

function inProbe(pruefung, aufbau) {
  const arbeit = mkdtempSync(join(tmpdir(), "pruefen-schnell-"));
  try {
    return pruefung(probe(arbeit, aufbau));
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
}

test("npm run pruefen ohne Schritt fährt nur den schnellen Teilsatz bis tests, ohne Semgrep, ohne Stryker und ohne Graph im Schritt tests", () => {
  inProbe((umgebung) => {
    const ergebnis = pruefen(umgebung, [], true);
    assert.deepEqual([...ergebnis.text.matchAll(/^# (\S+)$/gm)].map(([, schritt]) => schritt), SCHNELLE_SCHRITTE, "Erwartet: der Standardlauf endet mit dem Schritt tests, ohne mutanten");
    assert.equal(ergebnis.gruen, true, ergebnis.text);
    assert.deepEqual(aufruf(umgebung.protokolle.semgrep), []);
    assert.deepEqual(aufruf(umgebung.protokolle.npx).filter((zeile) => zeile.startsWith("npx stryker")), [], "Erwartet: der Standardlauf ruft Stryker nicht auf");
    assert.equal(aufruf(umgebung.protokolle.depcruise).length, DEPCRUISE_AUFRUFE_OHNE_TESTSCHRITT, "Erwartet: der Schritt tests ruft depcruise nicht mehr auf");
  });
});

test("Der Schritt tests startet kein npm test, wenn nur src/a.js mit 22 direkten Nutzern geändert ist, meldet es und ist grün", () => {
  inProbe((umgebung) => {
    const ergebnis = pruefen(umgebung, ["tests"]);
    assert.deepEqual(aufruf(umgebung.protokolle.npm), [], "Erwartet: ohne geänderte Testdatei startet der Schritt tests kein npm test");
    assert.match(ergebnis.text, /^.*keine geänderte Testdatei.*CI.*$/im, "Erwartet: eine Zeile, dass keine Testdatei geändert ist und die CI alle Tests prüft");
    assert.equal(ergebnis.gruen, true, ergebnis.text);
  });
});

test("Der Schritt tests startet alle 25 geänderten Testdateien in einem Aufruf mit 2 Prozessen, ohne Abschneiden", () => {
  const geaenderte = Array.from({ length: MEHR_ALS_FRUEHER_ABGESCHNITTEN }, (leer, index) => `test/anrufe/n${String(index + 1).padStart(2, "0")}.test.js`);
  const aenderungen = Object.fromEntries(geaenderte.map((pfad) => [pfad, 'import { test } from "node:test";\ntest("x", () => {});\n']));
  inProbe(
    (umgebung) => {
      const ergebnis = pruefen(umgebung, ["tests"]);
      assert.deepEqual(aufruf(umgebung.protokolle.npm), [`npm test -- ${geaenderte.join(" ")} -- --test-concurrency=2`], "Erwartet: genau die 25 geänderten Testdateien in einem Aufruf, keine direkten Nutzer von src/a.js");
      assert.equal(ergebnis.gruen, true, ergebnis.text);
    },
    { aenderungen },
  );
});

test("Eine geänderte Hilfsdatei ohne .test. und eine gelöschte Testdatei starten im Schritt tests nichts", () => {
  inProbe(
    (umgebung) => {
      const ergebnis = pruefen(umgebung, ["tests"]);
      assert.deepEqual(aufruf(umgebung.protokolle.npm), [], "Erwartet: Hilfsdatei und gelöschte Testdatei starten kein npm test");
      assert.equal(ergebnis.gruen, true, ergebnis.text);
    },
    { basisDateien: { "test/anrufe/alt.test.js": "", "test/gemeinsam/x.js": "export const x = 1;\n" }, aenderungen: { "test/gemeinsam/x.js": "export const x = 2;\n" }, loeschen: ["test/anrufe/alt.test.js"] },
  );
});

test("Der Schritt tests startet eine geänderte Web-Testdatei mit der Gateway-Adresse der Web-Tests", () => {
  inProbe(
    (umgebung) => {
      const umgebungsLog = join(dirname(umgebung.protokolle.npm), "npm-umgebung.log");
      attrappe(join(umgebung.attrappen, "npm"), umgebung.protokolle.npm, `echo "PUBLIC_GATEWAY_URL=$PUBLIC_GATEWAY_URL" >> "${umgebungsLog}"`);
      const ergebnis = pruefen(umgebung, ["tests"]);
      assert.deepEqual(aufruf(umgebung.protokolle.npm), ["npm test -- apps/web/test/a.test.js -- --test-concurrency=2"], "Erwartet: genau die geänderte Web-Testdatei mit 2 Prozessen");
      assert.deepEqual(aufruf(umgebungsLog), [`PUBLIC_GATEWAY_URL=${WEB_ADRESSE}`], "Erwartet: Web-Tests laufen mit PUBLIC_GATEWAY_URL aus WEB_TEST_UMGEBUNG");
      assert.equal(ergebnis.gruen, true, ergebnis.text);
    },
    { aenderungen: { "apps/web/test/a.test.js": 'import { test } from "node:test";\ntest("x", () => {});\n' } },
  );
});

test("Semgrep ohne Binary wird übersprungen und startet kein Docker", () => {
  inProbe((umgebung) => {
    const ergebnis = pruefen(umgebung, ["semgrep"]);
    assert.match(ergebnis.text, /Semgrep übersprungen: semgrep nicht installiert; die CI prüft es\./);
    assert.equal(ergebnis.gruen, true);
    assert.deepEqual(aufruf(umgebung.protokolle.docker), []);
  });
});

const SPERRE_TAKT_MS = 20;
const SPERRE_HALTEN_MS = 400;
const VERWAISTE_WARTENDE = 6;

function sperrLaeufer(arbeit) {
  const skript = join(arbeit, "lauf.mjs");
  writeFileSync(skript, `
    import { spawnSync } from "node:child_process";
    import { appendFileSync } from "node:fs";
    import { nimmPruefsperre } from ${JSON.stringify(pathToFileURL(PRUEFEN).href)};
    const [name, datei, protokoll, haelt, warteMs] = process.argv.slice(2);
    try {
      await nimmPruefsperre({ datei, warteMs: Number(warteMs), taktMs: ${SPERRE_TAKT_MS} });
    } catch (fehler) {
      console.log(fehler.message);
      process.exit(7);
    }
    appendFileSync(protokoll, name + " start\\n");
    console.error("bereit");
    if (name === "halterMitKind") spawnSync(process.execPath, [process.argv[1], "kind", datei, protokoll, "nein", "400"], { stdio: "inherit" });
    if (haelt === "ja") await new Promise((fertig) => process.stdin.on("end", fertig).resume());
    appendFileSync(protokoll, name + " ende\\n");
  `);
  const sperre = join(arbeit, "sperre");
  const protokoll = join(arbeit, "sperre.log");
  const starte = (name, haelt, { warteMs = 10_000 } = {}) => {
    const kind = spawn("node", [skript, name, sperre, protokoll, haelt ? "ja" : "nein", String(warteMs)], { env: { ...process.env, HERMES_PRUEFEN_SPERRE: "" } });
    let text = "";
    kind.stdout.on("data", (stueck) => {
      text += stueck;
    });
    let fehlerText = "";
    const bereit = new Promise((fertig) =>
      kind.stderr.on("data", (stueck) => {
        fehlerText += stueck;
        if (fehlerText.includes("bereit")) fertig();
      }),
    );
    const meldet = (muster) =>
      new Promise((fertig) => {
        const pruefe = () => muster.test(text) && fertig();
        pruefe();
        kind.stdout.on("data", pruefe);
      });
    const ende = new Promise((fertig) => kind.on("close", (status) => fertig({ status, text })));
    return { kind, ende, bereit, meldet, text: () => text };
  };
  return { sperre, protokoll, starte };
}

async function mitSperrLaeufer(pruefung) {
  const arbeit = mkdtempSync(join(tmpdir(), "pruefen-sperre-"));
  try {
    await pruefung(sperrLaeufer(arbeit));
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
}

test("Zwei gleichzeitige lokale Prüfläufe laufen nacheinander, der zweite meldet einmal, auf wen er wartet", async () => {
  await mitSperrLaeufer(async ({ protokoll, starte }) => {
    const erster = starte("a", true);
    await erster.bereit;
    const zweiter = starte("b", false);
    await zweiter.meldet(/warte auf anderen Prüflauf/);
    erster.kind.stdin.end();
    const [ersterErgebnis, zweiterErgebnis] = await Promise.all([erster.ende, zweiter.ende]);
    assert.deepEqual(readFileSync(protokoll, "utf8").trim().split("\n"), ["a start", "a ende", "b start", "b ende"]);
    assert.equal(ersterErgebnis.text, "");
    assert.equal(zweiterErgebnis.text, `pruefen: warte auf anderen Prüflauf (PID ${erster.kind.pid})\n`);
  });
});

test("Nach kill -9 des Halters ist die Sperre frei und der nächste Lauf wartet nicht", async () => {
  await mitSperrLaeufer(async ({ starte }) => {
    const halter = starte("halter", true);
    await halter.bereit;
    halter.kind.kill("SIGKILL");
    await halter.ende;
    const danach = await starte("danach", false).ende;
    assert.deepEqual(danach, { status: 0, text: "" });
  });
});

test("Ein lebender Halter hält die Sperre, nach 30 Minuten (hier verkürzt) bricht das Warten mit klarer Meldung ab", async () => {
  await mitSperrLaeufer(async ({ starte }) => {
    const halter = starte("halter", true);
    await halter.bereit;
    const ergebnis = await starte("fremd", false, { warteMs: SPERRE_HALTEN_MS }).ende;
    halter.kind.kill("SIGKILL");
    assert.equal(ergebnis.status, 7);
    assert.match(ergebnis.text, new RegExp(`warte auf anderen Prüflauf \\(PID ${halter.kind.pid}\\)\\npruefen: Abbruch, .*länger als 30 Minuten`));
  });
});

test("Ein Kindprozess des Halters läuft mit dem Vermerk des Halters, ohne zu warten", async () => {
  await mitSperrLaeufer(async ({ protokoll, starte }) => {
    const halter = await starte("halterMitKind", false).ende;
    assert.deepEqual(halter, { status: 0, text: "" });
    assert.deepEqual(readFileSync(protokoll, "utf8").trim().split("\n"), ["halterMitKind start", "kind start", "kind ende", "halterMitKind ende"]);
  });
});

test("Mehrere Wartende auf eine verwaiste Sperre überlappen sich nie", async () => {
  await mitSperrLaeufer(async ({ sperre, protokoll, starte }) => {
    const tot = spawn("node", ["-e", ""]);
    await new Promise((fertig) => tot.on("close", fertig));
    writeFileSync(sperre, String(tot.pid));
    const laeufe = Array.from({ length: VERWAISTE_WARTENDE }, (leer, index) => {
      const lauf = starte(`w${index}`, true);
      lauf.bereit.then(() => lauf.kind.stdin.end());
      return lauf.ende;
    });
    for (const { status } of await Promise.all(laeufe)) assert.equal(status, 0);
    const zeilen = readFileSync(protokoll, "utf8").trim().split("\n");
    assert.equal(zeilen.length, 2 * VERWAISTE_WARTENDE);
    zeilen.forEach((zeile, index) => assert.match(zeile, index % 2 === 0 ? / start$/ : / ende$/));
    assert.equal(new Set(zeilen.map((zeile) => zeile.split(" ")[0])).size, VERWAISTE_WARTENDE);
    zeilen.forEach((zeile, index) => index % 2 === 1 && assert.equal(zeile.split(" ")[0], zeilen[index - 1].split(" ")[0]));
  });
});

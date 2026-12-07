import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

const WURZEL = resolve(import.meta.dirname, "../..");
const BANK = join(WURZEL, "test/testbaenke-run.mjs");
const FEST = ".github/actions/chromium/fest.json";
const CHROME_PRUEFEN = "--chrome-pruefen";
const INSTALLATIONSORDNER = "chrome-for-testing";
const SHELL_IM_ORDNER = "chrome-headless-shell-linux64/chrome-headless-shell";
const CHROME_FOR_TESTING_VERSION = /^\d+\.\d+\.\d+\.\d+$/;

function werteIn(wert) {
  if (wert !== null && typeof wert === "object") return Object.values(wert).flatMap(werteIn);
  return [wert];
}

function festeVersion() {
  const pfad = join(WURZEL, FEST);
  assert.ok(existsSync(pfad), `Version und Prüfsumme des festen Chromium stehen in ${FEST}`);
  const versionen = werteIn(JSON.parse(readFileSync(pfad, "utf8"))).filter((wert) => typeof wert === "string" && CHROME_FOR_TESTING_VERSION.test(wert));
  assert.equal(versionen.length, 1, `${FEST} nennt genau eine Version von Chrome for Testing, gefunden: ${versionen.join(", ")}`);
  return versionen[0];
}

function falscherBrowser(pfad, gemeldeteVersion) {
  mkdirSync(dirname(pfad), { recursive: true });
  writeFileSync(pfad, `#!/bin/sh\necho "Google Chrome for Testing ${gemeldeteVersion}"\n`);
  chmodSync(pfad, 0o755);
  return pfad;
}

function mitProbe(ablauf) {
  const ordner = mkdtempSync(join(tmpdir(), "chrome-pruefen-"));
  try {
    const arbeit = join(ordner, "arbeit");
    const runnerTemp = join(ordner, "runner-temp");
    const markierung = join(ordner, "test-lief");
    mkdirSync(arbeit);
    mkdirSync(runnerTemp);
    mkdirSync(join(arbeit, dirname(FEST)), { recursive: true });
    if (existsSync(join(WURZEL, FEST))) cpSync(join(WURZEL, FEST), join(arbeit, FEST));
    writeFileSync(
      join(arbeit, "browser.test.js"),
      `import { writeFileSync } from "node:fs";\nimport { test } from "node:test";\ntest("browser", () => { writeFileSync(${JSON.stringify(markierung)}, "lief"); });\n`,
    );
    const installiert = join(runnerTemp, INSTALLATIONSORDNER, SHELL_IM_ORDNER);
    const lauf = (chromeBin) => {
      const umgebung = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT" && name !== "CHROME_BIN"));
      const kind = spawnSync(process.execPath, [BANK, "regression", CHROME_PRUEFEN, "browser.test.js"], {
        cwd: arbeit,
        encoding: "utf8",
        env: { ...umgebung, NODE_ENV: "test", RUNNER_TEMP: runnerTemp, ...(chromeBin === undefined ? {} : { CHROME_BIN: chromeBin }) },
      });
      return { code: kind.status, ausgabe: `${kind.stdout}${kind.stderr}`, testLief: existsSync(markierung) };
    };
    return ablauf({ ordner, installiert, lauf });
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Mit --chrome-pruefen laufen die Tests, wenn CHROME_BIN auf das eingerichtete Chrome for Testing in genau der festen Version zeigt", () => {
  const version = festeVersion();
  mitProbe(({ installiert, lauf }) => {
    const { code, ausgabe, testLief } = lauf(falscherBrowser(installiert, version));
    assert.equal(code, 0, `Das eingerichtete Chrome for Testing in Version ${version} soll die Prüfung bestehen, Ausgabe:\n${ausgabe}`);
    assert.equal(testLief, true, `Nach bestandener Prüfung sollen die Tests laufen, Ausgabe:\n${ausgabe}`);
  });
});

test("Mit --chrome-pruefen endet der Lauf ohne CHROME_BIN rot, nennt CHROME_BIN und startet keinen Test", () => {
  const version = festeVersion();
  mitProbe(({ installiert, lauf }) => {
    falscherBrowser(installiert, version);
    for (const chromeBin of [undefined, ""]) {
      const { code, ausgabe, testLief } = lauf(chromeBin);
      assert.notEqual(code, 0, `Ein leeres CHROME_BIN (${JSON.stringify(chromeBin)}) soll den Lauf rot machen, Ausgabe:\n${ausgabe}`);
      assert.ok(ausgabe.includes("CHROME_BIN"), `Der Grund soll CHROME_BIN nennen, Ausgabe:\n${ausgabe}`);
      assert.equal(testLief, false, "Die Prüfung kommt vor den Tests: kein Test darf laufen");
    }
  });
});

test("Mit --chrome-pruefen endet der Lauf rot, wenn CHROME_BIN auf einen Browser außerhalb des eingerichteten Ordners zeigt, auch in der richtigen Version", () => {
  const version = festeVersion();
  mitProbe(({ ordner, installiert, lauf }) => {
    falscherBrowser(installiert, version);
    const abbild = falscherBrowser(join(ordner, "usr/bin/google-chrome"), version);
    const { code, ausgabe, testLief } = lauf(abbild);
    assert.notEqual(code, 0, `Der Chrome des Abbilds (${abbild}) soll die Prüfung nicht bestehen, Ausgabe:\n${ausgabe}`);
    assert.ok(ausgabe.includes("CHROME_BIN") || ausgabe.includes(abbild), `Der Grund soll CHROME_BIN oder den Pfad nennen, Ausgabe:\n${ausgabe}`);
    assert.equal(testLief, false, "Die Prüfung kommt vor den Tests: kein Test darf laufen");
  });
});

test("Mit --chrome-pruefen endet der Lauf rot, wenn CHROME_BIN im Ordner liegt, aber als Verweis auf einen Browser außerhalb zeigt", () => {
  const version = festeVersion();
  mitProbe(({ ordner, installiert, lauf }) => {
    const abbild = falscherBrowser(join(ordner, "usr/bin/google-chrome"), version);
    mkdirSync(dirname(installiert), { recursive: true });
    symlinkSync(abbild, installiert);
    const { code, ausgabe, testLief } = lauf(installiert);
    assert.notEqual(code, 0, `Ein Verweis aus dem eingerichteten Ordner auf ${abbild} soll die Prüfung nicht bestehen, Ausgabe:\n${ausgabe}`);
    assert.ok(ausgabe.includes("CHROME_BIN") || ausgabe.includes(abbild), `Der Grund soll CHROME_BIN oder den Pfad nennen, Ausgabe:\n${ausgabe}`);
    assert.equal(testLief, false, "Die Prüfung kommt vor den Tests: kein Test darf laufen");
  });
});

test("Mit --chrome-pruefen endet der Lauf rot und nennt die feste Version, wenn der eingerichtete Browser eine andere Version meldet", () => {
  const version = festeVersion();
  const andere = version.replace(/^\d+/, (haupt) => String(Number(haupt) - 1));
  mitProbe(({ installiert, lauf }) => {
    for (const gemeldet of [andere, `${version}1`]) {
      const { code, ausgabe, testLief } = lauf(falscherBrowser(installiert, gemeldet));
      assert.notEqual(code, 0, `Gemeldet ${gemeldet} statt genau ${version} soll den Lauf rot machen, Ausgabe:\n${ausgabe}`);
      assert.ok(ausgabe.includes(version), `Der Grund soll die feste Version ${version} nennen, Ausgabe:\n${ausgabe}`);
      assert.equal(testLief, false, "Die Prüfung kommt vor den Tests: kein Test darf laufen");
    }
  });
});

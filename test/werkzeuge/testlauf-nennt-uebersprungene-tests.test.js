import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const BANK = resolve(import.meta.dirname, "../testbaenke-run.mjs");
const GRUND_CHROMIUM = "kein Chromium gefunden (CHROME_BIN setzen)";
const GRUND_FFMPEG = "ffmpeg fehlt";
const ZEICHEN_UEBER_DER_KUERZUNG = 300;
const DATEIEN_MIT_UEBERSPRUNGENEN = 8;
const ROTE_TESTS_UEBER_DER_AUSGABEGRENZE = 15;

function ueberspringtMitOption(name, grund) {
  return `test(${JSON.stringify(name)}, { skip: ${JSON.stringify(grund)} }, () => {});\n`;
}

function ueberspringtImTest(name, grund) {
  return `test(${JSON.stringify(name)}, (t) => { t.skip(${JSON.stringify(grund)}); });\n`;
}

function gruen(name) {
  return `test(${JSON.stringify(name)}, () => {});\n`;
}

function rot(name) {
  return `test(${JSON.stringify(name)}, () => { throw new Error("absichtlich rot"); });\n`;
}

function testlauf(dateien) {
  const ordner = mkdtempSync(join(tmpdir(), "bank-uebersprungen-"));
  try {
    for (const [name, faelle] of Object.entries(dateien)) {
      writeFileSync(join(ordner, name), `import { test } from "node:test";\n${faelle.join("")}`);
    }
    const umgebung = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT"));
    const lauf = spawnSync(process.execPath, [BANK, "regression", ...Object.keys(dateien)], {
      cwd: ordner,
      encoding: "utf8",
      env: { ...umgebung, NODE_ENV: "test" },
    });
    return { code: lauf.status, ausgabe: `${lauf.stdout}${lauf.stderr}` };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

function zusammenfassung(ausgabe) {
  return ausgabe.split("\n").find((zeile) => zeile.includes("bestanden")) ?? "";
}

function zeilenMit(ausgabe, datei) {
  return ausgabe.split("\n").filter((zeile) => zeile.includes(datei) && zeile.includes("übersprungen"));
}

test("Ein Lauf mit 3 übersprungenen Tests nennt in der Zusammenfassung 3 übersprungen", () => {
  const { ausgabe } = testlauf({
    "browser.test.js": [ueberspringtMitOption("rahmen", GRUND_CHROMIUM), ueberspringtMitOption("fläche", GRUND_CHROMIUM), gruen("ohne Browser")],
    "video.test.js": [ueberspringtImTest("aufnahme", GRUND_FFMPEG), gruen("ohne Video")],
  });
  assert.match(
    zusammenfassung(ausgabe),
    /(^|\D)3 übersprungen\b/,
    `Die Zusammenfassung soll die Zahl der übersprungenen Tests als „3 übersprungen“ nennen, Ausgabe:\n${ausgabe}`,
  );
});

test("Ein Lauf ohne übersprungene Tests nennt in der Zusammenfassung 0 übersprungen", () => {
  const { ausgabe } = testlauf({ "gruen.test.js": [gruen("eins"), gruen("zwei")] });
  assert.match(
    zusammenfassung(ausgabe),
    /(^|\D)0 übersprungen\b/,
    `Ohne übersprungene Tests soll die Zusammenfassung „0 übersprungen“ nennen, Ausgabe:\n${ausgabe}`,
  );
});

test("Unter der Zusammenfassung steht je Datei mit übersprungenen Tests eine Zeile mit Datei, Anzahl 2 bzw. 1 und Grund", () => {
  const { ausgabe } = testlauf({
    "browser.test.js": [ueberspringtMitOption("rahmen", GRUND_CHROMIUM), ueberspringtMitOption("fläche", GRUND_CHROMIUM), gruen("ohne Browser")],
    "video.test.js": [ueberspringtImTest("aufnahme", GRUND_FFMPEG)],
    "gruen.test.js": [gruen("nichts übersprungen")],
  });
  const browser = zeilenMit(ausgabe, "browser.test.js");
  const video = zeilenMit(ausgabe, "video.test.js");
  assert.equal(browser.length, 1, `Für browser.test.js soll genau eine Zeile mit „übersprungen“ stehen, Ausgabe:\n${ausgabe}`);
  assert.match(browser[0], /(^|\D)2(\D|$)/, `Die Zeile zu browser.test.js soll die Anzahl 2 nennen: ${browser[0]}`);
  assert.ok(browser[0].includes(GRUND_CHROMIUM), `Die Zeile zu browser.test.js soll den Grund nennen: ${browser[0]}`);
  assert.equal(video.length, 1, `Für video.test.js soll genau eine Zeile mit „übersprungen“ stehen, Ausgabe:\n${ausgabe}`);
  assert.match(video[0], /(^|\D)1(\D|$)/, `Die Zeile zu video.test.js soll die Anzahl 1 nennen: ${video[0]}`);
  assert.ok(video[0].includes(GRUND_FFMPEG), `Die Zeile zu video.test.js soll den Grund nennen: ${video[0]}`);
  assert.deepEqual(zeilenMit(ausgabe, "gruen.test.js"), [], "Eine Datei ohne übersprungene Tests bekommt keine Zeile");
  const zeilen = ausgabe.split("\n");
  assert.ok(
    zeilen.indexOf(browser[0]) > zeilen.indexOf(zusammenfassung(ausgabe)),
    "Die Zeilen der übersprungenen Dateien stehen unter der Zusammenfassung",
  );
});

test("Ein Grund mit 300 Zeichen steht ungekürzt in der Zeile der übersprungenen Datei", () => {
  const langerGrund = `Browser fehlt ${"x".repeat(ZEICHEN_UEBER_DER_KUERZUNG)} Ende`;
  const { ausgabe } = testlauf({ "lang.test.js": [ueberspringtMitOption("lang", langerGrund)] });
  const zeilen = zeilenMit(ausgabe, "lang.test.js");
  assert.equal(zeilen.length, 1, `Für lang.test.js soll genau eine Zeile mit „übersprungen“ stehen, Ausgabe:\n${ausgabe}`);
  assert.ok(zeilen[0].includes(langerGrund), `Der Grund soll ungekürzt in der Zeile stehen: ${zeilen[0]}`);
});

test("Bei 15 roten Tests bleiben die roten gekürzt, und jede der 8 Dateien mit übersprungenen Tests bekommt trotzdem ihre Zeile", () => {
  const dateien = Object.fromEntries(
    Array.from({ length: DATEIEN_MIT_UEBERSPRUNGENEN }, (_, nummer) => [
      `ueberspringt-${nummer + 1}.test.js`,
      [ueberspringtMitOption("browser", GRUND_CHROMIUM)],
    ]),
  );
  const roteTests = Array.from({ length: ROTE_TESTS_UEBER_DER_AUSGABEGRENZE }, (_, nummer) => rot(`rot ${nummer + 1}`));
  const { code, ausgabe } = testlauf({ ...dateien, "rot.test.js": roteTests });
  assert.notEqual(code, 0, "Der Lauf mit roten Tests endet rot wie bisher");
  assert.match(ausgabe, /… und 2 weitere rote Tests/, `Die roten Tests bleiben gekürzt wie bisher, Ausgabe:\n${ausgabe}`);
  assert.match(
    zusammenfassung(ausgabe),
    new RegExp(`(^|\\D)${DATEIEN_MIT_UEBERSPRUNGENEN} übersprungen\\b`),
    `Die Zusammenfassung soll „${DATEIEN_MIT_UEBERSPRUNGENEN} übersprungen“ nennen, Ausgabe:\n${ausgabe}`,
  );
  const fehlend = Object.keys(dateien).filter((datei) => zeilenMit(ausgabe, datei).length !== 1);
  assert.deepEqual(fehlend, [], `Jede Datei mit übersprungenem Test soll ungekürzt eine Zeile bekommen, Ausgabe:\n${ausgabe}`);
});

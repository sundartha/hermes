import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const BANK = resolve(import.meta.dirname, "../testbaenke-run.mjs");
const OHNE_UEBERSPRINGEN = "--ohne-ueberspringen";
const GRUND_CHROMIUM = "kein Chromium gefunden (CHROME_BIN setzen)";
const GRUND_FFMPEG = "ffmpeg fehlt";

function ueberspringtMitOption(name, grund) {
  return `test(${JSON.stringify(name)}, { skip: ${JSON.stringify(grund)} }, () => {});\n`;
}

function ueberspringtImTest(name, grund) {
  return `test(${JSON.stringify(name)}, (t) => { t.skip(${JSON.stringify(grund)}); });\n`;
}

function gruen(name) {
  return `test(${JSON.stringify(name)}, () => {});\n`;
}

function testlauf(dateien, optionen = []) {
  const ordner = mkdtempSync(join(tmpdir(), "bank-ohne-ueberspringen-"));
  try {
    for (const [name, faelle] of Object.entries(dateien)) {
      writeFileSync(join(ordner, name), `import { test } from "node:test";\n${faelle.join("")}`);
    }
    const umgebung = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT"));
    const lauf = spawnSync(process.execPath, [BANK, "regression", ...optionen, ...Object.keys(dateien)], {
      cwd: ordner,
      encoding: "utf8",
      env: { ...umgebung, NODE_ENV: "test" },
    });
    return { code: lauf.status, ausgabe: `${lauf.stdout}${lauf.stderr}` };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Mit --ohne-ueberspringen endet ein Lauf mit einem übersprungenen Test rot, ohne die Option bleibt derselbe Lauf grün", () => {
  const dateien = {
    "browser.test.js": [ueberspringtMitOption("rahmen", GRUND_CHROMIUM), gruen("ohne Browser")],
    "gruen.test.js": [gruen("eins")],
  };
  const ohneOption = testlauf(dateien);
  assert.equal(ohneOption.code, 0, `Ohne die Option bleibt ein Lauf mit übersprungenem Test grün wie bisher, Ausgabe:\n${ohneOption.ausgabe}`);
  const mitOption = testlauf(dateien, [OHNE_UEBERSPRINGEN]);
  assert.notEqual(mitOption.code, 0, `Mit ${OHNE_UEBERSPRINGEN} soll ein übersprungener Test den Lauf rot machen, Ausgabe:\n${mitOption.ausgabe}`);
  assert.ok(mitOption.ausgabe.includes("browser.test.js"), `Der rote Lauf soll die Datei des übersprungenen Tests nennen, Ausgabe:\n${mitOption.ausgabe}`);
  assert.ok(mitOption.ausgabe.includes(GRUND_CHROMIUM), `Der rote Lauf soll den Grund des übersprungenen Tests nennen, Ausgabe:\n${mitOption.ausgabe}`);
});

test("Mit --ohne-ueberspringen nennt der rote Lauf Datei und Grund jedes übersprungenen Tests, auch bei t.skip im Test", () => {
  const { code, ausgabe } = testlauf(
    {
      "browser.test.js": [ueberspringtMitOption("rahmen", GRUND_CHROMIUM)],
      "video.test.js": [ueberspringtImTest("aufnahme", GRUND_FFMPEG), gruen("ohne Video")],
    },
    [OHNE_UEBERSPRINGEN],
  );
  assert.notEqual(code, 0, `Zwei übersprungene Tests sollen den Lauf mit ${OHNE_UEBERSPRINGEN} rot machen, Ausgabe:\n${ausgabe}`);
  for (const [datei, grund] of [["browser.test.js", GRUND_CHROMIUM], ["video.test.js", GRUND_FFMPEG]]) {
    const zeile = ausgabe.split("\n").find((text) => text.includes(datei) && text.includes(grund));
    assert.ok(zeile, `Eine Zeile soll ${datei} zusammen mit dem Grund „${grund}“ nennen, Ausgabe:\n${ausgabe}`);
  }
});

test("Mit --ohne-ueberspringen gibt es keine erlaubten Überspringer: auch „ffmpeg fehlt“ allein macht den Lauf rot", () => {
  const { code, ausgabe } = testlauf({ "video.test.js": [ueberspringtImTest("aufnahme", GRUND_FFMPEG)] }, [OHNE_UEBERSPRINGEN]);
  assert.notEqual(code, 0, `Ein einzelner übersprungener Test mit dem Grund „${GRUND_FFMPEG}“ soll den Lauf rot machen, Ausgabe:\n${ausgabe}`);
  assert.ok(ausgabe.includes(GRUND_FFMPEG), `Der rote Lauf soll den Grund nennen, Ausgabe:\n${ausgabe}`);
});

test("Mit --ohne-ueberspringen endet ein Lauf ohne übersprungene Tests mit 0 und nennt 0 übersprungen", () => {
  const { code, ausgabe } = testlauf({ "gruen.test.js": [gruen("eins"), gruen("zwei")] }, [OHNE_UEBERSPRINGEN]);
  assert.equal(code, 0, `Ohne übersprungene Tests soll der Lauf mit ${OHNE_UEBERSPRINGEN} mit 0 enden, Ausgabe:\n${ausgabe}`);
  assert.match(ausgabe, /(^|\D)0 übersprungen\b/, `Die Zusammenfassung soll „0 übersprungen“ nennen, Ausgabe:\n${ausgabe}`);
});

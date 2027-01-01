import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ausgabeAnlegen } from "../../tools/deploy-weg/ausgabe.mjs";
import { skriptStarten } from "../../tools/deploy-weg/staging.mjs";

async function laufen(skript) {
  const pfad = join(mkdtempSync(join(tmpdir(), "probe-ausgabe-")), "probe.sh");
  writeFileSync(pfad, skript);
  const zeilen = [];
  const exit = await skriptStarten(pfad, [], ausgabeAnlegen((zeile) => zeilen.push(zeile)));
  return { exit, zeilen };
}

test("Roter Probe-Lauf: stderr und stdout kommen als erlaubte Zeilen ins Log", async () => {
  const { exit, zeilen } = await laufen(
    'echo "Commit: abc (Pin erfuellt)"\necho "ABBRUCH: /healthz meldet Commit nicht" >&2\nexit 2\n',
  );
  assert.equal(exit, 2);
  assert.deepEqual(zeilen, ["Probe: Commit: abc (Pin erfuellt)", "Probe: ABBRUCH: /healthz meldet Commit nicht"]);
});

test("Roter Probe-Lauf: die Adresse in der Ursachenzeile wird durch <url> ersetzt, die Zeile bleibt", async () => {
  const { zeilen } = await laufen(
    'echo "ABBRUCH: GET https://staging.example/healthz nicht erreichbar" >&2\necho "ABBRUCH: Ziel-Pin verletzt: https://staging.example faehrt abc" >&2\nexit 2\n',
  );
  assert.deepEqual(zeilen, [
    "Probe: ABBRUCH: GET <url> nicht erreichbar",
    "Probe: ABBRUCH: Ziel-Pin verletzt: <url> faehrt abc",
  ]);
});

test("Roter Probe-Lauf: Zeilen mit Mail, Bearer oder Telefonnummer bleiben draussen, auch wenn sie zuletzt kommen", async () => {
  const { zeilen } = await laufen(
    [
      'echo "ABBRUCH: Anmeldung gescheitert"',
      'echo "mail a@b.de"',
      'echo "Authorization: Bearer abc"',
      'echo "ruf +49 170 1234567"',
      "exit 1",
    ].join("\n"),
  );
  assert.deepEqual(zeilen, ["Probe: ABBRUCH: Anmeldung gescheitert"]);
});

test("Roter Probe-Lauf: von 30 Zeilen kommen nur die letzten 20 ins Log", async () => {
  const { zeilen } = await laufen('for i in $(seq 1 30); do echo "zeile $i"; done\nexit 1\n');
  assert.equal(zeilen.length, 20);
  assert.equal(zeilen[0], "Probe: zeile 11");
  assert.equal(zeilen.at(-1), "Probe: zeile 30");
});

test("Roter Probe-Lauf: eine Abweichung kommt auch ins Log, wenn danach mehr als 20 andere Zeilen folgen", async () => {
  const abweichung = "Abweichung: GET /pfad erwartet 404, ist 200, ABWEICHUNG";
  const { zeilen } = await laufen(`echo "${abweichung}"\nfor i in $(seq 1 30); do echo "zeile $i"; done\nexit 1\n`);
  assert.deepEqual(zeilen.filter((zeile) => zeile.includes("Abweichung")), [`Probe: ${abweichung}`]);
});

test("Roter Probe-Lauf: auch eine Abweichung mit Mail, Bearer oder Telefonnummer bleibt draussen", async () => {
  const { zeilen } = await laufen(
    [
      'echo "Abweichung: GET /pfad erwartet 404, ist 200, mail a@b.de"',
      'echo "Abweichung: GET /pfad erwartet 404, ist 200, Bearer abc"',
      'echo "Abweichung: GET /pfad erwartet 404, ist 200, ruf +49 170 1234567"',
      "exit 1",
    ].join("\n"),
  );
  assert.deepEqual(zeilen, []);
});

test("Gruener Probe-Lauf schreibt nichts ins Log", async () => {
  const { exit, zeilen } = await laufen('echo "alles gut"\nexit 0\n');
  assert.equal(exit, 0);
  assert.deepEqual(zeilen, []);
});

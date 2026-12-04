import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { pollProviderErrorReason } from "../../src/telephony/failure-reason.ts";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const REGEL = "elevenlabs-nur-ueber-port";
const GROSSE_AUSGABE = 268_435_456;
const ordner = [];

after(() => {
  for (const eintrag of ordner) rmSync(eintrag, { recursive: true, force: true });
});

function verstoesse(von, ziel) {
  const wurzel = mkdtempSync(join(tmpdir(), "outbound-weiterleitung-"));
  ordner.push(wurzel);
  mkdirSync(join(wurzel, "tools"));
  copyFileSync(join(WURZEL, ".dependency-cruiser.cjs"), join(wurzel, ".dependency-cruiser.cjs"));
  copyFileSync(join(WURZEL, "tools/bereiche.json"), join(wurzel, "tools/bereiche.json"));
  symlinkSync(join(WURZEL, "node_modules"), join(wurzel, "node_modules"));
  const hoch = "../".repeat(dirname(von).split("/").length - 1);
  for (const [pfad, inhalt] of [[von, `import "${hoch}${ziel.replace(/^src\//, "")}";\n`], [ziel, "export const x = 1;\n"]]) {
    mkdirSync(dirname(join(wurzel, pfad)), { recursive: true });
    writeFileSync(join(wurzel, pfad), inhalt);
  }
  const lauf = spawnSync(join(WURZEL, "node_modules/.bin/depcruise"), ["src", "--config", ".dependency-cruiser.cjs", "--output-type", "json"], { cwd: wurzel, encoding: "utf8", maxBuffer: GROSSE_AUSGABE });
  const module = JSON.parse(lauf.stdout).modules;
  const abhaengigkeiten = module.flatMap((modul) => (modul.dependencies ?? []).map((dep) => ({ von: modul.source, nach: dep.resolved, regeln: dep.rules ?? [] })));
  const betroffene = abhaengigkeiten.filter((dep) => dep.regeln.some((regel) => regel.name === REGEL));
  return betroffene.map((dep) => `${dep.von} → ${dep.nach}`);
}

for (const [datei, ziel] of [
  ["src/routes/probe.ts", "src/elevenlabs/outbound.js"],
  ["src/telephony/probe.js", "src/elevenlabs/outbound.js"],
  ["src/worker/probe.js", "src/elevenlabs/outbound.ts"],
]) {
  test(`Import der Weiterleitung ${ziel} aus ${datei} ist ein Verstoß gegen ${REGEL}`, () => {
    assert.deepEqual(verstoesse(datei, ziel), [`${datei} → ${ziel}`]);
  });
}

test("Import der Weiterleitung outbound.js innerhalb von src/elevenlabs/ bleibt erlaubt", () => {
  assert.deepEqual(verstoesse("src/elevenlabs/probe.ts", "src/elevenlabs/outbound.js"), []);
});

test("Weder outbound.js noch outbound.ts ist Eingang eines Bausteins der Karte", () => {
  const karte = JSON.parse(readFileSync(join(WURZEL, "tools/bausteine.json"), "utf8"));
  const eingaenge = karte.bausteine.flatMap((b) => (Array.isArray(b.eingaenge) ? b.eingaenge : []));
  assert.deepEqual(eingaenge.filter((d) => /^src\/elevenlabs\/outbound\.(js|ts)$/.test(d)), []);
});

const TABELLE = [
  [404, "result-unknown:poll-provider-404"],
  ["503", "result-unknown:poll-provider-503"],
  [[404], "result-unknown:poll-provider"],
  [{}, "result-unknown:poll-provider"],
  [true, "result-unknown:poll-provider"],
  [null, "result-unknown:poll-provider"],
  [undefined, "result-unknown:poll-provider"],
];

for (const [eingabe, erwartet] of TABELLE) {
  test(`pollProviderErrorReason(${JSON.stringify(eingabe)}) ergibt ${erwartet}`, () => {
    assert.equal(pollProviderErrorReason(eingabe), erwartet);
  });
}

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { ESLint } from "eslint";

const WURZEL = resolve(import.meta.dirname, "../..");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const DATEI = "tools/basis/selbstpruefung.json";
const FELDER = { uhrBestand: 8, uhrQuellenBestand: 46, uhrTestsBestand: 314 };

const bestand = JSON.parse(readFileSync(join(WURZEL, DATEI), "utf8"));
const konfiguration = readFileSync(join(WURZEL, "eslint.config.js"), "utf8");

function gitUmgebung() {
  const umgebung = { ...process.env };
  for (const name of Object.keys(umgebung)) if (name.startsWith("GIT_")) delete umgebung[name];
  return umgebung;
}

function git(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" }).trim();
}

function schreibe(ordner, pfad, inhalt) {
  mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
  writeFileSync(join(ordner, pfad), inhalt);
}

function bestaende(vorher, nachher) {
  const ordner = mkdtempSync(join(tmpdir(), "uhr-bestand-"));
  try {
    git(ordner, "init", "-q");
    schreibe(ordner, ".gitignore", "node_modules\n");
    schreibe(ordner, DATEI, `${JSON.stringify(vorher)}\n`);
    symlinkSync(join(WURZEL, "node_modules"), join(ordner, "node_modules"));
    git(ordner, "add", "--", ".");
    git(ordner, "commit", "-q", "-m", "basis");
    const basis = git(ordner, "rev-parse", "HEAD");
    schreibe(ordner, DATEI, `${JSON.stringify(nachher)}\n`);
    const ergebnis = spawnSync("node", [PRUEFEN, "bestaende", "--basis", basis], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" });
    return { gruen: ergebnis.status === 0, text: ergebnis.stdout };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

async function uhrMeldungen(filePath) {
  const eslint = new ESLint({ cwd: WURZEL });
  const [ergebnis] = await eslint.lintText("const jetzt = Date.now();\nexport default jetzt;\n", { filePath: join(WURZEL, filePath) });
  return ergebnis.messages.filter((meldung) => meldung.message.includes("Uhr als Wert übergeben") || meldung.message.includes("Echte Uhr in Tests"));
}

for (const [feld, anzahl] of Object.entries(FELDER)) {
  test(`uhr-bestand-als-datei: ${feld} steht mit allen ${anzahl} Einträgen in ${DATEI}`, () => {
    assert.equal(bestand[feld].length, anzahl);
    assert.equal(new Set(bestand[feld]).size, anzahl);
  });

  test(`uhr-bestand-als-datei: ein neuer Eintrag in ${feld} macht die Bestandsprüfung rot`, () => {
    const ergebnis = bestaende(bestand, { ...bestand, [feld]: [...bestand[feld], "neu/datei.js"] });
    assert.equal(ergebnis.gruen, false);
    assert.match(ergebnis.text, /tools\/basis\/selbstpruefung\.json: neu oder öfter eingefroren: .*neu\/datei\.js/);
  });

  test(`uhr-bestand-als-datei: ein gestrichener Eintrag in ${feld} bleibt grün`, () => {
    assert.equal(bestaende(bestand, { ...bestand, [feld]: bestand[feld].slice(1) }).gruen, true);
  });

  test(`uhr-bestand-als-datei: eslint.config.js führt ${feld} nicht mehr als Liste`, () => {
    assert.doesNotMatch(konfiguration, new RegExp(`const ${feld.replace(/[A-Z]/g, (b) => `_${b}`).toUpperCase()} = \\[`));
  });
}

test("uhr-bestand-als-datei: der Bestand liegt unverändert in der Datei", () => {
  assert.ok(["src/elevenlabs/outbound.js", "src/elevenlabs/outbound.ts"].includes(bestand.uhrBestand[0]));
  assert.equal(bestand.uhrBestand[1], "src/telephony/adapters/telnyx/numbers.js");
  assert.equal(bestand.uhrQuellenBestand.at(-1), "src/worker/provisioning-orchestrator.ts");
  assert.equal(bestand.uhrTestsBestand[0], "test/_iel-inbound-harness.js");
  assert.ok(bestand.uhrTestsBestand.includes("test/helpers/uhr-festlegen.mjs"));
});

const FAELLE = [
  ["src/telephony/call-lifecycle.ts", "uhrBestand", false],
  ["src/telephony/neue-fachlogik.js", "uhrBestand", true],
  ["src/billing/webhook.ts", "uhrQuellenBestand", false],
  ["src/billing/neue-fachlogik.js", "uhrQuellenBestand", true],
  ["test/helpers.js", "uhrTestsBestand", false],
  ["test/gemeinsam/neuer-test.test.js", "uhrTestsBestand", true],
];

for (const [pfad, feld, gemeldet] of FAELLE) {
  test(`uhr-bestand-als-datei: ${pfad} wird ${gemeldet ? "gemeldet" : "nicht gemeldet"}`, async () => {
    assert.equal(bestand[feld].includes(pfad), false === gemeldet);
    assert.equal((await uhrMeldungen(pfad)).length > 0, gemeldet);
  });
}

test("uhr-bestand-als-datei: der Umzug der Listen in die Datei gilt nicht als Wachstum", () => {
  assert.equal(bestaende({ befunde: bestand.befunde }, bestand).gruen, true);
});

test("uhr-bestand-als-datei: ein neuer Befund in den bisherigen Befunden bleibt rot", () => {
  const ergebnis = bestaende(bestand, { ...bestand, befunde: [...bestand.befunde, "test/neu.test.js|0123456789abcdef"] });
  assert.equal(ergebnis.gruen, false);
  assert.match(ergebnis.text, /selbstpruefung\.json: neu oder öfter eingefroren: test\/neu\.test\.js/);
});

test("uhr-bestand-als-datei: fehlt nur ein Feld in der Basis, bleibt ein neuer Eintrag in den anderen Feldern rot", () => {
  const ohneFeld = { ...bestand, uhrBestand: undefined };
  const ergebnis = bestaende(ohneFeld, { ...bestand, uhrTestsBestand: [...bestand.uhrTestsBestand, "neu/datei.js"] });
  assert.equal(ergebnis.gruen, false);
});

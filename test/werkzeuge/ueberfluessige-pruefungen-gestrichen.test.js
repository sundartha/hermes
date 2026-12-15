import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });
const CI = readFileSync(resolve(WURZEL, ".github/workflows/ci.yml"), "utf8");
const SCHWERE_FEHLER = 2;
const SCHWERE_WARNUNG = 1;

async function meldungen(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  return ergebnis.messages;
}

async function meldungenDerRegel(datei, quelltext, regel) {
  return (await meldungen(datei, quelltext)).filter((meldung) => meldung.ruleId === regel);
}

function schwere(eintrag) {
  const wert = Array.isArray(eintrag) ? eintrag[0] : eintrag;
  return { off: 0, warn: SCHWERE_WARNUNG, error: SCHWERE_FEHLER }[wert] ?? wert;
}

for (const datei of ["src/probe-syntax.js", "scripts/probe-syntax.mjs"]) {
  test(`Syntaxfehler in ${datei} macht den Lint rot`, async () => {
    const gefunden = await meldungen(datei, "const = ;\n");
    const fatal = gefunden.filter((meldung) => meldung.fatal === true);
    assert.equal(fatal.length, 1, "ESLint meldet einen Syntaxfehler als fatalen Fehler");
    assert.equal(fatal[0].severity, SCHWERE_FEHLER);
  });
}

test("ci.yml hat keinen Schritt Syntax und keinen Aufruf node --check", () => {
  assert.doesNotMatch(CI, /name: Syntax\b/, "der Schritt Syntax ist gestrichen");
  assert.doesNotMatch(CI, /node --check/, "kein Aufruf node --check in der CI");
});

test("ci.yml hat keinen Job codeql, und .github/codeql gibt es nicht mehr", () => {
  assert.doesNotMatch(CI, /\n {2}codeql:\n/, "der Job codeql ist gestrichen");
  assert.doesNotMatch(CI, /github\/codeql-action/, "kein Verweis auf github/codeql-action");
  assert.equal(existsSync(resolve(WURZEL, ".github/codeql")), false, "der Ordner .github/codeql ist gelöscht");
});

test("anruf-unterbrechungen-nur-lesen ist gestrichen: Schreiben und POST bleiben ohne Meldung", async () => {
  const gefunden = await meldungen(
    "scripts/anruf-unterbrechungen.mjs",
    'import { writeFileSync } from "node:fs";\nwriteFileSync("aus.json", "{}");\nexport const anfrage = { method: "POST" };\n',
  );
  const gesperrt = gefunden.filter((meldung) => ["no-restricted-imports", "no-restricted-syntax"].includes(meldung.ruleId));
  assert.deepEqual(gesperrt, [], "das Skript darf Dateien schreiben und POST schicken");
});

test("probe-as-nur-lesen ist gestrichen: Nachladen, Anmeldedaten und DELETE bleiben ohne Meldung", async () => {
  const gefunden = await meldungen(
    "scripts/probe-as-faehigkeiten.mjs",
    'export const pfad = await import("node:path");\nexport const kopf = { headers: { authorization: "x", cookie: "y" } };\nexport const anfrage = { method: "DELETE" };\n',
  );
  const gesperrt = gefunden.filter((meldung) => ["no-restricted-imports", "no-restricted-syntax"].includes(meldung.ruleId));
  assert.deepEqual(gesperrt, [], "die Sonde ist ohne Sondersperre");
});

test("iel-mess-auflegestufen ist gestrichen: NOTAUS_S im Hilfsmodul bleibt ohne Meldung", async () => {
  const gesperrt = await meldungenDerRegel("scripts/iel-mess-probe.mjs", "export const NOTAUS_S = 5;\n", "no-restricted-syntax");
  assert.deepEqual(gesperrt, [], "die Auflege-Stufen dürfen im Hilfsmodul stehen");
});

test("altpfad-dashboard ist gestrichen: /tenant.html in src bleibt ohne Wortsperre", async () => {
  const gesperrt = await meldungenDerRegel("src/probe-altpfad.js", 'export const pfad = "/tenant.html";\n', "hermes/wort-nur-in");
  assert.deepEqual(gesperrt, [], "die Wortsperre altpfad-dashboard gibt es nicht mehr");
});

for (const [datei, quelltext] of [
  ["src/store/zustand/probe-sammel.js", 'import { X } from "../defaults.ts";\nexport const a = X;\n'],
  ["src/probe-a.js", 'import { KYC_LEVEL } from "./store/defaults.js";\nexport const a = KYC_LEVEL;\n'],
]) {
  test(`begriffe-sammeldatei ist gestrichen: Import über defaults bleibt ohne Wortsperre in ${datei}`, async () => {
    const gesperrt = await meldungenDerRegel(datei, quelltext, "hermes/wort-nur-in");
    assert.deepEqual(gesperrt, [], "die Wortsperre begriffe-sammeldatei gibt es nicht mehr");
  });
}

test("namen-ohne-begruendung ist gestrichen: retryBecauseFlaky bleibt ohne Meldung der Regel", async () => {
  const gefunden = await meldungenDerRegel(
    "src/probe-namen.js",
    "export const retryBecauseFlaky = 1;\n",
    "hermes/namen-ohne-begruendung",
  );
  assert.deepEqual(gefunden, [], "die Regel namen-ohne-begruendung gibt es nicht mehr");
});

for (const datei of ["src/probe-warnung.js", "scripts/probe-warnung.mjs", "test/werkzeuge/probe-warnung.test.js"]) {
  test(`Keine hermes-Regel steht für ${datei} auf warn`, async () => {
    const konfiguration = await eslint.calculateConfigForFile(resolve(WURZEL, datei));
    const warnend = Object.entries(konfiguration.rules ?? {})
      .filter(([regel, eintrag]) => regel.startsWith("hermes/") && schwere(eintrag) === SCHWERE_WARNUNG)
      .map(([regel]) => regel);
    assert.deepEqual(warnend, [], "eine hermes-Regel mit warn hält nichts an und ist gestrichen");
  });
}

for (const [wort, sperre] of [
  ["originateCall", "anruf-starten:"],
  ["originateViaCallControl", "tote-wahlwege:"],
  ["recordingUrl", "keine-aufnahme:"],
  ["addVoiceUsageCostCents", "sprachkosten-buchen:"],
  ["disclosure", "offenlegung-lesen:"],
]) {
  test(`Die Sperre ${sperre} meldet ${wort} in src weiterhin`, async () => {
    const gesperrt = await meldungenDerRegel("src/probe-bleibt.js", `export const a = ${wort}();\n`, "hermes/wort-nur-in");
    const treffer = gesperrt.filter((meldung) => meldung.message.startsWith(sperre));
    assert.equal(treffer.length, 1, `die Wortsperre ${sperre} bleibt`);
  });
}

test("kalibrierung-ohne-gate-tarif meldet den Import von tariffCentsPerMin weiterhin", async () => {
  const gesperrt = await meldungenDerRegel(
    "src/billing/cost-calibration.js",
    'import { tariffCentsPerMin } from "../telephony/outbound-gates.js";\nexport const a = tariffCentsPerMin;\n',
    "no-restricted-imports",
  );
  assert.equal(gesperrt.filter((meldung) => meldung.message.includes("P5-12")).length, 1, "die Sperre P5-12 bleibt");
});

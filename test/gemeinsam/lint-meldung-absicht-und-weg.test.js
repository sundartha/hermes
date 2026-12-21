import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

import repoKonfiguration from "../../eslint.config.js";
import hermesRegeln from "../../tools/eslint-rules/index.js";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TABELLE = resolve(WURZEL, "eslint-meldungen.json");
const ZUSATZ_HOECHSTENS_ZEICHEN = 240;
const EIGENE_PRAEFIXE = ["hermes/", "hermes-tests/", "hermes-typen/"];
const EINTRAGS_MELDUNGEN = new Set([
  "no-restricted-syntax",
  "no-restricted-properties",
  "no-restricted-imports",
  "no-restricted-globals",
]);
const PFAD_ENDUNGEN = [".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".json", ".md", ".yml"];
const PFAD_RAND = /^[`()"'„“.,;:]+|[`()"'„“.,;:]+$/g;
const GESPERRTE_WOERTER = ["process.env", "Date.now", "setTimeout", "setInterval", "typeof", " as ", "eslint-disable"];
const JS_PROBE = "src/probe-meldung.js";
const TS_PROBE = "src/anrufe/start/anrufstart.ts";

const KOPIE_OHNE_TABELLE = ["src", "tools", "eslint.config.js", "eslint-suppressions.json", "package.json", "tsconfig.json", ".dependency-cruiser.cjs"];
const KOPIE_PROBE = "src/probe-kopie.js";
const EXIT_OK = 0;
const wegwerfOrdner = [];

const eslint = new ESLint({ cwd: WURZEL });

after(() => {
  for (const ordner of wegwerfOrdner) rmSync(ordner, { recursive: true, force: true });
});

function kopieDesRepos({ mitTabelle }) {
  const wurzel = mkdtempSync(join(tmpdir(), "lint-meldungen-"));
  wegwerfOrdner.push(wurzel);
  const eintraege = mitTabelle ? [...KOPIE_OHNE_TABELLE, "eslint-meldungen.json"] : KOPIE_OHNE_TABELLE;
  for (const eintrag of eintraege) cpSync(join(WURZEL, eintrag), join(wurzel, eintrag), { recursive: true });
  symlinkSync(join(WURZEL, "node_modules"), join(wurzel, "node_modules"));
  writeFileSync(join(wurzel, KOPIE_PROBE), "export const WERT = 1;\n");
  return wurzel;
}

function eslintInKopie(wurzel) {
  return spawnSync(join(wurzel, "node_modules/.bin/eslint"), [KOPIE_PROBE], {
    cwd: wurzel,
    encoding: "utf8",
    env: { ...process.env, NODE_ENV: "test" },
    maxBuffer: 268_435_456,
  });
}

function ladeTabelle() {
  assert.ok(
    existsSync(TABELLE),
    "Die Tabelle eslint-meldungen.json fehlt im Wurzelordner: jede aktive Standardregel braucht dort absicht und weg",
  );
  return JSON.parse(readFileSync(TABELLE, "utf8"));
}

function istAktiv(wert) {
  const schwere = Array.isArray(wert) ? wert[0] : wert;
  return schwere !== "off" && schwere !== 0;
}

function istStandardregel(regel) {
  return !EIGENE_PRAEFIXE.some((praefix) => regel.startsWith(praefix)) && !EINTRAGS_MELDUNGEN.has(regel);
}

function aktiveStandardregeln() {
  const regeln = new Set();
  for (const block of repoKonfiguration) {
    for (const [regel, wert] of Object.entries(block.rules ?? {})) {
      if (istAktiv(wert) && istStandardregel(regel)) regeln.add(regel);
    }
  }
  return regeln;
}

const zusatz = (eintrag) => ` Absicht: ${eintrag.absicht} Weg: ${eintrag.weg}`;

function pfadeImWeg(weg) {
  return weg
    .split(/\s+/)
    .map((wort) => wort.replace(PFAD_RAND, ""))
    .filter((wort) => PFAD_ENDUNGEN.some((endung) => wort.endsWith(endung)));
}

function fehlendePfade(tabelle) {
  return Object.entries(tabelle).flatMap(([regel, eintrag]) =>
    pfadeImWeg(String(eintrag.weg ?? ""))
      .filter((pfad) => !existsSync(resolve(WURZEL, pfad)))
      .map((pfad) => `${regel}: ${pfad}`),
  );
}

async function meldungen(datei, quelltext, regel) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  return ergebnis.messages.filter((meldung) => meldung.ruleId === regel).map((meldung) => meldung.message);
}

async function grundmeldungen({ datei, quelltext, regel, plugins = {} }) {
  const repoRegeln = (await eslint.calculateConfigForFile(datei)).rules;
  const einzeln = new ESLint({
    cwd: WURZEL,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.js", "**/*.ts"],
        plugins,
        languageOptions: datei.endsWith(".ts") ? { parser: tseslint.parser } : {},
        rules: { [regel]: repoRegeln[regel] },
      },
    ],
  });
  const [ergebnis] = await einzeln.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  return ergebnis.messages.filter((meldung) => meldung.ruleId === regel).map((meldung) => meldung.message);
}

async function erwarteMitZusatz({ datei, quelltext, regel, plugins }) {
  const tabelle = ladeTabelle();
  assert.ok(tabelle[regel], `Die Tabelle hat keinen Eintrag für ${regel}`);
  const [grund] = await grundmeldungen({ datei, quelltext, regel, plugins });
  assert.ok(grund, `${regel} meldet den Probetext auch ohne Repo-Konfiguration`);
  assert.deepEqual(
    await meldungen(datei, quelltext, regel),
    [grund + zusatz(tabelle[regel])],
    `${regel}: die Meldung ist der englische Text gefolgt von „ Absicht: … Weg: …“ aus eslint-meldungen.json`,
  );
}

async function erwarteUnveraendert({ datei, quelltext, regel, plugins }) {
  const grund = await grundmeldungen({ datei, quelltext, regel, plugins });
  assert.ok(grund.length > 0, `${regel} meldet den Probetext auch ohne Repo-Konfiguration`);
  assert.deepEqual(await meldungen(datei, quelltext, regel), grund, `${regel}: die Meldung bleibt wortgleich, ohne Zusatz`);
}

test("Kriterium 1: jede aktive Standardregel hat in der Tabelle eine Absicht und einen Weg", () => {
  const tabelle = ladeTabelle();
  const ohneEintrag = [...aktiveStandardregeln()].filter(
    (regel) => !String(tabelle[regel]?.absicht ?? "").trim() || !String(tabelle[regel]?.weg ?? "").trim(),
  );
  assert.deepEqual(ohneEintrag, [], `Diese aktiven Standardregeln haben keinen vollständigen Eintrag: ${ohneEintrag.join(", ")}`);
});

test("Kriterium 2: die Tabelle nennt nur aktive Standardregeln", () => {
  const aktiv = aktiveStandardregeln();
  const veraltet = Object.keys(ladeTabelle()).filter((regel) => !aktiv.has(regel));
  assert.deepEqual(veraltet, [], `Diese Regeln stehen in der Tabelle, sind aber keine aktive Standardregel: ${veraltet.join(", ")}`);
});

test("Kriterium 3: jeder Pfad in einem Weg existiert, auch in Backticks oder am Satzende", () => {
  const tabelle = ladeTabelle();
  const erfunden = {
    "max-params": { absicht: "Probe", weg: "Weg: siehe src/gibt-es-nicht.ts." },
    "max-depth": { absicht: "Probe", weg: "die Prüfung (`src/gibt-es-nicht.ts`) nutzen" },
  };
  assert.deepEqual(fehlendePfade(erfunden), ["max-params: src/gibt-es-nicht.ts", "max-depth: src/gibt-es-nicht.ts"]);
  const fehlend = fehlendePfade(tabelle);
  assert.deepEqual(fehlend, [], `Diese Wege nennen Pfade, die es im Repo nicht gibt: ${fehlend.join(", ")}`);
});

test("Kriterium 4 und Szenario: vier Parameter in src/ ergeben bei max-params den englischen Text mit Zusatz", () =>
  erwarteMitZusatz({
    datei: JS_PROBE,
    quelltext: "function summe(eins, zwei, drei, vier) { return eins + zwei + drei + vier; }\nexport { summe };\n",
    regel: "max-params",
  }));

test("Kriterium 5: any in einer typgeprüften TS-Datei ergibt bei no-explicit-any den englischen Text mit Zusatz", () =>
  erwarteMitZusatz({
    datei: TS_PROBE,
    quelltext: "export const wert: any = 1;\n",
    regel: "@typescript-eslint/no-explicit-any",
    plugins: { "@typescript-eslint": tseslint.plugin },
  }));

test("Szenario: eine Typbehauptung in TS ergibt den Zusatz mit dem Weg über src/utils/eingabe-pruefen.ts", async () => {
  const regel = "@typescript-eslint/consistent-type-assertions";
  await erwarteMitZusatz({
    datei: TS_PROBE,
    quelltext: 'export const wert = JSON.parse("1") as number;\n',
    regel,
    plugins: { "@typescript-eslint": tseslint.plugin },
  });
  assert.match(ladeTabelle()[regel].weg, /src\/utils\/eingabe-pruefen\.ts/, `${regel}: der Weg verweist auf die Prüfung an der Grenze`);
});

test("Kriterium 6: jeder Zusatz ist höchstens 240 Zeichen lang", () => {
  const zuLang = Object.entries(ladeTabelle())
    .filter(([, eintrag]) => zusatz(eintrag).length > ZUSATZ_HOECHSTENS_ZEICHEN)
    .map(([regel]) => regel);
  assert.deepEqual(zuLang, [], `Diese Zusätze sind länger als ${ZUSATZ_HOECHSTENS_ZEICHEN} Zeichen: ${zuLang.join(", ")}`);
});

test("Kriterium 7: kein Weg nennt einen gesperrten Weg", () => {
  const gesperrt = Object.entries(ladeTabelle())
    .filter(([, eintrag]) => GESPERRTE_WOERTER.some((wort) => String(eintrag.weg).includes(wort)))
    .map(([regel]) => regel);
  assert.deepEqual(gesperrt, [], `Diese Wege nennen einen gesperrten Weg: ${gesperrt.join(", ")}`);
});

test("Szenario: process.env außerhalb von src/config.ts meldet genau den bisherigen Text, ohne Zusatz", () =>
  erwarteUnveraendert({ datei: JS_PROBE, quelltext: "export const a = process.env.X;\n", regel: "no-restricted-properties" }));

test("Bleibt unverändert: die Meldung einer eigenen Hermes-Regel bleibt wortgleich", () =>
  erwarteUnveraendert({
    datei: JS_PROBE,
    quelltext: 'export const a = (req) => typeof req.body.email === "string";\n',
    regel: "hermes/eingabe-nur-mit-schema",
    plugins: { hermes: hermesRegeln },
  }));

test("Bleibt unverändert: der Autofix von prefer-const in TS-Dateien greift weiter", async () => {
  const mitAutofix = new ESLint({ cwd: WURZEL, fix: true });
  const [ergebnis] = await mitAutofix.lintText("let wert = 1;\nexport { wert };\n", { filePath: resolve(WURZEL, TS_PROBE) });
  assert.match(ergebnis.output ?? "", /const wert = 1;/);
});

test("Bleibt unverändert: TS-Dateien unter apps/ haben weiter keine Lint-Konfiguration", async () => {
  assert.equal(await eslint.calculateConfigForFile("apps/hermes-studio/src/brand/bibel.ts"), undefined);
});

test("Bleibt unverändert: ein Parse-Fehler hat keine Regel und denselben Text", async () => {
  const quelltext = "export const = ;\n";
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, JS_PROBE) });
  const ohneKonfiguration = new ESLint({ cwd: WURZEL, overrideConfigFile: true });
  const [grund] = await ohneKonfiguration.lintText(quelltext, { filePath: resolve(WURZEL, JS_PROBE) });
  assert.deepEqual(
    ergebnis.messages.map((meldung) => [meldung.ruleId, meldung.message]),
    grund.messages.map((meldung) => [meldung.ruleId, meldung.message]),
  );
});

test("Szenario: eine Kopie des Repos ohne eslint-meldungen.json bricht den Lint ab und nennt die fehlende Tabelle", () => {
  const lauf = eslintInKopie(kopieDesRepos({ mitTabelle: false }));
  const ausgabe = `${lauf.stdout}${lauf.stderr}`;
  assert.notEqual(
    lauf.status,
    EXIT_OK,
    `Ohne eslint-meldungen.json darf der Lint nicht grün enden, sonst entfallen alle Zusätze stumm. Ausgabe: ${ausgabe}`,
  );
  assert.match(ausgabe, /eslint-meldungen\.json/, `Die Ausgabe nennt die fehlende Tabelle eslint-meldungen.json. Ausgabe: ${ausgabe}`);
});

test("Szenario: dieselbe Kopie mit eslint-meldungen.json bricht nicht wegen der Tabelle ab", () => {
  const lauf = eslintInKopie(kopieDesRepos({ mitTabelle: true }));
  const ausgabe = `${lauf.stdout}${lauf.stderr}`;
  assert.doesNotMatch(ausgabe, /eslint-meldungen\.json/, `Mit kopierter Tabelle meldet der Lint keinen Abbruch wegen der Tabelle. Ausgabe: ${ausgabe}`);
});

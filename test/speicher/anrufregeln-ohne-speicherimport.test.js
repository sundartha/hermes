import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

import { ROOT } from "../helpers.js";

const KIND_FRIST_MS = 60_000;
const GROSSE_AUSGABE = 256 * 1024 * 1024;
const DEPCRUISE = path.join(ROOT, "node_modules/.bin/depcruise");
const ZUSTANDSFUNKTIONEN = "src/store/state-ops.js";
const FASSADE = "src/store.js";
const BENANNTER_IMPORT = "patternAndImportName";
const ANRUFREGELN = [
  "callStartAnchorMs",
  "cappedEndedAtMs",
  "carrierEndMsOf",
  "classifyCallTime",
  "FROM_SOURCE",
  "istKlingelRueckfrage",
  "openingLineHash",
];
const OHNE_SPEICHER = [
  "src/elevenlabs/outbound.js",
  "src/telephony/call-lifecycle.ts",
  "src/telephony/reattach.ts",
];

const istAusserhalbDesSpeichers = (datei) => datei !== FASSADE && !datei.startsWith("src/store/");

function moduleUnterSrc() {
  const lauf = spawnSync(
    DEPCRUISE,
    ["src", "--no-config", "--include-only", "^src", "--output-type", "json"],
    {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: GROSSE_AUSGABE,
      timeout: KIND_FRIST_MS,
    },
  );
  assert.equal(lauf.status, 0, `depcruise lief nicht durch:\n${lauf.stderr}`);
  return JSON.parse(lauf.stdout).modules;
}

function zieleVon(modul) {
  return modul.dependencies.map((abhaengigkeit) => abhaengigkeit.resolved);
}

async function anrufregelnAusZustandsfunktionen(dateien) {
  const eslint = new ESLint({
    cwd: ROOT,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.js", "**/*.ts", "**/*.mjs"],
        languageOptions: { parser: tseslint.parser, sourceType: "module" },
        rules: {
          "no-restricted-imports": [
            "error",
            { patterns: [{ regex: "(^|/)state-ops(\\.js)?$", importNames: ANRUFREGELN }] },
          ],
        },
      },
    ],
  });
  const ergebnisse = await eslint.lintFiles(dateien);
  const funde = [];
  for (const ergebnis of ergebnisse) {
    const datei = path.relative(ROOT, ergebnis.filePath);
    assert.deepEqual(
      ergebnis.messages.filter((meldung) => meldung.fatal),
      [],
      `${datei} ließ sich nicht lesen`,
    );
    const benannt = ergebnis.messages.filter((meldung) => meldung.messageId === BENANNTER_IMPORT);
    const namen = ANRUFREGELN.filter((name) =>
      benannt.some((meldung) => meldung.message.includes(`'${name}'`)),
    );
    if (namen.length > 0) funde.push(`${datei}: ${namen.join(", ")}`);
  }
  return funde;
}

const module = moduleUnterSrc();
const ausserhalbDesSpeichers = module.filter((modul) => istAusserhalbDesSpeichers(modul.source));

test("anrufregeln-ohne-speicherimport: außerhalb des Speichers holt niemand eine Anrufregel aus state-ops.js", async () => {
  const nutzer = ausserhalbDesSpeichers
    .filter((modul) => zieleVon(modul).includes(ZUSTANDSFUNKTIONEN))
    .map((modul) => modul.source);
  const funde = nutzer.length > 0 ? await anrufregelnAusZustandsfunktionen(nutzer) : [];
  assert.deepEqual(
    funde,
    [],
    "erwartet: die Anrufregeln kommen aus src/begriffe/, nicht aus src/store/state-ops.js",
  );
});

for (const datei of OHNE_SPEICHER) {
  test(`anrufregeln-ohne-speicherimport: ${datei} importiert weder state-ops.js noch store.js`, () => {
    const modul = module.find((eintrag) => eintrag.source === datei);
    assert.ok(modul, `${datei} fehlt in der Messung`);
    const speicherImporte = zieleVon(modul).filter(
      (ziel) => ziel === ZUSTANDSFUNKTIONEN || ziel === FASSADE,
    );
    assert.deepEqual(
      speicherImporte,
      [],
      `erwartet: ${datei} rechnet mit den Anrufregeln aus src/begriffe/ und lädt den Speicher nicht`,
    );
  });
}

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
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
const STATE_OPS_PFAD = "/(^|\\/)state-ops(\\.js)?$/";
const MODULPFADE_AUF_STATE_OPS = [
  `ImportDeclaration[source.value=${STATE_OPS_PFAD}]`,
  `ExportNamedDeclaration[source.value=${STATE_OPS_PFAD}]`,
  `ExportAllDeclaration[source.value=${STATE_OPS_PFAD}]`,
  `ImportExpression[source.value=${STATE_OPS_PFAD}]`,
];
const START = ["src/boot.js", "src/server.js"];

const DOPPELTE_NAMEN = [
  "markNumberElInboundTrunkBelegt",
  "newId",
  "pendingConsult",
  "planMinutesExceeded",
  "setTenantGeo",
  "tenantActiveSubscriber",
  "tenantGeo",
  "tenantInactive",
  "tenantStripe",
  "tenantSubscription",
];

const BISHERIGE_NUTZER_DER_DOPPELTEN_NAMEN = {
  "src/billing/meter.js": ["planMinutesExceeded"],
  "src/billing/provision-retry-sweep.ts": ["tenantStripe"],
  "src/billing/provision-retry.ts": ["tenantActiveSubscriber", "tenantStripe"],
  "src/billing/provision-trigger.ts": ["tenantGeo"],
  "src/boot.js": ["pendingConsult"],
  "src/onboarding.ts": ["markNumberElInboundTrunkBelegt", "tenantStripe", "tenantSubscription"],
  "src/release-reconcile.ts": ["tenantInactive"],
  "src/routes/api-calls.ts": ["newId"],
  "src/routes/api-onboard.js": ["setTenantGeo"],
  "src/self-service-routes.js": ["tenantGeo"],
};

const karte = JSON.parse(readFileSync(path.join(ROOT, "tools/bausteine.json"), "utf8"));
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

function dateienAusserhalbDesSpeichersMitImportVon(module, ziel) {
  return module
    .filter((modul) => istAusserhalbDesSpeichers(modul.source))
    .filter((modul) => modul.dependencies.some((abhaengigkeit) => abhaengigkeit.resolved === ziel))
    .map((modul) => modul.source);
}

async function dateienAusserhalbDesSpeichersMitModulpfadAufStateOps(module) {
  const dateien = module
    .map((modul) => modul.source)
    .filter((datei) => istAusserhalbDesSpeichers(datei) && /\.(js|ts|mjs)$/.test(datei));
  const eslint = new ESLint({
    cwd: ROOT,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.js", "**/*.ts", "**/*.mjs"],
        languageOptions: { parser: tseslint.parser, sourceType: "module" },
        rules: { "no-restricted-syntax": ["error", ...MODULPFADE_AUF_STATE_OPS] },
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
    for (const meldung of ergebnis.messages) funde.push(`${datei}:${meldung.line}`);
  }
  return funde;
}

async function benannteImporteAusDerFassade(dateien, namen) {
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
            { patterns: [{ regex: "(^|/)store\\.js$", importNames: namen }] },
          ],
        },
      },
    ],
  });
  const ergebnisse = await eslint.lintFiles(dateien);
  const funde = new Map();
  for (const ergebnis of ergebnisse) {
    const datei = path.relative(ROOT, ergebnis.filePath);
    assert.deepEqual(
      ergebnis.messages.filter((meldung) => meldung.fatal),
      [],
      `${datei} ließ sich nicht lesen`,
    );
    const benannt = ergebnis.messages.filter((meldung) => meldung.messageId === BENANNTER_IMPORT);
    funde.set(
      datei,
      namen.filter((name) => benannt.some((meldung) => meldung.message.includes(`'${name}'`))),
    );
  }
  return funde;
}

const module = moduleUnterSrc();

test("state-ops-nur-ueber-die-fassade: keine Datei außerhalb des Speichers importiert state-ops.js direkt", () => {
  assert.deepEqual(
    dateienAusserhalbDesSpeichersMitImportVon(module, ZUSTANDSFUNKTIONEN),
    [],
    "erwartet: außerhalb von src/store/ holt jede Datei den Speicher nur über src/store.js",
  );
});

test("state-ops-nur-ueber-die-fassade: auch kein dynamisches import() oder export … from nennt state-ops.js außerhalb des Speichers", async () => {
  assert.deepEqual(
    await dateienAusserhalbDesSpeichersMitModulpfadAufStateOps(module),
    [],
    "erwartet: außerhalb von src/store/ führt kein import, export … from oder import() zu state-ops.js",
  );
});

test("state-ops-nur-ueber-die-fassade: auch der Start (boot.js, server.js) kommt ohne state-ops.js aus", () => {
  const start = dateienAusserhalbDesSpeichersMitImportVon(module, ZUSTANDSFUNKTIONEN).filter(
    (datei) => START.includes(datei),
  );
  assert.deepEqual(
    start,
    [],
    "erwartet: src/boot.js und src/server.js importieren state-ops.js nicht",
  );
});

test("state-ops-nur-ueber-die-fassade: state-ops.js ist kein Eingang von speicher mehr, die übrigen Eingänge bleiben", () => {
  const speicher = karte.bausteine.find((eintrag) => eintrag.baustein === "speicher");
  assert.equal(
    speicher.eingaenge.includes(ZUSTANDSFUNKTIONEN),
    false,
    "erwartet: src/store/state-ops.js steht nicht mehr in eingaenge von speicher",
  );
  assert.deepEqual([...speicher.eingaenge].sort(), ["src/audit-store.js", FASSADE]);
});

test("state-ops-nur-ueber-die-fassade: niemand außerhalb des Speichers holt einen doppelten Namen ohne ImZustand aus store.js", async () => {
  const nutzerDerFassade = dateienAusserhalbDesSpeichersMitImportVon(module, FASSADE);
  const funde = await benannteImporteAusDerFassade(nutzerDerFassade, DOPPELTE_NAMEN);
  const verstoesse = [...funde]
    .filter(([, namen]) => namen.length > 0)
    .map(([datei, namen]) => `${datei}: ${namen.join(", ")}`);
  assert.deepEqual(
    verstoesse,
    [],
    "erwartet: die reinen Zustandsfunktionen heißen an der Fassade <name>ImZustand",
  );
});

test("state-ops-nur-ueber-die-fassade: die bisherigen Nutzer holen die reinen Zustandsfunktionen als ImZustand aus store.js", async () => {
  const dateien = Object.keys(BISHERIGE_NUTZER_DER_DOPPELTEN_NAMEN);
  const imZustand = DOPPELTE_NAMEN.map((name) => `${name}ImZustand`);
  const funde = await benannteImporteAusDerFassade(dateien, imZustand);
  for (const [datei, namen] of Object.entries(BISHERIGE_NUTZER_DER_DOPPELTEN_NAMEN)) {
    const fehlend = namen.filter((name) => !funde.get(datei).includes(`${name}ImZustand`));
    assert.deepEqual(
      fehlend,
      [],
      `erwartet: ${datei} importiert ${fehlend.map((name) => `${name}ImZustand`).join(", ")} aus src/store.js`,
    );
  }
});

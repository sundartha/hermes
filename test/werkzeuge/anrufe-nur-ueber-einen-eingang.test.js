import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { regelMeldungen } from "../helpers/eslint-regel.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const DEPCRUISE = join(WURZEL, "node_modules/.bin/depcruise");
const ZEITGRENZE = { timeout: 120_000 };
const EINGANG = "src/anrufe/eingang.ts";
const WAEHLENDE_ROUTE = "src/anrufe/routen/api-calls.ts";
const DARF_NICHT_WAEHLEN = ["src/betrieb/routen/api-calls.ts", "src/anrufe/routen/voice.ts", "src/anrufe/routen/webhooks-elevenlabs.ts", EINGANG];
const WAHLWEGE = [
  { aufruf: "originateCall", sperre: "anruf-starten" },
  { aufruf: "originateElevenLabsCall", sperre: "anruf-starten" },
  { aufruf: "originateViaCallControl", sperre: "tote-wahlwege" },
];
const TORE_VOR_DEM_ANRUF = "src/anrufe/outbound-gates.ts";
const FRISTEN_LAUF = "src/anrufe/fristen-lauf.ts";
const AUSFALL_WAECHTER = "src/anrufe/outage-report.ts";
const PREISDRIFT_WACHE = "src/billing/price-drift-watch.ts";
const SERVER = "src/server.js";

const wortMeldungen = regelMeldungen("hermes/wort-nur-in");

for (const { aufruf, sperre } of WAHLWEGE) {
  test(`Anrufe-Eingang: ${aufruf} außerhalb von ${WAEHLENDE_ROUTE} meldet ESLint und nennt diese Datei als einzigen Ort zum Wählen (SEC-P6)`, async () => {
    for (const datei of DARF_NICHT_WAEHLEN) {
      const alle = await wortMeldungen(datei, `export const a = (anbieter) => anbieter.${aufruf}();\n`);
      const gefunden = alle.filter(({ message }) => message.startsWith(`${sperre}:`));
      assert.equal(gefunden.length, 1, `${datei} darf keinen Anruf starten, sonst laufen die Sperren vor dem Anruf nicht`);
      assert.ok(gefunden[0].message.includes(WAEHLENDE_ROUTE), `die Meldung zeigt auf ${WAEHLENDE_ROUTE}: ${gefunden[0].message}`);
    }
  });
}

test(`Anrufe-Eingang: ${WAEHLENDE_ROUTE} darf Anrufe starten`, async () => {
  const gefunden = await wortMeldungen(
    WAEHLENDE_ROUTE,
    "export const a = (anbieter) => [anbieter.originateCall(), anbieter.originateElevenLabsCall()];\n",
  );
  assert.deepEqual(gefunden.map(({ message }) => message), [], "die Anrufroute ist der eine erlaubte Ort");
});

test(`Anrufe-Eingang: Date.now() in ${FRISTEN_LAUF} meldet ESLint, die Uhr kommt als Wert`, async () => {
  const uhr = await regelMeldungen("no-restricted-properties")(FRISTEN_LAUF, "export const jetzt = () => Date.now();\n");
  assert.equal(uhr.length, 1, JSON.stringify(uhr));
  assert.match(uhr[0].message, /Uhr als Wert übergeben/);
});

test(`Anrufe-Eingang: eine modulweite Map in ${FRISTEN_LAUF} meldet ESLint, Fristen liegen in der Datenbank`, async () => {
  const sammlung = await regelMeldungen("hermes/modulweite-sammlung")(FRISTEN_LAUF, "const offen = new Map();\n");
  assert.equal(sammlung.length, 1, JSON.stringify(sammlung));
});

async function architekturVerstoesse(t, dateien) {
  const ordner = mkdtempSync(join(tmpdir(), "anrufe-architektur-"));
  t.after(() => rmSync(ordner, { recursive: true, force: true }));
  for (const [pfad, inhalt] of Object.entries(dateien)) {
    mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
    writeFileSync(join(ordner, pfad), inhalt);
  }
  const oberste = new Set(Object.keys(dateien).map((pfad) => pfad.split("/", 1)[0]));
  const lauf = await skriptLauf(
    "depcruise",
    [DEPCRUISE, ...oberste, "--config", join(WURZEL, ".dependency-cruiser.cjs"), "--output-type", "json"],
    { cwd: ordner },
  );
  const { violations } = JSON.parse(lauf.stdout).summary;
  return violations.map(({ rule, from }) => `${rule.name}: ${from}`);
}

const WAECHTER = { [AUSFALL_WAECHTER]: "export const waechter = 1;\n", [PREISDRIFT_WACHE]: "export const wache = 1;\n" };
const PREISDRIFT_IMPORT = 'import "./billing/price-drift-watch.ts";\n';

test("Anrufe-Eingang: importiert ein Test die Sperren vor dem Anruf direkt statt über den Eingang, ist die Architekturprüfung rot", ZEITGRENZE, async (t) => {
  const verstoesse = await architekturVerstoesse(t, {
    [TORE_VOR_DEM_ANRUF]: "export const tore = 1;\n",
    [EINGANG]: "export const eingang = 1;\n",
    "test/anrufe/direkt.test.js": `import "../../${TORE_VOR_DEM_ANRUF}";\n`,
    "test/anrufe/ueber-den-eingang.test.js": `import "../../${EINGANG}";\n`,
  });
  assert.deepEqual(verstoesse, ["tests-nur-ueber-eingaenge: test/anrufe/direkt.test.js"]);
});

test("Anrufe-Eingang: importiert src/server.js den Ausfallwächter, ist die Architekturprüfung grün", ZEITGRENZE, async (t) => {
  const verstoesse = await architekturVerstoesse(t, { ...WAECHTER, [SERVER]: `import "./anrufe/outage-report.ts";\n${PREISDRIFT_IMPORT}` });
  assert.deepEqual(verstoesse, []);
});

test("Anrufe-Eingang: fehlt in src/server.js der Import des Ausfallwächters, ist die Architekturprüfung rot", ZEITGRENZE, async (t) => {
  const verstoesse = await architekturVerstoesse(t, { ...WAECHTER, [SERVER]: PREISDRIFT_IMPORT });
  assert.deepEqual(verstoesse, [`server-baut-ausfall-meldung: ${SERVER}`], `ohne ${AUSFALL_WAECHTER} meldet der laufende Dienst keine Ausfälle`);
});

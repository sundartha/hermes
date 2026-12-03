import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

import { ROOT } from "../helpers.js";
import { kindUmgebung } from "./kind-umgebung.mjs";

const FRIST_GESETZT_MS = 5000;
const VARIABLE = "WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS";
const SKRIPT = [
  'import("./src/config.ts").then(({ config, CONFIG_NAMESPACES }) => {',
  "const store = Object.fromEntries(CONFIG_NAMESPACES.store.map((schluessel) => [schluessel, config.store[schluessel]]));",
  "process.stdout.write(String(store.webhookZustellungZugriffFristMs));",
  "});",
].join("\n");

function fristMitUmgebung(umgebung) {
  const env = kindUmgebung({ NODE_ENV: "test", ...umgebung });
  return Number(execFileSync(process.execPath, ["--input-type=module", "-e", SKRIPT], { cwd: ROOT, env, encoding: "utf8" }));
}

const TABELLE = [
  { name: "ohne Wert gilt 1000 ms", wert: undefined, erwartet: 1000 },
  { name: "ein gesetzter Wert gilt", wert: "5000", erwartet: 5000 },
  { name: "genau am Minimum gilt der Wert", wert: "1000", erwartet: 1000 },
  { name: "unter dem Minimum gilt 1000 ms", wert: "999", erwartet: 1000 },
  { name: "genau am Maximum gilt der Wert", wert: "10000", erwartet: 10000 },
  { name: "ueber dem Maximum gilt das Maximum", wert: "10001", erwartet: 10000 },
];

for (const { name, wert, erwartet } of TABELLE) {
  test(`Zugriffsfrist der Webhook-Zustellung: ${name}`, () => {
    assert.equal(fristMitUmgebung({ [VARIABLE]: wert }), erwartet);
  });
}

async function mitGesetzterFrist(lauf) {
  process.env[VARIABLE] = String(FRIST_GESETZT_MS);
  return lauf(await import("../../src/store/webhook-zustellung.js"));
}

const ZEITGRENZE_SQL = "set_config('statement_timeout'";

test("Zugriffsfrist der Webhook-Zustellung: die Datenbank bekommt die konfigurierte Frist als Statement- und Lock-Timeout", async () => {
  const aufrufe = [];
  const client = { query: async (text, params) => (aufrufe.push({ text, params }), { rows: [] }) };
  await mitGesetzterFrist(({ mitZeitgrenze }) => mitZeitgrenze({ withClient: (fn) => fn(client) }, { arbeit: async () => 1 }));
  const zeitgrenze = aufrufe.find((aufruf) => aufruf.text.includes(ZEITGRENZE_SQL));
  assert.deepEqual(zeitgrenze.params, [String(FRIST_GESETZT_MS)]);
});

test("Zugriffsfrist der Webhook-Zustellung: ein haengender Zugriff bricht genau nach der konfigurierten Frist ab", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const haengend = { withClient: () => new Promise(() => {}) };
  const ergebnis = await mitGesetzterFrist(async ({ mitZeitgrenze }) => {
    let zustand = "offen";
    const zugriff = mitZeitgrenze(haengend, { arbeit: async () => 1 }).catch((err) => {
      zustand = err.frist === true ? "frist" : "fehler";
    });
    t.mock.timers.tick(FRIST_GESETZT_MS - 1);
    await Promise.resolve();
    const vorher = zustand;
    t.mock.timers.tick(1);
    await zugriff;
    return { vorher, nachher: zustand };
  });
  assert.deepEqual(ergebnis, { vorher: "offen", nachher: "frist" });
});

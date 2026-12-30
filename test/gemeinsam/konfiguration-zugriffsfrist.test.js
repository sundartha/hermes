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

const BEFUND_SKRIPT = 'import("./src/config.ts").then(({ configFatalErrors }) => { process.stdout.write(JSON.stringify(configFatalErrors())); });';

test("Zugriffsfrist der Webhook-Zustellung: eine zu kleine Frist nennt ihren Namen im Fatal-Befund", () => {
  const env = kindUmgebung({ NODE_ENV: "test", [VARIABLE]: "999" });
  const meldungen = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", BEFUND_SKRIPT], { cwd: ROOT, env, encoding: "utf8" }));
  assert.ok(meldungen.includes("WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS=999 unterschreitet das Minimum 1000."), meldungen.join("|"));
});

process.env[VARIABLE] = String(FRIST_GESETZT_MS);
const { makePgStore, testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");

const WARTEN = "offen";
const ABGEBROCHEN = "frist";

test("Zugriffsfrist der Webhook-Zustellung: ein haengender Anruf-Zugriff bricht genau nach der konfigurierten Frist ab", async (t) => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const haengt = { an: false };
  const runner = {
    withClient: (fn) => (haengt.an ? new Promise(() => {}) : fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) })),
  };
  const store = makePgStore(runner);
  await store.init();
  haengt.an = true;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let zustand = WARTEN;
  const lesen = store.leseCall("call_unbekannt_zugriffsfrist").catch((err) => {
    zustand = err.frist === true ? ABGEBROCHEN : err.message;
  });
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  t.mock.timers.tick(FRIST_GESETZT_MS - 1);
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  assert.equal(zustand, WARTEN);
  t.mock.timers.tick(1);
  await lesen;
  assert.equal(zustand, ABGEBROCHEN);
});

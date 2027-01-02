import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BASE_ENV, tempDataDir } from "../helpers.js";
import { kindUmgebung } from "./kind-umgebung.mjs";
import { skriptLauf } from "./skript-lauf.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const BAD_URL = "postgres://baduser:s3cretpass@127.0.0.1:1/nodb";
const SPAETER_GESETZTE_URL = "postgres://baduser:s3cretpass@127.0.0.1:2/nodb";

const POOL_WIRFT = pathToFileURL(path.join(ROOT, "test", "gemeinsam", "pool-wirft.mjs")).href;
const MIT_WERFENDEM_POOL = `await import(${JSON.stringify(POOL_WIRFT)}); const s = await import("./src/store/eingang.js"); await s.oeffneSpeicher();`;
const TELNYX_NUMMER = "+491701234567";
const ZEITGRENZE_MS = 120_000;
const NICHT_GEOEFFNET = /Speicher nicht geoeffnet/;

const SKRIPTE = [
  ["bootstrap-tenant.js", [TELNYX_NUMMER, "telnyx"]],
  ["seed-owner-number.js", [TELNYX_NUMMER, "telnyx"]],
  ["erase-tenant.js", ["fremd-a", "--confirm"]],
  ["check-setup.js", []],
  ["unlock-tenant.js", ["owner", "--apply"]],
];

function lauf(code, env) {
  return skriptLauf("Skript mit dem Speicher-Eingang", [process.execPath, "--input-type=module", "-e", code], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, DATA_DIR: tempDataDir(), ...env }),
  });
}

const PG = { DATABASE_URL: BAD_URL };

test("Import des Speicher-Eingangs mit pg und unerreichbarer Datenbank laeuft ohne Wirkung durch", { timeout: ZEITGRENZE_MS }, async () => {
  const r = await lauf('const s = await import("./src/store/eingang.js"); console.log("OK " + typeof s.oeffneSpeicher);', PG);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /OK function/);
  assert.ok(!r.stderr.includes("[store]"), r.stderr);
});

test("pg: oeffneSpeicher() bei unerreichbarer Datenbank bricht mit [store] FATAL und Exit 1, ohne Geheimnis", { timeout: ZEITGRENZE_MS }, async () => {
  const r = await lauf('const s = await import("./src/store/eingang.js"); await s.oeffneSpeicher(); console.log("WEITER");', PG);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /\[store\] FATAL/);
  assert.ok(!r.stderr.includes("s3cretpass"));
  assert.ok(!r.stdout.includes("WEITER"));
});

function fatalZeile(r) {
  return r.stderr.split("\n").find((zeile) => zeile.startsWith("[store] FATAL"));
}

test("Laesst sich die Datenbank beim Start nicht oeffnen, endet Hermes mit Exit 1 und nennt dem Betreiber die Ursache", { timeout: ZEITGRENZE_MS }, async () => {
  const r = await lauf(MIT_WERFENDEM_POOL, PG);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /mit-meldung/);
});

test("Hat der Fehler beim Oeffnen keine Meldung, nennt Hermes dem Betreiber wenigstens die Art des Fehlers", { timeout: ZEITGRENZE_MS }, async () => {
  const r = await lauf(MIT_WERFENDEM_POOL, { ...PG, POOL_FEHLER: "ohne-meldung" });
  assert.equal(r.status, 1, r.stderr);
  assert.match(fatalZeile(r) ?? r.stderr, /Ursache: AggregateError$/);
});

test("Wird DATABASE_URL erst nach dem Import gesetzt, oeffnet Hermes die neue Adresse", { timeout: ZEITGRENZE_MS }, async () => {
  const r = await lauf(
    `const s = await import("./src/store/eingang.js"); process.env.DATABASE_URL = ${JSON.stringify(SPAETER_GESETZTE_URL)}; await s.oeffneSpeicher();`,
    PG,
  );
  assert.equal(r.status, 1, r.stderr);
  assert.match(fatalZeile(r) ?? r.stderr, /ECONNREFUSED 127\.0\.0\.1:2$/);
});

for (const [skript, argumente] of SKRIPTE) {
  test(`${skript} oeffnet den Speicher mit pg ausdruecklich`, { timeout: ZEITGRENZE_MS }, async () => {
    const r = await skriptLauf(skript, [process.execPath, path.join(ROOT, "scripts", skript), ...argumente], {
      cwd: ROOT,
      env: kindUmgebung({ ...BASE_ENV, DATA_DIR: tempDataDir(), ...PG, STRIPE_SECRET_KEY: "sk_test_attrappe" }),
    });
    assert.ok(!NICHT_GEOEFFNET.test(r.stdout + r.stderr), r.stdout + r.stderr);
    assert.ok(fatalZeile(r), r.stdout + r.stderr);
  });
}

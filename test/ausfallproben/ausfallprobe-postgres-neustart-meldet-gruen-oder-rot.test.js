import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { postgresNeustart } from "../../scripts/ausfallproben/proben/postgres-neustart.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCHWELLE_MS = 30_000;
const ABWEISEN_MS = 10_000;
const OHNE_WARTEN = { abweisenMs: 100, wiederBereitMs: 0, messTaktMs: 500 };
const OHNE_POSTGRES = `kein Postgres, uebersprungen (${POSTGRES_VARIABLE} fehlt)`;

function fuehreAus(args, zusatz = {}) {
  const start = Date.now();
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["scripts/ausfallproben.mjs", ...args],
      { cwd: ROOT, env: kindUmgebung(zusatz) },
      (fehler, stdout, stderr) => {
        const zeilen = stdout.trim().split("\n").filter(Boolean);
        const zeile = zeilen.pop();
        resolve({
          code: fehler ? fehler.code : 0,
          stdout,
          stderr,
          dauerMs: Date.now() - start,
          zeile: zeile ? JSON.parse(zeile) : null,
        });
      },
    );
  });
}

const postgres = () => ({ [POSTGRES_VARIABLE]: process.env[POSTGRES_VARIABLE] });

let gruenerLauf = null;
const gruen = () => (gruenerLauf ??= fuehreAus(["postgres-neustart"], postgres()));

test("postgres-neustart: nach gekappten Verbindungen und 10 s Abweisung ist /healthz wieder 200, Hermes lebt, Exit 0", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const lauf = await gruen();
  assert.equal(lauf.code, 0, lauf.stdout + lauf.stderr);
  assert.equal(lauf.zeile.probe, "postgres-neustart");
  assert.equal(lauf.zeile.ergebnis, "gruen");
  assert.equal(lauf.zeile.schwelle, SCHWELLE_MS);
  assert.ok(lauf.zeile.gemessen >= 0 && lauf.zeile.gemessen <= SCHWELLE_MS);
  assert.ok(lauf.zeile.grund.length > 0);
});

test("postgres-neustart: die Weiche hat Verbindungen gesehen, gekappt und 10 s lang abgewiesen", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const lauf = await gruen();
  const { beleg } = lauf.zeile;
  assert.ok(beleg.angenommen >= 1);
  assert.ok(beleg.gekappt >= 1);
  assert.equal(beleg.abweisenMs, ABWEISEN_MS);
  assert.ok(lauf.dauerMs >= ABWEISEN_MS, `Lauf dauerte ${lauf.dauerMs} ms`);
});

test("postgres-neustart: die Postgres-Adresse der aufrufenden Umgebung erreicht die Zeile nicht", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const lauf = await gruen();
  assert.equal(lauf.stdout.includes(process.env[POSTGRES_VARIABLE]), false);
});

test("postgres-neustart: ohne Postgres-Adresse ist die Probe rot mit Grund, Exit 1", async () => {
  const lauf = await fuehreAus(["postgres-neustart"], { [POSTGRES_VARIABLE]: undefined });
  assert.equal(lauf.code, 1, lauf.stdout + lauf.stderr);
  assert.equal(lauf.zeile.ergebnis, "rot");
  assert.equal(lauf.zeile.grund, "HERMES_TEST_POSTGRES_URL fehlt");
});

test("postgres-neustart: eine Postgres-Adresse ausser Loopback ist rot, ohne dorthin zu verbinden", async () => {
  const lauf = await fuehreAus(["postgres-neustart"], {
    [POSTGRES_VARIABLE]: "postgres://nutzer@192.0.2.1:5432/postgres",
  });
  assert.equal(lauf.code, 1, lauf.stdout + lauf.stderr);
  assert.equal(lauf.zeile.ergebnis, "rot");
  assert.equal(lauf.zeile.grund, "Postgres ist nicht lokal (nur 127.0.0.1 oder localhost)");
});

test("postgres-neustart: kommt /healthz nach der Stoerung nicht rechtzeitig zurueck, ist die Probe rot ohne Messwert", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const kontext = { aufraeumer: [], postgresUrl: process.env[POSTGRES_VARIABLE] };
  t.after(async () => {
    for (const raeume of kontext.aufraeumer.reverse()) await raeume();
  });
  const ergebnis = await postgresNeustart(kontext, OHNE_WARTEN);
  assert.equal(ergebnis.ergebnis, "rot", ergebnis.grund);
  assert.equal(ergebnis.grund, "/healthz kam nach dem Neustart nicht zurueck");
  assert.equal(ergebnis.gemessen, null);
  assert.ok(ergebnis.beleg.gekappt >= 1);
});

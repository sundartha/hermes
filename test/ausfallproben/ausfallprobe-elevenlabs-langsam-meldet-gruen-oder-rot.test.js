import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAnbieterWeiche } from "../../scripts/ausfallproben/weiche.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCHWELLE_MS = 2000;
const VERZUG_MS = 1000;
const UNTERGRENZE_MS = 900;
const OHNE_POSTGRES = `kein Postgres, uebersprungen (${POSTGRES_VARIABLE} fehlt)`;

function fuehreAus(args, zusatz = {}) {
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
          zeile: zeile ? JSON.parse(zeile) : null,
        });
      },
    );
  });
}

const postgres = () => ({ [POSTGRES_VARIABLE]: process.env[POSTGRES_VARIABLE] });

let gruenerLauf = null;
const gruen = () => (gruenerLauf ??= fuehreAus(["elevenlabs-langsam"], postgres()));

test("elevenlabs-langsam: Hermes bleibt bei fuenffach langsamem Anbieter binnen 2000 ms auf /healthz 200, Exit 0", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const lauf = await gruen();
  assert.equal(lauf.code, 0, lauf.stdout + lauf.stderr);
  assert.equal(lauf.zeile.probe, "elevenlabs-langsam");
  assert.equal(lauf.zeile.ergebnis, "gruen");
  assert.equal(lauf.zeile.schwelle, SCHWELLE_MS);
  assert.ok(lauf.zeile.gemessen >= 0 && lauf.zeile.gemessen <= SCHWELLE_MS);
  assert.ok(lauf.zeile.grund.length > 0);
});

test("elevenlabs-langsam: die Weiche hat mindestens einen Aufruf gesehen und nicht sofort beantwortet", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const { beleg } = (await gruen()).zeile;
  assert.ok(beleg.anbieterAufrufe >= 1);
  assert.equal(beleg.antwortVerzugMs, VERZUG_MS);
  assert.ok(
    beleg.langsamsteAntwortMs >= UNTERGRENZE_MS,
    `langsamste Antwort nach ${beleg.langsamsteAntwortMs} ms, erwartet mindestens ${UNTERGRENZE_MS} ms`,
  );
});

test("elevenlabs-langsam: der gestoerte Anbieter antwortet erst, wenn genau 1000 ms abgelaufen sind", async () => {
  const geplant = Promise.withResolvers();
  const weiche = await starteAnbieterWeiche({
    verzugMs: 1000,
    jetzt: () => 0,
    plane: (antworte, ms) => geplant.resolve({ ereignis: "eingeplant", antworte, ms }),
  });
  try {
    const antwort = abrufMitFrist(`${weiche.url}/v1/x`);
    const zuerst = await Promise.race([
      geplant.promise,
      antwort.then(({ status }) => ({ ereignis: `sofort mit ${status} beantwortet` })),
    ]);
    assert.equal(zuerst.ereignis, "eingeplant");
    assert.equal(zuerst.ms, 1000);
    zuerst.antworte();
    assert.equal((await antwort).status, 503);
  } finally {
    await weiche.beende();
  }
});

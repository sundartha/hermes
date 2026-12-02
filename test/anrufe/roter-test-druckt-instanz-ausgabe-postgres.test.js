import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { postgresVorhanden } from "./hermes-mit-postgres.js";

const PROBE = fileURLToPath(new URL("./roter-test-instanz-ausgabe-probe.mjs", import.meta.url));
const PROBE_FRIST_MS = 120_000;
const INSTANZ_KOPFZEILE = /^--- Ausgabe Instanz \d ---$/m;
const INSTANZEN_JE_LAUF = 2;

function probelauf(ausgang) {
  const lauf = spawnSync(process.execPath, ["--test-reporter=tap", PROBE], {
    encoding: "utf8",
    timeout: PROBE_FRIST_MS,
    env: { ...process.env, NODE_TEST_CONTEXT: undefined, PROBE_AUSGANG: ausgang },
  });
  const ausgabe = `${lauf.stdout}${lauf.stderr}`;
  return { status: lauf.status, ausgabe, port: /PROBE-PORT (\d+)/.exec(ausgabe)?.[1] };
}

test("roter Test mit Hermes auf Postgres: das Protokoll traegt die Ausgabe der schon beendeten Instanzen und den Fehler der Attrappe, nichts aus dem Test davor", (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const { status, ausgabe, port } = probelauf("rot");
  assert.equal(status, 1, ausgabe);
  const abschnitte = ausgabe.split(INSTANZ_KOPFZEILE).slice(1);
  assert.equal(abschnitte.length, INSTANZEN_JE_LAUF, ausgabe);
  assert.ok(abschnitte[1].includes(`laeuft auf http://localhost:${port}`), ausgabe);
  assert.ok(ausgabe.includes("Fehler der Attrappe:\nAnruf hauptlauf Schritt Auflegen: fetch failed"), ausgabe);
});

test("gruener Test mit Hermes auf Postgres: das Protokoll traegt weder Instanz-Ausgabe noch Fehler der Attrappe", (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const { status, ausgabe, port } = probelauf("gruen");
  assert.equal(status, 0, ausgabe);
  assert.ok(port, ausgabe);
  assert.doesNotMatch(ausgabe, INSTANZ_KOPFZEILE);
  assert.doesNotMatch(ausgabe, /Fehler der Attrappe/);
});

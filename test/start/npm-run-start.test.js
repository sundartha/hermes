import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";

import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { echteDatenbank } from "../gemeinsam/postgres-datenbank.js";
import { ausgabeSammeln, kindBeenden, startAbwarten } from "../gemeinsam/serverstart.js";
import { beende, mitNachkommen } from "../gemeinsam/skript-lauf.js";
import { BASE_ENV, ROOT, tempDataDir } from "../helpers.js";

test("npm run start, der Startbefehl bei Render, startet Hermes, und SIGTERM beendet es mit Exit-Code 0", { timeout: 120_000 }, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const npm = spawn("npm", ["run", "start"], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...pgStartUmgebung(db.adresse), DATA_DIR: tempDataDir(), npm_config_update_notifier: "false" }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const gesammelt = ausgabeSammeln(npm);

  await startAbwarten(npm, gesammelt, { name: "npm run start" });
  const prozesse = mitNachkommen(npm.pid);
  t.after(() => prozesse.forEach(beende));
  await kindBeenden(npm);

  assert.deepEqual(
    { code: npm.exitCode, signal: npm.signalCode },
    { code: 0, signal: null },
    `SIGTERM an npm muss Hermes erreichen und geordnet beenden: erwartet Code 0 ohne Signal, tatsächlich Code ${npm.exitCode}, Signal ${npm.signalCode}. Ausgabe:\n${gesammelt.ausgabe.text}`,
  );
});

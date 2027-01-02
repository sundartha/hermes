import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { haengendeAnfrage } from "../gemeinsam/haengende-anfrage.mjs";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { echteDatenbank } from "../gemeinsam/postgres-datenbank.js";
import { ausgabeSammeln, kindBeenden, startAbwarten } from "../gemeinsam/serverstart.js";
import { beende, mitNachkommen } from "../gemeinsam/skript-lauf.js";
import { BASE_ENV, ROOT, tempDataDir } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";

const GRENZE = Object.freeze({ timeout: 120_000 });

async function starteUeberNpm(t, db) {
  const npm = spawn("npm", ["run", "start"], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...pgStartUmgebung(db.adresse), DATA_DIR: tempDataDir(), npm_config_update_notifier: "false" }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const gesammelt = ausgabeSammeln(npm);
  const port = await startAbwarten(npm, gesammelt, { name: "npm run start" });
  const prozesse = mitNachkommen(npm.pid);
  t.after(() => prozesse.forEach(beende));
  const [, hermesPid] = prozesse;
  return { npm, hermesPid, gesammelt, localUrl: `http://127.0.0.1:${port}` };
}

test("npm run start, der Startbefehl bei Render, startet Hermes, und SIGTERM beendet es mit Exit-Code 0", GRENZE, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const { npm, gesammelt } = await starteUeberNpm(t, db);

  await kindBeenden(npm);

  assert.deepEqual(
    { code: npm.exitCode, signal: npm.signalCode },
    { code: 0, signal: null },
    `SIGTERM an npm muss Hermes erreichen und geordnet beenden: erwartet Code 0 ohne Signal, tatsächlich Code ${npm.exitCode}, Signal ${npm.signalCode}. Ausgabe:\n${gesammelt.ausgabe.text}`,
  );
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  test(`Bekommt Hermes ${signal} über npm und danach noch einmal direkt, beantwortet es die offene Anfrage und endet mit Exit-Code 0`, GRENZE, async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const { npm, hermesPid, gesammelt, localUrl } = await starteUeberNpm(t, db);
    const offen = haengendeAnfrage({ localUrl });
    await abrufMitFrist(`${localUrl}/healthz`);
    const ende = warteAuf(() => `Ende von npm run start nach ${signal}`, () => once(npm, "close"));

    npm.kill(signal);
    await warteBis(t, { quellen: [gesammelt.ereignisse], kind: npm, ausgabe: () => gesammelt.ausgabe.text }, () => gesammelt.ausgabe.text.includes(`[shutdown] Signal ${signal}`));
    process.kill(hermesPid, signal);
    offen.vervollstaendige();
    const anfrage = await offen.ausgang;
    const [code, toedlichesSignal] = await ende;

    assert.deepEqual(
      { anfrage, code, toedlichesSignal },
      { anfrage: "beantwortet", code: 0, toedlichesSignal: null },
      `Ein zweites ${signal} darf das Abschalten nicht abbrechen: erwartet beantwortete Anfrage und Code 0 ohne Signal, tatsächlich Anfrage ${anfrage}, Code ${code}, Signal ${toedlichesSignal}. Ausgabe:\n${gesammelt.ausgabe.text}`,
    );
  });
}

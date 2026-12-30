import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { BASE_ENV, ROOT, elFakeFuerStart } from "../helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { STDIN_FUER_ELTERNWAECHTER } from "./elternwaechter.mjs";
import { hintergrundDesKindes, uhrDesKindes } from "./kind-fragen.js";
import { kindUmgebung } from "./kind-umgebung.mjs";
import { pgStartUmgebung, verteilerUmgebung } from "./pg-start-umgebung.js";
import { ausgabeSammeln, startAbwarten } from "./serverstart.js";
import { vorspannFuerStart } from "./vorspann-fahrzeug.js";

const DEPLOY_TOKEN = "s1-zwei-prozesse-deploy-token-mindestens-32";

export function anfrage(prozess, pfad, { methode = "GET", koerper, kopfzeilen = {} } = {}) {
  const zusaetzlicheKopfzeilen = Object.fromEntries(
    Object.entries(kopfzeilen).filter(([name]) => name.toLowerCase() !== "authorization"),
  );
  return abrufMitFrist(`${prozess.localUrl}${pfad}`, {
    method: methode,
    headers: {
      ...zusaetzlicheKopfzeilen,
      Authorization: `Bearer ${DEPLOY_TOKEN}`,
      ...(koerper === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(koerper === undefined ? {} : { body: JSON.stringify(koerper) }),
  });
}

export async function beenden(prozess) {
  await prozess.stop();
  return prozess.child.exitCode;
}

const SERVER_SKRIPT = "test/helpers/server-mit-elternwaechter.mjs";

async function starteProzess(adresse, env) {
  const fahrzeug = await vorspannFuerStart(pgStartUmgebung(adresse, { HERMES_DEPLOY_TOKEN: DEPLOY_TOKEN, ...env }));
  const child = spawn(process.execPath, [SERVER_SKRIPT], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...elFakeFuerStart(fahrzeug.env), DATA_DIR: mkdtempSync(path.join(tmpdir(), "hermes-test-")) }),
    stdio: [STDIN_FUER_ELTERNWAECHTER, "pipe", "pipe", "ipc"],
  });
  const beendet = once(child, "exit");
  const gesammelt = ausgabeSammeln(child);
  const port = await startAbwarten(child, gesammelt).catch(async (fehler) => {
    await fahrzeug.close();
    throw fehler;
  });
  return {
    port,
    child,
    localUrl: `http://localhost:${port}`,
    uhr: uhrDesKindes(child, { auchMittenImZugriff: true }),
    hintergrund: hintergrundDesKindes(child),
    get stdout() {
      return gesammelt.ausgabe.text;
    },
    async stop() {
      await fahrzeug.close();
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGTERM");
      await beendet;
    },
  };
}

export async function prozessAnAdresse(t, adresse, env = {}) {
  const prozess = await starteProzess(adresse, env);
  t.after(() => prozess.stop());
  return prozess;
}

export async function zweiProzesseAnAdresse(t, adresse, env = {}) {
  const umgebung = { ...verteilerUmgebung(), ...env };
  const a = await prozessAnAdresse(t, adresse, umgebung);
  const b = await prozessAnAdresse(t, adresse, umgebung);
  return { a, b };
}

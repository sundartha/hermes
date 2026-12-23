import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { BASE_ENV, ROOT, elFakeFuerStart } from "../helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { STDIN_FUER_ELTERNWAECHTER } from "./elternwaechter.mjs";
import { uhrDesKindes } from "./kind-fragen.js";
import { kindUmgebung } from "./kind-umgebung.mjs";
import { pgStartUmgebung } from "./pg-start-umgebung.js";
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
const START_FRIST_MS = 30_000;
const STARTZEILE = /laeuft auf http:\/\/localhost:(\d+)/;

async function starteProzess(adresse, env) {
  const fahrzeug = await vorspannFuerStart(pgStartUmgebung(adresse, { HERMES_DEPLOY_TOKEN: DEPLOY_TOKEN, ...env }));
  const child = spawn(process.execPath, [SERVER_SKRIPT], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...elFakeFuerStart(fahrzeug.env), DATA_DIR: mkdtempSync(path.join(tmpdir(), "hermes-test-")) }),
    stdio: [STDIN_FUER_ELTERNWAECHTER, "pipe", "pipe", "ipc"],
  });
  const ausgabe = { text: "" };
  const beendet = once(child, "exit");
  const port = await new Promise((fertig, fehler) => {
    const frist = AbortSignal.timeout(START_FRIST_MS);
    const anhaengen = (stueck) => {
      ausgabe.text += stueck.toString();
      const treffer = STARTZEILE.exec(ausgabe.text);
      if (treffer) fertig(Number(treffer[1]));
    };
    child.stdout.on("data", anhaengen);
    child.stderr.on("data", anhaengen);
    void beendet.then(([code]) => fehler(new Error(`Server vorzeitig beendet (code ${code}). Ausgabe:\n${ausgabe.text}`)));
    frist.addEventListener("abort", () => fehler(new Error(`Server-Start Timeout. Ausgabe:\n${ausgabe.text}`)));
  }).catch(async (fehler) => {
    child.kill("SIGTERM");
    await beendet;
    await fahrzeug.close();
    throw fehler;
  });
  return {
    port,
    child,
    localUrl: `http://localhost:${port}`,
    uhr: uhrDesKindes(child),
    get stdout() {
      return ausgabe.text;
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
  const a = await prozessAnAdresse(t, adresse, env);
  const b = await prozessAnAdresse(t, adresse, env);
  return { a, b };
}

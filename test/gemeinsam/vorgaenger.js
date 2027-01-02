import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { BASE_ENV, ROOT } from "../helpers.js";
import { withoutGitVariables } from "./umgebung.mjs";
import { STDIN_FUER_ELTERNWAECHTER } from "./elternwaechter.mjs";
import { ausgabeSammeln, kindBeenden, startAbwarten } from "./serverstart.js";
import { gemeinsameUmgebung } from "./zwei-prozesse.js";

const VORGAENGER_VARIABLE = "HERMES_VORGAENGER_COMMIT";
const GIT_PUFFER_BYTES = 512 * 1024 * 1024;
const BASIS_REFS = ["upstream/master", "origin/master", "hermes/master"];
const LOCK_DATEI = "package-lock.json";
const MODULE_ORDNER = "node_modules";
const MODULE_CACHE = ".cache";
const VORSPANN = pathToFileURL(
  path.join(ROOT, "test", "gemeinsam", "vorgaenger-elternwaechter-vorspann.mjs"),
).href;
const SERVER_DATEIEN = [path.join("src", "server.ts"), path.join("src", "server.js")];

function git(...argumente) {
  return execFileSync("git", argumente, {
    cwd: ROOT,
    encoding: "utf8",
    env: withoutGitVariables(process.env),
  }).trim();
}

function ersterErfolg(versuche) {
  for (const versuch of versuche) {
    try {
      return versuch();
    } catch {
      continue;
    }
  }
  return null;
}

function commitBestimmen(festgelegt) {
  if (festgelegt) return git("rev-parse", "--verify", `${festgelegt}^{commit}`);
  const basis = ersterErfolg(BASIS_REFS.map((ref) => () => git("merge-base", "HEAD", ref)));
  if (!basis) throw new Error(`kein Ref aus ${BASIS_REFS.join(", ")}`);
  return basis === git("rev-parse", "HEAD") ? git("rev-parse", "HEAD^1") : basis;
}

function vorgaengerCommit(festgelegt) {
  try {
    return commitBestimmen(festgelegt);
  } catch (fehler) {
    throw new Error(
      `Vorgänger nicht bestimmbar, ${VORGAENGER_VARIABLE} auf einen gültigen Commit setzen: ${fehler.message}`,
      { cause: fehler },
    );
  }
}

function entpacken(commit, ziel) {
  const archiv = execFileSync("git", ["archive", "--format=tar", commit], {
    cwd: ROOT,
    env: withoutGitVariables(process.env),
    maxBuffer: GIT_PUFFER_BYTES,
  });
  execFileSync("tar", ["-x", "--exclude=.env*", "-C", ziel], {
    input: archiv,
    maxBuffer: GIT_PUFFER_BYTES,
  });
}

function serverDatei(wurzel) {
  const datei = SERVER_DATEIEN.find((pfad) => fs.existsSync(path.join(wurzel, pfad)));
  if (!datei) throw new Error(`Vorgänger ohne Startdatei, gesucht: ${SERVER_DATEIEN.join(", ")}`);
  return datei;
}

function hashVon(datei) {
  return createHash("sha256").update(fs.readFileSync(datei)).digest("hex");
}

const FEHLERAUSGABE_ZEICHEN = 2000;

const execDatei = promisify(execFile);

async function npmInstallieren(wurzel) {
  try {
    await execDatei("npm", ["ci", "--prefer-offline", "--ignore-scripts"], { cwd: wurzel });
  } catch (fehler) {
    const ausgabe = String(fehler.stderr ?? "").slice(-FEHLERAUSGABE_ZEICHEN);
    throw new Error(`npm ci im Wegwerfverzeichnis gescheitert:\n${ausgabe}`, { cause: fehler });
  }
}

async function abhaengigkeitenBereitstellen(wurzel) {
  if (hashVon(path.join(ROOT, LOCK_DATEI)) !== hashVon(path.join(wurzel, LOCK_DATEI))) {
    await npmInstallieren(wurzel);
    return;
  }
  const quelle = path.join(ROOT, MODULE_ORDNER);
  const ziel = path.join(wurzel, MODULE_ORDNER);
  fs.mkdirSync(ziel);
  for (const eintrag of fs.readdirSync(quelle)) {
    if (eintrag === MODULE_CACHE) continue;
    fs.symlinkSync(path.join(quelle, eintrag), path.join(ziel, eintrag));
  }
}

export async function vorgaengerStarten(
  t,
  { adresse, env = {}, festgelegt = process.env[VORGAENGER_VARIABLE] },
) {
  const commit = vorgaengerCommit(festgelegt);
  const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-vorgaenger-"));
  let child = null;
  t.after(async () => {
    if (child) await kindBeenden(child);
    await fs.promises.rm(wurzel, { recursive: true, force: true });
  });
  entpacken(commit, wurzel);
  await abhaengigkeitenBereitstellen(wurzel);
  const dataDir = path.join(wurzel, "daten");
  fs.mkdirSync(dataDir);
  child = spawn(process.execPath, ["--import", VORSPANN, serverDatei(wurzel)], {
    cwd: wurzel,
    env: {
      PATH: process.env.PATH,
      ...BASE_ENV,
      ...gemeinsameUmgebung(adresse, env),
      DATA_DIR: dataDir,
      NODE_V8_COVERAGE: undefined,
    },
    stdio: [STDIN_FUER_ELTERNWAECHTER, "pipe", "pipe"],
  });
  const port = await startAbwarten(child, ausgabeSammeln(child), { name: "Vorgänger" });
  return { localUrl: `http://localhost:${port}`, commit, stop: () => kindBeenden(child) };
}

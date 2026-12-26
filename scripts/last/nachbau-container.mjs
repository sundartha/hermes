import { execFile } from "node:child_process";
import { env } from "node:process";
import { setTimeout as warte } from "node:timers/promises";
import { promisify } from "node:util";

const POSTGRES_IMAGE = "postgres:16.15@sha256:a902560563d3a5661228585f53474c5065e7f273b21ffd77e555a8b5682c5690";
const CPU = "0.5";
const ABRUFE = 4;
const PAUSE_JE_ABRUF_MS = 5000;
const PROTOKOLL_ZEILEN = 20;
const AUSGABE_HOECHSTENS_BYTES = 67_108_864;
const FUER_DEN_DOCKER_CLIENT = /^(PATH|HOME|DOCKER_\w+)$/;
const KENNZEICHEN = "hermes-nachbau";
const STAND_ORDNER = "/stand";
export const WEB_ORDNER = "/nachbau-web";

const fuehreAus = promisify(execFile);

async function docker(...argumente) {
  const umgebung = Object.fromEntries(Object.entries(env).filter(([name]) => FUER_DEN_DOCKER_CLIENT.test(name)));
  try {
    return await fuehreAus("docker", argumente, { env: umgebung, maxBuffer: AUSGABE_HOECHSTENS_BYTES });
  } catch (fehler) {
    throw new Error(`docker ${argumente[0]}: ${fehler.stderr?.trim() || fehler.code}`, { cause: fehler });
  }
}

export async function pruefeDocker() {
  await docker("version");
}

async function istGeladen(image) {
  try {
    await docker("image", "inspect", image);
    return true;
  } catch {
    return false;
  }
}

async function holeImage(image) {
  if (await istGeladen(image)) return;
  for (let abruf = 1; ; abruf += 1) {
    try {
      await docker("pull", "--quiet", image);
      return;
    } catch (fehler) {
      if (abruf === ABRUFE) throw fehler;
      await warte(abruf * PAUSE_JE_ABRUF_MS);
    }
  }
}

function groesse(speicher) {
  return ["--cpus", CPU, "--memory", speicher, "--memory-swap", speicher];
}

function umgebungsArgumente(umgebung) {
  return Object.entries(umgebung).flatMap(([name, wert]) => ["--env", `${name}=${wert}`]);
}

function nurLesend(quelle, ziel) {
  return ["--mount", `type=bind,source=${quelle},target=${ziel},readonly`];
}

async function starteContainer({ name, kennung, image, optionen, umgebung, befehl }) {
  await holeImage(image);
  const allgemein = ["--detach", "--name", name, "--label", `${KENNZEICHEN}=${kennung}`, "--network", "host"];
  await docker("run", ...allgemein, ...optionen, ...umgebungsArgumente(umgebung), image, ...befehl);
}

export function containerNamen(kennung) {
  return { hermes: `${KENNZEICHEN}-${kennung}-hermes`, postgres: `${KENNZEICHEN}-${kennung}-postgres` };
}

export function startePostgres({ kennung, port }) {
  return starteContainer({
    name: containerNamen(kennung).postgres,
    kennung,
    image: POSTGRES_IMAGE,
    optionen: [...groesse("1g"), "--shm-size", "256m"],
    umgebung: { PGPORT: port, POSTGRES_HOST_AUTH_METHOD: "trust" },
    befehl: ["-c", "listen_addresses=127.0.0.1", "-c", "shared_preload_libraries=pg_stat_statements"],
  });
}

export function starteHermes({ kennung, verzeichnis, nodeVersion, webQuelle, umgebung }) {
  return starteContainer({
    name: containerNamen(kennung).hermes,
    kennung,
    image: `node:${nodeVersion}-bookworm-slim`,
    optionen: [...groesse("512m"), ...nurLesend(verzeichnis, STAND_ORDNER), ...nurLesend(webQuelle, WEB_ORDNER), "--workdir", STAND_ORDNER],
    umgebung,
    befehl: ["npm", "run", "start"],
  });
}

export async function letzteZeilen(name) {
  const { stdout, stderr } = await docker("logs", "--tail", String(PROTOKOLL_ZEILEN), name);
  return `${stdout}${stderr}`.trim();
}

export async function entferneContainer(kennung) {
  const { stdout } = await docker("ps", "--all", "--quiet", "--filter", `label=${KENNZEICHEN}=${kennung}`);
  const kennungen = stdout.split("\n").filter(Boolean);
  if (kennungen.length > 0) await docker("rm", "--force", "--volumes", ...kennungen);
}

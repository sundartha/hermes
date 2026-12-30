import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { env } from "node:process";
import { setTimeout as warte } from "node:timers/promises";

import { UNVERAENDERLICHER_ORDNER } from "./arten.mjs";
import { fuehreBefehlAus } from "./befehl.mjs";

const POSTGRES_IMAGE = "postgres:16.15@sha256:a902560563d3a5661228585f53474c5065e7f273b21ffd77e555a8b5682c5690";
const NGINX_IMAGE = "nginx:1.30.9@sha256:3365b0811db5367912f2591c660ec6b4ec3795f3a9e02f675104d1bd25bbb652";
const NGINX_VERBINDUNGEN = 60_000;
const NGINX_OFFENE_DATEIEN = 65_536;
const ABRUFE = 4;
const PAUSE_JE_ABRUF_MS = 5000;
export const PROTOKOLL_ZEILEN = 20;
const FUER_DEN_DOCKER_CLIENT = /^(PATH|HOME|DOCKER_\w+)$/;
const UNBERUEHRT_VON_STRG_C = Object.freeze({ detached: true });
const KENNZEICHEN = "hermes-nachbau";
const STAND_ORDNER = "/stand";
export const ZWISCHENSPEICHER_KOPF = "X-Zwischenspeicher";
export const WEB_ORDNER = "/nachbau-web";
const CGROUP_WURZEL = "/sys/fs/cgroup";
const CGROUP_PFAD = /^0::(.+)$/m;
const HAT_LEBENDE_PROZESSE = /^populated 1$/m;
const PROZESS_ODER_CGROUP_WEG = new Set(["ENOENT", "ESRCH", "ENODEV"]);

function docker(argumente, { signal, eingabe = "ignore", ziel = "pipe" } = {}) {
  const umgebung = Object.fromEntries(Object.entries(env).filter(([name]) => FUER_DEN_DOCKER_CLIENT.test(name)));
  return fuehreBefehlAus("docker", argumente, { env: umgebung, signal, ...UNBERUEHRT_VON_STRG_C, stdio: [eingabe, ziel, "pipe"] });
}

export async function pruefeDocker({ signal }) {
  try {
    await docker(["version"], { signal });
  } catch (fehler) {
    throw new Error(`Docker fehlt oder antwortet nicht (${fehler.message})`, { cause: fehler });
  }
}

async function istGeladen(image, signal) {
  try {
    await docker(["image", "inspect", image], { signal });
    return true;
  } catch {
    return false;
  }
}

async function holeImage(image, signal) {
  if (await istGeladen(image, signal)) return;
  for (let abruf = 1; ; abruf += 1) {
    try {
      await docker(["pull", "--quiet", image], { signal });
      return;
    } catch (fehler) {
      if (abruf === ABRUFE || signal.aborted) throw fehler;
      await warte(abruf * PAUSE_JE_ABRUF_MS, undefined, { signal });
    }
  }
}

function grenzen({ cpu, speicherMb }, ohneCpuGrenze) {
  const speicher = `${speicherMb}m`;
  return [...(ohneCpuGrenze ? [] : ["--cpus", String(cpu)]), "--memory", speicher, "--memory-swap", speicher];
}

function umgebungsArgumente(umgebung) {
  return Object.entries(umgebung).flatMap(([name, wert]) => ["--env", `${name}=${wert}`]);
}

function nurLesend(quelle, ziel) {
  return ["--mount", `type=bind,source=${quelle},target=${ziel},readonly`];
}

async function starteContainer({ name, kennung, image, optionen, umgebung, befehl, signal }) {
  await holeImage(image, signal);
  signal.throwIfAborted();
  const allgemein = ["--detach", "--name", name, "--label", `${KENNZEICHEN}=${kennung}`, "--network", "host"];
  await docker(["run", ...allgemein, ...optionen, ...umgebungsArgumente(umgebung), image, ...befehl]);
}

export const serverName = (kennung, nummer) => `${KENNZEICHEN}-${kennung}-hermes${nummer === 1 ? "" : `-${nummer}`}`;
export const verteilerName = (kennung) => `${KENNZEICHEN}-${kennung}-verteiler`;

export function containerNamen(kennung) {
  return { hermes: serverName(kennung, 1), postgres: `${KENNZEICHEN}-${kennung}-postgres` };
}

export function startePostgres({ kennung, port, groesse, ohneCpuGrenze, signal }) {
  return starteContainer({
    name: containerNamen(kennung).postgres,
    kennung,
    image: POSTGRES_IMAGE,
    optionen: [...grenzen(groesse, ohneCpuGrenze), "--shm-size", "256m"],
    umgebung: { PGPORT: port, POSTGRES_HOST_AUTH_METHOD: "trust" },
    befehl: ["-c", "listen_addresses=127.0.0.1", "-c", "shared_preload_libraries=pg_stat_statements"],
    signal,
  });
}

export function starteHermes({ kennung, name, verzeichnis, nodeVersion, webQuelle, umgebung, groesse, ohneCpuGrenze, signal }) {
  return starteContainer({
    name,
    kennung,
    image: `node:${nodeVersion}-bookworm-slim`,
    optionen: [...grenzen(groesse, ohneCpuGrenze), ...nurLesend(verzeichnis, STAND_ORDNER), ...nurLesend(webQuelle, WEB_ORDNER), "--workdir", STAND_ORDNER],
    umgebung,
    befehl: ["npm", "run", "start"],
    signal,
  });
}

function verteilerKonfiguration(port, serverPorts) {
  return `user nginx;
worker_processes 1;
worker_rlimit_nofile ${NGINX_OFFENE_DATEIEN};
error_log /dev/stderr notice;
events { worker_connections ${NGINX_VERBINDUNGEN}; }
http {
  access_log off;
  client_max_body_size 0;
  proxy_cache_path /var/cache/nginx/website keys_zone=website:1m inactive=2h;
  upstream hermes {
${serverPorts.map((serverPort) => `    server 127.0.0.1:${serverPort} max_fails=0;`).join("\n")}
    keepalive 256;
    keepalive_timeout 1s;
  }
  server {
    listen 127.0.0.1:${port};
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Connection "";
    proxy_redirect off;
    proxy_next_upstream off;
    proxy_connect_timeout 75s;
    proxy_send_timeout 120s;
    proxy_read_timeout 120s;
    proxy_buffer_size 32k;
    proxy_buffers 8 32k;
    proxy_max_temp_file_size 0;
    location / {
      proxy_pass http://hermes;
    }
    location ${UNVERAENDERLICHER_ORDNER} {
      proxy_pass http://hermes;
      proxy_cache website;
      add_header ${ZWISCHENSPEICHER_KOPF} $upstream_cache_status;
    }
  }
}
`;
}

export function starteVerteiler({ kennung, port, serverPorts, signal }) {
  return starteContainer({
    name: verteilerName(kennung),
    kennung,
    image: NGINX_IMAGE,
    optionen: ["--ulimit", `nofile=${NGINX_OFFENE_DATEIEN}:${NGINX_OFFENE_DATEIEN}`],
    umgebung: { KONFIGURATION: verteilerKonfiguration(port, serverPorts) },
    befehl: ["sh", "-c", `printf %s "$KONFIGURATION" > /etc/nginx/nginx.conf && exec nginx -g "daemon off;"`],
    signal,
  });
}

export async function spieleAbbildEin({ container, datenbank, abbild, signal }) {
  const ziel = ["--username", "postgres", "--dbname", datenbank];
  const datei = await open(abbild);
  try {
    await docker(["exec", "--interactive", container, "pg_restore", ...ziel, "--no-owner", `--role=${datenbank}`, "--exit-on-error"], { signal, eingabe: datei.fd });
  } finally {
    await datei.close();
  }
  await docker(["exec", container, "psql", ...ziel, "--command", "VACUUM ANALYZE"], { signal });
}

export async function schreibeAbbild({ container, datenbank, abbild, signal }) {
  const datei = await open(abbild, "wx");
  try {
    await docker(["exec", container, "pg_dump", "--username", "postgres", "--format", "custom", datenbank], { signal, ziel: datei.fd });
  } finally {
    await datei.close();
  }
}

export function weiseContainernKerneZu(container, { kerne, signal }) {
  return docker(["update", "--cpuset-cpus", kerne, ...container], { signal });
}

export async function cgroupVon(container) {
  const { stdout } = await docker(["inspect", "--format", "{{.State.Pid}}", container]);
  const zuordnung = await readFile(`/proc/${stdout.trim()}/cgroup`, "utf8");
  return join(CGROUP_WURZEL, CGROUP_PFAD.exec(zuordnung)[1]);
}

async function hatLebendeProzesse(container) {
  try {
    return HAT_LEBENDE_PROZESSE.test(await readFile(join(await cgroupVon(container), "cgroup.events"), "utf8"));
  } catch (fehler) {
    if (PROZESS_ODER_CGROUP_WEG.has(fehler.code)) return false;
    throw fehler;
  }
}

function letzteZeilen(text) {
  const zeilen = text.trimEnd().split("\n");
  return zeilen.slice(-PROTOKOLL_ZEILEN).join("\n");
}

export function containerTeil(name, container) {
  return {
    name,
    laeuft: () => hatLebendeProzesse(container),
    async protokoll() {
      const { stdout, stderr } = await docker(["logs", container]);
      return [stdout, stderr].map(letzteZeilen).join("\n").trim();
    },
  };
}

export async function entferneContainer(kennung) {
  const { stdout } = await docker(["ps", "--all", "--quiet", "--filter", `label=${KENNZEICHEN}=${kennung}`]);
  const kennungen = stdout.split("\n").filter(Boolean);
  if (kennungen.length > 0) await docker(["rm", "--force", "--volumes", ...kennungen]);
}

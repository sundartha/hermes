import { execFile, spawn } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { platform } from "node:process";
import { setTimeout as warte } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

import { mitVerbindung } from "../../test/gemeinsam/echtes-postgres.js";
import { ERSATZ_WERTE_LASTLAUF, waehleArt } from "./arten.mjs";
import { laufeMitDateien } from "./lauf.mjs";
import { containerNamen, entferneContainer, letzteZeilen, pruefeDocker, starteHermes, startePostgres, WEB_ORDNER } from "./nachbau-container.mjs";
import { ERSATZ_ZUGANG, ersatzEinstellungen, hermesEinstellungen } from "./nachbau-einstellungen.mjs";
import { baueKonfiguration, stelleErsatzEin } from "./staging.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const WEB_QUELLE = fileURLToPath(new URL("./nachbau-web", import.meta.url));
const CGROUP_V2 = "/sys/fs/cgroup/cgroup.controllers";
const ERSTER_PORT = 20_000;
const LETZTER_PORT = 32_000;
const PORT_BELEGT = "EADDRINUSE";
const KENNUNG_BYTES = 6;
const POSTGRES_FRIST_MS = 60_000;
const HERMES_FRIST_MS = 120_000;
const ABFRAGE_FRIST_MS = 5000;
const TAKT_MS = 500;
const MS_JE_SEKUNDE = 1000;
const EXIT_ROT = 1;
const ARGUMENTE_AB = 2;
const JSON_EINRUECKUNG = 2;
const ERSATZ_LAUSCHT = /^\[ersatz\] lauscht auf (\d+)\r?\n/m;
const DATENBANK = "hermes";
const ANRUFE_SQL = "SELECT count(*)::int AS zahl FROM call";

const fuehreAus = promisify(execFile);

async function pruefeRechner() {
  if (platform !== "linux" || !existsSync(CGROUP_V2)) throw new Error("Der Nachbau läuft nur unter Linux mit Docker und cgroup v2");
  await pruefeDocker();
}

async function leseStand(verzeichnis) {
  const { stdout } = await fuehreAus("git", ["-C", verzeichnis, "rev-parse", "HEAD"]);
  const nodeVersion = await readFile(join(verzeichnis, ".nvmrc"), "utf8");
  return { commit: stdout.trim(), nodeVersion: nodeVersion.trim() };
}

async function belegeFreienPort() {
  for (;;) {
    const server = createServer().listen(randomInt(ERSTER_PORT, LETZTER_PORT));
    try {
      await once(server, "listening");
      return server;
    } catch (fehler) {
      if (fehler.code !== PORT_BELEGT) throw fehler;
    }
  }
}

async function zweiFreiePorts() {
  const belegt = [await belegeFreienPort(), await belegeFreienPort()];
  const ports = belegt.map((server) => server.address().port);
  await Promise.all(belegt.map((server) => once(server.close(), "close")));
  return ports;
}

async function warteBisBereit({ teil, container, fristMs, pruefe }) {
  const frist = Date.now() + fristMs;
  for (;;) {
    try {
      return await pruefe();
    } catch (fehler) {
      if (Date.now() > frist) {
        throw new Error(`${teil} ist nach ${fristMs / MS_JE_SEKUNDE} s nicht bereit (${fehler.message}). Letzte Protokollzeilen:\n${await letzteZeilen(container)}`, { cause: fehler });
      }
    }
    await warte(TAKT_MS);
  }
}

function legeDatenbankAn(postgres) {
  return mitVerbindung(postgres, async (verwaltung) => {
    await verwaltung.query(`CREATE ROLE ${DATENBANK} LOGIN NOSUPERUSER NOBYPASSRLS`);
    await verwaltung.query(`CREATE DATABASE ${DATENBANK} OWNER ${DATENBANK}`);
  });
}

async function hole(adresse) {
  const antwort = await fetch(adresse, { signal: AbortSignal.timeout(ABFRAGE_FRIST_MS) });
  const text = await antwort.text();
  if (!antwort.ok) throw new Error(`${adresse} antwortet mit HTTP ${antwort.status}`);
  return text;
}

function starteErsatz(hermes) {
  return spawn(process.execPath, [join(WURZEL, "scripts/ersatz/server.mjs")], {
    cwd: WURZEL,
    env: ersatzEinstellungen({ hermes }),
    stdio: ["ignore", "pipe", "inherit"],
  });
}

function adresseVomErsatz(prozess) {
  return new Promise((fertig, fehler) => {
    let ausgabe = "";
    prozess.stdout.setEncoding("utf8").on("data", (teil) => {
      ausgabe += teil;
      const port = ERSATZ_LAUSCHT.exec(ausgabe)?.[1];
      if (port === undefined) return;
      prozess.stdout.removeAllListeners("data").resume();
      fertig(`http://127.0.0.1:${port}`);
    });
    prozess.once("error", fehler);
    prozess.once("close", (code) => fehler(new Error(`Der Ersatz-Server endete beim Start mit ${code}`)));
  });
}

async function beendeProzess(prozess) {
  if (prozess === undefined || prozess.exitCode !== null || prozess.signalCode !== null) return;
  const ende = once(prozess, "close");
  prozess.kill();
  await ende;
}

export async function baueAb({ kennung, ersatzProzess }) {
  try {
    await entferneContainer(kennung);
  } finally {
    await beendeProzess(ersatzProzess);
  }
}

async function starteDatenbank({ kennung, container }, port) {
  const postgres = `postgres://postgres@127.0.0.1:${port}/postgres`;
  await startePostgres({ kennung, port });
  await warteBisBereit({ teil: "Postgres", container: container.postgres, fristMs: POSTGRES_FRIST_MS, pruefe: () => mitVerbindung(postgres, () => undefined) });
  await legeDatenbankAn(postgres);
}

async function starteStand({ kennung, container, hermes, ersatz, commit }, { verzeichnis, nodeVersion, postgresPort }) {
  const telnyxSchluessel = (await hole(`${ersatz}/ersatz/telnyx-schluessel`)).trim();
  const datenbank = `postgres://${DATENBANK}@127.0.0.1:${postgresPort}/${DATENBANK}`;
  const umgebung = hermesEinstellungen({ hermes, ersatz, telnyxSchluessel, datenbank, commit, webOrdner: WEB_ORDNER });
  await starteHermes({ kennung, verzeichnis, nodeVersion, webQuelle: WEB_QUELLE, umgebung });
  await warteBisBereit({ teil: "Hermes", container: container.hermes, fristMs: HERMES_FRIST_MS, pruefe: () => hole(`${hermes}/healthz`) });
}

export async function starteAufbau({ verzeichnis }) {
  await pruefeRechner();
  const stand = resolve(verzeichnis);
  const { commit, nodeVersion } = await leseStand(stand);
  const [hermesPort, postgresPort] = await zweiFreiePorts();
  const kennung = randomBytes(KENNUNG_BYTES).toString("hex");
  const grundlage = {
    kennung,
    commit,
    container: containerNamen(kennung),
    hermes: `http://127.0.0.1:${hermesPort}`,
    ersatzZugang: ERSATZ_ZUGANG,
    datenbank: `postgres://postgres@127.0.0.1:${postgresPort}/${DATENBANK}`,
  };
  let ersatzProzess;
  try {
    await starteDatenbank(grundlage, postgresPort);
    ersatzProzess = starteErsatz(grundlage.hermes);
    const aufbau = { ...grundlage, ersatzProzess, ersatz: await adresseVomErsatz(ersatzProzess) };
    await starteStand(aufbau, { verzeichnis: stand, nodeVersion, postgresPort });
    return aufbau;
  } catch (fehler) {
    await baueAb({ kennung, ersatzProzess }).catch((beimAbbau) => console.error(`Abbau des Nachbaus gescheitert: ${beimAbbau.message}`));
    throw fehler;
  }
}

async function zaehleAnrufe({ datenbank }) {
  const { rows } = await mitVerbindung(datenbank, (verwaltung) => verwaltung.query(ANRUFE_SQL));
  return rows[0].zahl;
}

export async function messeLast(aufbau, { art, k6Befehl = ["k6"] }) {
  const { hermes, ersatz, ersatzZugang, commit } = aufbau;
  const konfiguration = baueKonfiguration({ basis: hermes, werte: { ersatzZugang }, art: waehleArt(art), ersatz });
  await stelleErsatzEin({ abfrage: fetch, ersatz, zugang: ersatzZugang, werte: ERSATZ_WERTE_LASTLAUF });
  const anrufeVorher = await zaehleAnrufe(aufbau);
  const beginn = Date.now();
  const ergebnis = await laufeMitDateien(k6Befehl, { ...konfiguration, aufrufkennung: String(beginn) });
  const dauerS = (Date.now() - beginn) / MS_JE_SEKUNDE;
  return { ...ergebnis, commit, anrufe: (await zaehleAnrufe(aufbau)) - anrufeVorher, dauerS };
}

function leseArgumente(argumente) {
  const text = { type: "string" };
  const { values, positionals } = parseArgs({ args: argumente, options: { verzeichnis: text, art: text, ergebnis: text }, allowPositionals: true });
  for (const name of ["verzeichnis", "art", "ergebnis"]) {
    if (!values[name]) throw new Error(`--${name} fehlt. Aufruf: nachbau.mjs --verzeichnis <Stand> --art vergleich --ergebnis <Datei> [-- <k6-Befehl>]`);
  }
  return { ...values, art: waehleArt(values.art), k6Befehl: positionals.length > 0 ? positionals : undefined };
}

async function main(argumente) {
  const { verzeichnis, art, ergebnis, k6Befehl } = leseArgumente(argumente);
  const aufbau = await starteAufbau({ verzeichnis });
  try {
    await writeFile(ergebnis, `${JSON.stringify(await messeLast(aufbau, { art, k6Befehl }), null, JSON_EINRUECKUNG)}\n`);
  } finally {
    await baueAb(aufbau);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(ARGUMENTE_AB)).then(
    () => process.exit(0),
    (fehler) => {
      console.error(fehler.message);
      process.exit(EXIT_ROT);
    },
  );
}

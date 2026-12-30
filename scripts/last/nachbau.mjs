import { execFile } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { once } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { constants } from "node:os";
import { join, resolve } from "node:path";
import { platform } from "node:process";
import { setTimeout as warte } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

import { mitVerbindung } from "../../test/gemeinsam/echtes-postgres.js";
import { gibSystemLeser } from "../../test/gemeinsam/system-leser.js";
import { anrufProfil, ART_ANSTURM, ART_STRESS, ersatzWerte, waehleArt, wechselPlan } from "./arten.mjs";
import { laufeMitDateien } from "./lauf.mjs";
import { containerNamen, containerTeil, entferneContainer, pruefeDocker, schreibeAbbild, serverName, spieleAbbildEin, starteHermes, startePostgres, starteVerteiler, verteilerName, WEB_ORDNER, weiseContainernKerneZu } from "./nachbau-container.mjs";
import { ERSATZ_ZUGANG, hermesEinstellungen } from "./nachbau-einstellungen.mjs";
import { starteErsatz } from "./nachbau-ersatz.mjs";
import { ERWEITERUNG_SQL, messeAnsturmWaehrend, messeWaehrend } from "./nachbau-messung.mjs";
import { baueKonfiguration, stelleErsatzEin } from "./staging.mjs";

const WEB_QUELLE = fileURLToPath(new URL("./nachbau-web", import.meta.url));
const CGROUP_V2 = "/sys/fs/cgroup/cgroup.controllers";
const ERSTER_PORT = 20_000;
const LETZTER_PORT = 32_000;
const PORTS_JE_AUFBAU = 20;
const PORTS_OHNE_SERVER = 3;
export const HOECHSTENS_SERVER = PORTS_JE_AUFBAU - PORTS_OHNE_SERVER;
export const STANDARD_GROESSE = Object.freeze({
  server: Object.freeze({ anzahl: 1, cpu: 0.5, speicherMb: 512 }),
  datenbank: Object.freeze({ cpu: 0.5, speicherMb: 1024 }),
});
const PORT_BELEGT = "EADDRINUSE";
const KENNUNG_BYTES = 6;
const POSTGRES_FRIST_MS = 60_000;
const HERMES_FRIST_MS = 120_000;
const ERSATZ_FRIST_MS = 30_000;
const VERTEILER_FRIST_MS = 30_000;
const ABFRAGE_FRIST_MS = 5000;
const TAKT_MS = 500;
const ABGLEICH_RUHE_MS = 10_000;
export const STARTABGLEICH_FRIST_S = 900;
const MS_JE_SEKUNDE = 1000;
const EXIT_ROT = 1;
const EXIT_SIGNAL_AB = 128;
const ABBRUCH_SIGNALE = ["SIGINT", "SIGTERM"];
const ARGUMENTE_AB = 2;
const JSON_EINRUECKUNG = 2;
const DATENBANK = "hermes";
const RECHNER = "http://127.0.0.1";
const ABZUGLEICHEN_SQL = "SELECT count(*)::int AS nummern FROM number WHERE status = 'active' AND provider_agent_phone_number_id IS NOT NULL";
const SCHREIBT_AN_NUMMERN_SQL = "SELECT count(*)::int AS schreibend FROM pg_locks WHERE relation = 'number'::regclass AND mode = 'RowExclusiveLock'";

const fuehreAus = promisify(execFile);

async function pruefeRechner(signal) {
  if (platform !== "linux" || !existsSync(CGROUP_V2)) throw new Error("Der Nachbau läuft nur unter Linux mit Docker und cgroup v2");
  await pruefeDocker({ signal });
}

async function leseStand(verzeichnis) {
  const { stdout } = await fuehreAus("git", ["-C", verzeichnis, "rev-parse", "HEAD"]).catch((fehler) => {
    throw new Error(`${verzeichnis} ist kein Git-Stand (${fehler.stderr?.trim() || fehler.message})`, { cause: fehler });
  });
  const nodeVersion = await readFile(join(verzeichnis, ".nvmrc"), "utf8").catch((fehler) => {
    throw new Error(`In ${verzeichnis} lässt sich .nvmrc nicht lesen (${fehler.message})`, { cause: fehler });
  });
  return { commit: stdout.trim(), nodeVersion: nodeVersion.trim() };
}

async function belegePort(port) {
  const server = createServer().unref().listen(port);
  try {
    await once(server, "listening");
    return server;
  } catch (fehler) {
    if (fehler.code !== PORT_BELEGT) throw fehler;
    return undefined;
  }
}

async function istFrei(port) {
  const server = await belegePort(port);
  if (server) await once(server.close(), "close");
  return server !== undefined;
}

async function alleFrei(ports) {
  for (const port of ports) if (!(await istFrei(port))) return false;
  return true;
}

async function sperrePorts(anzahlServer) {
  for (;;) {
    const block = ERSTER_PORT + PORTS_JE_AUFBAU * randomInt((LETZTER_PORT - ERSTER_PORT) / PORTS_JE_AUFBAU);
    const [sperrPort, postgresPort, verteilerPort, ...weitere] = Array.from({ length: PORTS_JE_AUFBAU }, (_leer, stelle) => block + stelle);
    const serverPorts = weitere.slice(0, anzahlServer);
    const portSperre = await belegePort(sperrPort);
    if (!portSperre) continue;
    if (await alleFrei([postgresPort, verteilerPort, ...serverPorts])) return { portSperre, postgresPort, verteilerPort, serverPorts };
    portSperre.close();
  }
}

async function meldung(teil, was) {
  return `${teil.name} ${was}.\nLetzte Protokollzeilen:\n${await teil.protokoll()}`;
}

async function warteBisBereit(teil, { fristMs, pruefe, signal }) {
  const frist = Date.now() + fristMs;
  for (;;) {
    signal.throwIfAborted();
    if (!(await teil.laeuft())) throw new Error(await meldung(teil, "ist beim Start ausgefallen"));
    try {
      return await pruefe();
    } catch (fehler) {
      if (Date.now() > frist) throw new Error(await meldung(teil, `ist nach ${fristMs / MS_JE_SEKUNDE} s nicht bereit (${fehler.message})`), { cause: fehler });
    }
    await warte(TAKT_MS, undefined, { signal });
  }
}

async function starteContainerTeil(teil, starte, bereit) {
  try {
    await starte();
  } catch (fehler) {
    throw new Error(`${teil.name} startet nicht (${fehler.message})`, { cause: fehler });
  }
  await warteBisBereit(teil, bereit);
}

export async function pruefeObAllesLaeuft(teile) {
  for (const teil of teile) {
    if (!(await teil.laeuft())) throw new Error(await meldung(teil, "ist während der Last ausgefallen"));
  }
}

export async function leseZeile(datenbank, sql) {
  const { rows } = await mitVerbindung(datenbank, (verbindung) => verbindung.query(sql));
  return rows[0];
}

function legeDatenbankAn(postgres) {
  return mitVerbindung(postgres, async (verwaltung) => {
    await verwaltung.query(`CREATE ROLE ${DATENBANK} LOGIN NOSUPERUSER NOBYPASSRLS`);
    await gibSystemLeser(verwaltung, DATENBANK);
    await verwaltung.query(`CREATE DATABASE ${DATENBANK} OWNER ${DATENBANK}`);
    await verwaltung.query(ERWEITERUNG_SQL);
  });
}

async function uebernimmAbbild(container, { abbild, signal }) {
  try {
    await spieleAbbildEin({ container, datenbank: DATENBANK, abbild, signal });
  } catch (fehler) {
    throw new Error(`Das Datenbank-Abbild ${abbild} lässt sich nicht einspielen (${fehler.message})`, { cause: fehler });
  }
}

export async function legeAbbildAb({ container }, { abbild, signal }) {
  try {
    await schreibeAbbild({ container: container.postgres, datenbank: DATENBANK, abbild, signal });
  } catch (fehler) {
    throw new Error(`Die Datenbank lässt sich nicht als Abbild ablegen (${fehler.message})`, { cause: fehler });
  }
}

export async function rufeAb(adresse, signal) {
  const antwort = await fetch(adresse, { signal: AbortSignal.any([signal, AbortSignal.timeout(ABFRAGE_FRIST_MS)]) });
  const text = await antwort.text();
  if (!antwort.ok) throw new Error(`${adresse} antwortet mit HTTP ${antwort.status}`);
  return { kopf: antwort.headers, text };
}

export async function hole(adresse, signal) {
  const { text } = await rufeAb(adresse, signal);
  return text;
}

export async function baueAb({ kennung, ersatzServer, portSperre }) {
  try {
    await entferneContainer(kennung);
  } finally {
    await ersatzServer?.beende();
    portSperre.close();
  }
}

async function baueNachFehlerAb(aufbau) {
  await baueAb(aufbau).catch((fehler) => console.error(`Abbau des Nachbaus gescheitert: ${fehler.message}`));
}

async function starteDatenbank({ kennung, container }, { port, groesse, abbild, ohneCpuGrenze, signal }) {
  const postgres = `postgres://postgres@127.0.0.1:${port}/postgres`;
  const teil = containerTeil("Postgres", container.postgres);
  await starteContainerTeil(teil, () => startePostgres({ kennung, port, groesse, ohneCpuGrenze, signal }), {
    fristMs: POSTGRES_FRIST_MS,
    pruefe: () => mitVerbindung(postgres, () => undefined),
    signal,
  });
  await legeDatenbankAn(postgres);
  if (abbild !== undefined) await uebernimmAbbild(container.postgres, { abbild, signal });
  return teil;
}

async function pruefeAbgleichFertig({ ersatz, datenbank }, signal) {
  const { nummern } = await leseZeile(datenbank, ABZUGLEICHEN_SQL);
  let bisher;
  let ruhigSeit;
  return async () => {
    const { nummernabfragen } = JSON.parse(await hole(`${ersatz}/status`, signal));
    const { schreibend } = await leseZeile(datenbank, SCHREIBT_AN_NUMMERN_SQL);
    if (nummernabfragen !== bisher || schreibend > 0) {
      bisher = nummernabfragen;
      ruhigSeit = Date.now();
    }
    const nichtBegonnen = nummern > 0 && nummernabfragen === 0;
    if (nichtBegonnen || Date.now() - ruhigSeit < ABGLEICH_RUHE_MS) {
      throw new Error(`der Abgleich der Nummern ist nicht fertig: ${nummernabfragen} Abfragen bei ${nummern} registrierten Nummern, ${schreibend} laufende Schreibvorgänge`);
    }
  };
}

async function starteServer({ kennung, commit, datenbankAlsHermes, hermes, ersatz }, { nummer, port, telnyxSchluessel }, angaben) {
  const { verzeichnis, webQuelle, nodeVersion, groesse, verteiler, ohneCpuGrenze, mailversand, bremsenWieProduktion, servermeldungen, signal } = angaben;
  const { anzahl, ...grenzen } = groesse.server;
  const name = serverName(kennung, nummer);
  const teil = containerTeil(anzahl === 1 ? "Hermes" : `Hermes ${nummer}`, name);
  const verbund = verteiler ? { anzahl, nummer } : undefined;
  const umgebung = hermesEinstellungen({ hermes, port, ersatz, telnyxSchluessel, datenbank: datenbankAlsHermes, commit, webOrdner: WEB_ORDNER, mailversand, bremsenWieProduktion, verbund, meldungenAn: servermeldungen?.url });
  await starteContainerTeil(teil, () => starteHermes({ kennung, name, verzeichnis, nodeVersion, webQuelle, umgebung, groesse: grenzen, ohneCpuGrenze, signal }), {
    fristMs: HERMES_FRIST_MS,
    pruefe: () => hole(`${RECHNER}:${port}/healthz`, signal),
    signal,
  });
  return teil;
}

async function starteStand(grundlage, { serverPorts, startabgleichFristS, ...angaben }) {
  const { ersatz, datenbank } = grundlage;
  const { signal } = angaben;
  const telnyxSchluessel = (await hole(`${ersatz}/ersatz/telnyx-schluessel`, signal)).trim();
  const abgleich = startabgleichFristS && { fristMs: startabgleichFristS * MS_JE_SEKUNDE, pruefe: await pruefeAbgleichFertig({ ersatz, datenbank }, signal), signal };
  const teile = [];
  for (const [stelle, port] of serverPorts.entries()) teile.push(await starteServer(grundlage, { nummer: stelle + 1, port, telnyxSchluessel }, angaben));
  if (abgleich) await warteBisBereit(teile[0], abgleich);
  return teile;
}

async function starteVerteilerTeil({ kennung, hermes }, { verteiler, serverPorts, signal }) {
  if (!verteiler) return [];
  const { port } = new URL(hermes);
  const teil = containerTeil("Verteiler", verteilerName(kennung));
  await starteContainerTeil(teil, () => starteVerteiler({ kennung, port, serverPorts, signal }), {
    fristMs: VERTEILER_FRIST_MS,
    pruefe: () => hole(`${hermes}/healthz`, signal),
    signal,
  });
  return [teil];
}

export async function starteAufbau({ verzeichnis, webQuelle = WEB_QUELLE, groesse = STANDARD_GROESSE, verteiler = false, abbild, ohneCpuGrenze = false, mailversand = false, bremsenWieProduktion = false, servermeldungen, ersatzKerne, startabgleichFristS, signal = new AbortController().signal }) {
  await pruefeRechner(signal);
  const stand = resolve(verzeichnis);
  const { commit, nodeVersion } = await leseStand(stand);
  const { portSperre, postgresPort, verteilerPort, serverPorts } = await sperrePorts(groesse.server.anzahl);
  const kennung = randomBytes(KENNUNG_BYTES).toString("hex");
  const grundlage = {
    kennung,
    portSperre,
    commit,
    groesse,
    servermeldungen,
    container: containerNamen(kennung),
    hermes: `${RECHNER}:${verteiler ? verteilerPort : serverPorts[0]}`,
    ersatzZugang: ERSATZ_ZUGANG,
    datenbank: `postgres://postgres@127.0.0.1:${postgresPort}/${DATENBANK}`,
    datenbankAlsHermes: `postgres://${DATENBANK}@127.0.0.1:${postgresPort}/${DATENBANK}`,
  };
  let ersatzServer;
  try {
    const postgresTeil = await starteDatenbank(grundlage, { port: postgresPort, groesse: groesse.datenbank, abbild, ohneCpuGrenze, signal });
    ersatzServer = starteErsatz({ hermes: grundlage.hermes, kerne: ersatzKerne });
    const ersatz = await warteBisBereit(ersatzServer, { fristMs: ERSATZ_FRIST_MS, pruefe: ersatzServer.adresse, signal });
    const angaben = { verzeichnis: stand, webQuelle, nodeVersion, groesse, verteiler, serverPorts, ohneCpuGrenze, mailversand, bremsenWieProduktion, servermeldungen, startabgleichFristS, signal };
    const hermesTeile = await starteStand({ ...grundlage, ersatz }, angaben);
    const verteilerTeile = await starteVerteilerTeil(grundlage, angaben);
    return { ...grundlage, ersatz, ersatzServer, teile: [postgresTeil, ersatzServer, ...hermesTeile, ...verteilerTeile] };
  } catch (fehler) {
    await baueNachFehlerAb({ kennung, ersatzServer, portSperre });
    throw fehler;
  }
}

export async function mitAufbau(angaben, arbeit) {
  const aufbau = await starteAufbau(angaben);
  let ergebnis;
  try {
    ergebnis = await arbeit(aufbau);
  } catch (fehler) {
    await baueNachFehlerAb(aufbau);
    throw fehler;
  }
  await baueAb(aufbau);
  angaben.signal.throwIfAborted();
  return ergebnis;
}

function waehleNachbauArt(art) {
  const name = waehleArt(art);
  const { grenzen, aufraeumen } = anrufProfil(name);
  if (name === ART_STRESS || wechselPlan(name) !== undefined || grenzen || aufraeumen) {
    throw new Error(`Die Art ${name} kann nur der Staging-Lastlauf fahren, nicht der Nachbau`);
  }
  return name;
}

async function weiseKerneZu({ container, ersatzServer }, zuweisung) {
  await weiseContainernKerneZu(Object.values(container), zuweisung);
  await ersatzServer.weiseKerneZu(zuweisung);
}

export async function messeLast(aufbau, { art, k6Befehl = ["k6"], kerne, bestandskunden, kaeufer, website, signal = new AbortController().signal }) {
  const { hermes, ersatz, ersatzZugang, commit, teile } = aufbau;
  const gefahren = kaeufer === undefined ? waehleNachbauArt(art) : ART_ANSTURM;
  const konfiguration = baueKonfiguration({ basis: hermes, werte: { ersatzZugang }, art: gefahren, ersatz });
  await stelleErsatzEin({ abfrage: fetch, ersatz, zugang: ersatzZugang, werte: ersatzWerte(gefahren) });
  if (kerne !== undefined) await weiseKerneZu(aufbau, { kerne, signal });
  const lastBefehl = kerne === undefined ? k6Befehl : ["taskset", "--cpu-list", kerne, ...k6Befehl];
  const last = () => laufeMitDateien(lastBefehl, { ...konfiguration, bestandskunden, kaeufer, website, aufrufkennung: String(Date.now()) }, { signal });
  let messung;
  try {
    messung = await (kaeufer === undefined ? messeWaehrend : messeAnsturmWaehrend)(aufbau, last);
  } finally {
    await pruefeObAllesLaeuft(teile);
  }
  signal.throwIfAborted();
  return { ...messung, commit };
}

function leseArgumente(argumente) {
  const text = { type: "string" };
  const options = { verzeichnis: text, art: text, ergebnis: text, abbild: text, "ohne-cpu-grenze": { type: "boolean" } };
  const { values, positionals } = parseArgs({ args: argumente, options, allowPositionals: true });
  for (const name of ["verzeichnis", "art", "ergebnis"]) {
    if (!values[name]) throw new Error(`--${name} fehlt. Aufruf: nachbau.mjs --verzeichnis <Stand> --art vergleich --ergebnis <Datei> [--abbild <Datei>] [--ohne-cpu-grenze] [-- <k6-Befehl>]`);
  }
  return {
    aufbau: { verzeichnis: values.verzeichnis, abbild: values.abbild, ohneCpuGrenze: values["ohne-cpu-grenze"] },
    ergebnis: values.ergebnis,
    last: { art: waehleNachbauArt(values.art), k6Befehl: positionals.length > 0 ? positionals : undefined },
  };
}

async function main(argumente, signal) {
  const { aufbau: gewuenscht, last, ergebnis } = leseArgumente(argumente);
  const messung = await mitAufbau({ ...gewuenscht, signal }, (aufbau) => messeLast(aufbau, { ...last, signal }));
  writeFileSync(ergebnis, `${JSON.stringify(messung, null, JSON_EINRUECKUNG)}\n`);
}

export function leseSekunden(schalter, angabe) {
  const sekunden = Number(angabe);
  if (!Number.isSafeInteger(sekunden) || sekunden <= 0) throw new Error(`--${schalter} braucht eine ganze Zahl über 0, nicht „${angabe}“`);
  return sekunden;
}

function abbruchBeiSignal(programm) {
  const abbruch = new AbortController();
  for (const name of ABBRUCH_SIGNALE) {
    process.on(name, () => abbruch.abort(Object.assign(new Error(`${programm} durch ${name} abgebrochen`), { exitCode: EXIT_SIGNAL_AB + constants.signals[name] })));
  }
  return abbruch.signal;
}

export async function starteAlsProgramm(programm, hauptteil) {
  const signal = abbruchBeiSignal(programm);
  try {
    await hauptteil(process.argv.slice(ARGUMENTE_AB), signal);
    process.exit(0);
  } catch (fehler) {
    const grund = signal.aborted ? signal.reason : fehler;
    console.error(grund.message);
    process.exit(grund.exitCode ?? EXIT_ROT);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await starteAlsProgramm("Nachbau", main);

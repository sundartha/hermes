import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as warte } from "node:timers/promises";

import pg from "pg";

import { adresseFuer, mitVerbindung } from "../../test/gemeinsam/postgres-datenbank.js";
import { geschwaerztUndSummiert } from "./abfragen.mjs";
import { ABLESE_FRIST_MS } from "./messwert.mjs";
import { cgroupVon, serverName } from "./nachbau-container.mjs";
import { mitRessourcenDesNachbaus } from "./nachbau-ressourcen.mjs";
import { sammleDatenbank } from "./ressourcen-datenbank.mjs";
import { messeImTakt } from "./ressourcen.mjs";

const SPEICHER_TAKT_MS = 1000;
const MS_JE_SEKUNDE = 1000;
const MIKROSEKUNDEN_JE_MS = 1000;
const BYTE_JE_MB = 1_048_576;
const HOECHSTENS_ABFRAGEN = 10;
const VERWALTUNGS_DATENBANK = "postgres";
const ANRUFE_SQL = "SELECT count(*)::int AS zahl FROM call";
const ROLLE = "(SELECT oid FROM pg_roles WHERE rolname = 'hermes')";
const DATENBANK = "(SELECT oid FROM pg_database WHERE datname = 'hermes')";
export const ERWEITERUNG_SQL = "CREATE EXTENSION pg_stat_statements";
const RUECKSETZEN_SQL = `SELECT pg_stat_statements_reset(${ROLLE}, ${DATENBANK}, 0)`;
const LESEN_SQL = `SELECT query, calls::float8 AS aufrufe, total_exec_time AS gesamt, max_exec_time AS hoechste
  FROM pg_stat_statements WHERE userid = ${ROLLE} AND dbid = ${DATENBANK}`;

async function leseZaehler(cgroup, datei, name) {
  const zeile = (await readFile(join(cgroup, datei), "utf8")).split("\n").find((eintrag) => eintrag.startsWith(`${name} `));
  return Number(zeile.slice(name.length));
}

async function leseCpuMs(cgroup) {
  return (await leseZaehler(cgroup, "cpu.stat", "usage_usec")) / MIKROSEKUNDEN_JE_MS;
}

async function leseSpeicherMb(cgroup) {
  const belegt = Number(await readFile(join(cgroup, "memory.current"), "utf8"));
  return (belegt - (await leseZaehler(cgroup, "memory.stat", "inactive_file"))) / BYTE_JE_MB;
}

async function hoechsterSpeicherMb(cgroup, ende) {
  let hoechster = 0;
  for (;;) {
    const letzteMessung = ende.aborted;
    hoechster = Math.max(hoechster, await leseSpeicherMb(cgroup));
    if (letzteMessung) return hoechster;
    await warte(SPEICHER_TAKT_MS, undefined, { signal: ende }).catch(() => undefined);
  }
}

async function mitSpeichermessung(cgroup, arbeit) {
  const ende = new AbortController();
  const beide = await Promise.allSettled([arbeit().finally(() => ende.abort()), hoechsterSpeicherMb(cgroup, ende.signal)]);
  const gescheitert = beide.find(({ status }) => status === "rejected");
  if (gescheitert) throw gescheitert.reason;
  return beide.map(({ value }) => value);
}

async function mitCpuMessung(cgroups, last) {
  const lies = () => Promise.all([leseCpuMs(cgroups.hermes), leseCpuMs(cgroups.postgres)]);
  const beginn = Date.now();
  const vorher = await lies();
  const ergebnis = await last();
  const nachher = await lies();
  const [serverCpuMs, datenbankCpuMs] = nachher.map((wert, stelle) => wert - vorher[stelle]);
  return { ergebnis, dauerS: (Date.now() - beginn) / MS_JE_SEKUNDE, serverCpuMs, datenbankCpuMs };
}

async function oeffneNachbauDatenbank(adresse) {
  const verbindung = new pg.Client({ connectionString: adresse, connectionTimeoutMillis: ABLESE_FRIST_MS });
  verbindung.on("error", () => undefined);
  await verbindung.connect();
  return { abfrage: (sql) => verbindung.query(sql), schliessen: () => verbindung.end() };
}

async function frage(adresse, sql) {
  const { rows } = await mitVerbindung(adresse, (verwaltung) => verwaltung.query(sql));
  return rows;
}

async function zaehleAnrufe(datenbank) {
  const [{ zahl }] = await frage(datenbank, ANRUFE_SQL);
  return zahl;
}

function summe(abfragen, feld) {
  return abfragen.reduce((gesamt, abfrage) => gesamt + abfrage[feld], 0);
}

function jeAnruf(summen, anrufe) {
  return Object.fromEntries(Object.entries(summen).map(([name, wert]) => [name, anrufe > 0 ? wert / anrufe : null]));
}

export async function messeWaehrend({ container, datenbank }, last) {
  const statistik = adresseFuer(datenbank, VERWALTUNGS_DATENBANK);
  const cgroups = { hermes: await cgroupVon(container.hermes), postgres: await cgroupVon(container.postgres) };
  const anrufeVorher = await zaehleAnrufe(datenbank);
  await frage(statistik, RUECKSETZEN_SQL);
  const quellen = { datenbank: sammleDatenbank({ oeffneDatenbank: oeffneNachbauDatenbank, adresse: datenbank }) };
  const [{ ergebnis: gemessen, ressourcen }, serverSpeicherHoechstMb] = await mitSpeichermessung(cgroups.hermes, () =>
    messeImTakt(quellen, () => mitCpuMessung(cgroups, last)),
  );
  const abfragen = geschwaerztUndSummiert(await frage(statistik, LESEN_SQL));
  const anrufe = (await zaehleAnrufe(datenbank)) - anrufeVorher;
  const { ergebnis, dauerS, serverCpuMs, datenbankCpuMs } = gemessen;
  const summen = { serverCpuMs, datenbankCpuMs, anweisungen: summe(abfragen, "aufrufe"), datenbankZeitMs: summe(abfragen, "gesamt") };
  return {
    ...ergebnis,
    anrufe,
    dauerS,
    jeAnruf: jeAnruf(summen, anrufe),
    serverSpeicherHoechstMb,
    ressourcen,
    abfragen: abfragen.slice(0, HOECHSTENS_ABFRAGEN).map(({ text, aufrufe, gesamt }) => ({ text, aufrufe, zeitMs: gesamt })),
  };
}

async function containerQuelle(container, grenzen) {
  const cgroup = await cgroupVon(container);
  return { grenzen, lies: async () => ({ cpuMs: await leseCpuMs(cgroup), speicherMb: await leseSpeicherMb(cgroup) }) };
}

export async function messeAnsturmWaehrend({ kennung, container, groesse, datenbank, servermeldungen, ersatz }, last) {
  const { anzahl, ...grenzen } = groesse.server;
  const server = await Promise.all(Array.from({ length: anzahl }, (_leer, stelle) => containerQuelle(serverName(kennung, stelle + 1), grenzen)));
  const datenbankQuelle = { ...(await containerQuelle(container.postgres, groesse.datenbank)), adresse: datenbank, oeffneDatenbank: oeffneNachbauDatenbank };
  return mitRessourcenDesNachbaus({ server, datenbank: datenbankQuelle, servermeldungen, ersatz, abfrage: fetch }, last);
}

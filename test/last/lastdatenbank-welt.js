import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { gibSystemLeser, SYSTEM_LESER } from "../gemeinsam/system-leser.js";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { artJobs, ladeLasttest, spieltEin, umgebungImSchritt, VON_HAND } from "../helpers/lasttest-reihe.js";
import { bashSchritt, runnerUmgebung } from "../helpers/workflow-ausdruck.js";
import { befuelle } from "./bestand-welt.js";
import { RECHNER_VON_AUSSEN, starteRender, ZUGAENGE } from "./modus-welt.js";
import { mitReserviertemPort } from "./reservierter-port.js";
import { COMMIT, ERSATZ } from "./staging-zugaenge.js";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const GH = fileURLToPath(new URL("./gh-attrappe.mjs", import.meta.url));
const VORSPANNE = ["./modus-netz-vorspann.mjs", "./datenbank-rechner-vorspann.mjs"].map((name) => new URL(name, import.meta.url).href);
const POSTGRES_ORDNER = "/usr/lib/postgresql";
const OHNE_SERVER = `kein Postgres-Server unter ${POSTGRES_ORDNER}, das Einspielen prüft die CI`;
const AUSFUEHRBAR = 0o755;
const NUR_EIGENTUEMER = 0o600;
const HERMES = 1000;
const LAUF_TOKEN = "lauf-token-nur-im-test";
const RECHNER = "localhost";
const RECHNER_IP = "127.0.0.1";
const OHNE_ERGEBNIS = "Der Lauf wurde ohne Ergebnis beendet";

export const NORMALE = "hermes_staging";
export const ROLLE = "her@mes-last-rolle";
export const KENNWORT = "ge/heim+nur%im:test";

const QUELLE = "quelle";
const BESTAENDE = Object.freeze({
  S1: [
    { mandant: "bestand-0", konten: ["k6-bestand-0@last.invalid", "k6-bestand-0@last.invalid"], anrufe: 2 },
    { mandant: "bestand-1", konten: ["k6-bestand-1@last.invalid"], anrufe: 3 },
    { mandant: "betreiber", konten: ["betreiber@example.invalid"], anrufe: 1 },
  ],
  S2: [{ mandant: "bestand-7", konten: ["k6-bestand-7@last.invalid"], anrufe: 4 }],
});
export const ZAHLEN = Object.freeze({ S1: { kunden: 2, anrufe: 5 }, S2: { kunden: 1, anrufe: 4 } });
const TESTKONTEN = [{ mandant: "testkonto", konten: ["testkonto@example.invalid"], anrufe: 7 }];

function postgresProgramme() {
  const fassungen = existsSync(POSTGRES_ORDNER) ? readdirSync(POSTGRES_ORDNER) : [];
  const ordner = fassungen.sort((links, rechts) => Number(rechts) - Number(links)).map((fassung) => join(POSTGRES_ORDNER, fassung, "bin"));
  return ordner.find((bin) => existsSync(join(bin, "initdb")));
}

export function ohnePostgresServer() {
  if (postgresProgramme() !== undefined) return false;
  assert.ok(!process.env.CI, "in der CI muss ein Postgres-Server installiert sein, sonst bliebe das Einspielen ungeprüft");
  return OHNE_SERVER;
}

function legeZertifikatAn(ordner) {
  const [schluessel, zertifikat] = ["server.key", "server.crt"].map((name) => join(ordner, name));
  const fuerDenRechner = ["-subj", `/CN=${RECHNER}`, "-addext", `subjectAltName=DNS:${RECHNER},DNS:${RECHNER_VON_AUSSEN}`];
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", ...fuerDenRechner, "-keyout", schluessel, "-out", zertifikat], { stdio: "pipe" });
  chmodSync(schluessel, NUR_EIGENTUEMER);
  return { schluessel, zertifikat };
}

function starteProgramm({ bin, daten, protokoll }) {
  try {
    execFileSync(join(bin, "pg_ctl"), ["start", "--wait", "--pgdata", daten, "--log", protokoll], { stdio: "ignore" });
  } catch (fehler) {
    const grund = existsSync(protokoll) ? readFileSync(protokoll, "utf8") : "Postgres hat kein Protokoll geschrieben";
    throw new Error(`${fehler.message}\n${grund}`, { cause: fehler });
  }
}

export async function starteServer(weitereEinstellungen = {}) {
  const ordner = neuerTempOrdner();
  const bin = postgresProgramme();
  const [daten, protokoll] = [join(ordner, "daten"), join(ordner, "server.log")];
  const { schluessel, zertifikat } = legeZertifikatAn(ordner);
  execFileSync(join(bin, "initdb"), ["--pgdata", daten, "--username", "postgres", "--auth", "trust", "--encoding", "UTF8", "--locale", "C.UTF-8", "--no-sync"], { stdio: "pipe" });
  writeFileSync(join(daten, "pg_hba.conf"), `host all postgres ${RECHNER_IP}/32 trust\nhostssl all all ${RECHNER_IP}/32 scram-sha-256\n`);
  const einstellungen = {
    listen_addresses: RECHNER_IP,
    unix_socket_directories: ordner,
    ssl: "on",
    ssl_key_file: schluessel,
    ssl_cert_file: zertifikat,
    shared_preload_libraries: "pg_stat_statements",
    fsync: "off",
    log_statement: "all",
    log_line_prefix: "[%u] ",
    ...weitereEinstellungen,
  };
  const port = await mitReserviertemPort((reserviert) => {
    const zeilen = Object.entries({ ...einstellungen, port: reserviert }).map(([name, wert]) => `${name} = '${wert}'\n`);
    writeFileSync(join(daten, "postgresql.auto.conf"), zeilen.join(""));
    starteProgramm({ bin, daten, protokoll });
    return reserviert;
  });
  return {
    bin,
    port,
    zertifikat,
    protokoll: () => readFileSync(protokoll, "utf8"),
    verwaltung: (datenbank = "postgres") => `postgres://postgres@${RECHNER_IP}:${port}/${datenbank}`,
    stoppe: () => execFileSync(join(bin, "pg_ctl"), ["stop", "--mode", "immediate", "--pgdata", daten], { stdio: "ignore" }),
  };
}

const alsRolle = ({ port }, datenbank, { rolle = ROLLE, kennwort = KENNWORT, rechner = RECHNER } = {}) =>
  `postgres://${encodeURIComponent(rolle)}:${encodeURIComponent(kennwort)}@${rechner}:${port}${datenbank === undefined ? "" : `/${datenbank}`}`;

export const adresseMitTls = (server, datenbank, zugang) => `${alsRolle(server, datenbank, zugang)}?sslmode=verify-full&sslrootcert=${server.zertifikat}`;

const verwalte = (server, sql, datenbank) => mitVerbindung(server.verwaltung(datenbank), (verbindung) => verbindung.query(sql));

async function legeDatenbankAn(server, { datenbank, rolle, bestand }) {
  await verwalte(server, `CREATE DATABASE "${datenbank}" OWNER "${rolle}"`);
  if (bestand) await befuelle(adresseMitTls(server, datenbank, { rolle }), bestand);
}

async function legeAbbilderAn(server) {
  const ordner = neuerTempOrdner();
  const abbilder = {};
  for (const [stufe, bestand] of Object.entries(BESTAENDE)) {
    const datenbank = `quelle_${stufe.toLowerCase()}`;
    await legeDatenbankAn(server, { datenbank, rolle: QUELLE, bestand });
    abbilder[stufe] = join(ordner, `${stufe}.dump`);
    execFileSync(join(server.bin, "pg_dump"), ["--format", "custom", "--file", abbilder[stufe], server.verwaltung(datenbank)], { stdio: "pipe" });
  }
  return abbilder;
}

const ERWEITERUNG_AUF_DEM_SERVER = "CREATE EXTENSION IF NOT EXISTS pg_stat_statements";

export async function starteStaging() {
  const server = await starteServer();
  try {
    await verwalte(server, `CREATE ROLE "${ROLLE}" LOGIN CREATEDB PASSWORD '${KENNWORT}'`);
    await verwalte(server, `CREATE ROLE ${QUELLE} LOGIN PASSWORD '${KENNWORT}'`);
    await mitVerbindung(server.verwaltung(), async (verwaltung) => {
      for (const rolle of [ROLLE, QUELLE]) await gibSystemLeser(verwaltung, rolle);
    });
    const abbilder = await legeAbbilderAn(server);
    await legeDatenbankAn(server, { datenbank: NORMALE, rolle: ROLLE, bestand: TESTKONTEN });
    await legeDatenbankAn(server, { datenbank: ROLLE, rolle: ROLLE });
    await verwalte(server, ERWEITERUNG_AUF_DEM_SERVER, "template1");
    return { ...server, abbilder };
  } catch (fehler) {
    server.stoppe();
    throw fehler;
  }
}

export const adresseVon = (staging, datenbank = NORMALE, zugang = {}) => alsRolle(staging, datenbank, { rechner: RECHNER_VON_AUSSEN, ...zugang });

export function gibErweiterungNichtVor(staging) {
  return verwalte(staging, "DROP EXTENSION pg_stat_statements", "template1");
}
export function gibErweiterungVor(staging) {
  return verwalte(staging, ERWEITERUNG_AUF_DEM_SERVER, "template1");
}

export const entzieheAnlegen = (staging) => verwalte(staging, `ALTER ROLE "${ROLLE}" NOCREATEDB`);
export const erlaubeAnlegen = (staging) => verwalte(staging, `ALTER ROLE "${ROLLE}" CREATEDB`);

export async function zaehle(staging, datenbank, nur = "%") {
  const { rows } = await mitVerbindung(staging.verwaltung(datenbank), (verbindung) =>
    verbindung.query(
      `SELECT count(DISTINCT a.tenant_id)::int AS kunden, count(DISTINCT c.id)::int AS anrufe
       FROM account a LEFT JOIN call c ON c.tenant_id = a.tenant_id WHERE a.email LIKE $1`,
      [nur],
    ),
  );
  return rows[0];
}

export const zaehleBestandskunden = (staging) => zaehle(staging, "hermes_last", "k6-bestand-%");

export function kundenFuerSystemLeser(staging) {
  return mitVerbindung(adresseMitTls(staging, "hermes_last"), async (verbindung) => {
    await verbindung.query("BEGIN");
    await verbindung.query(`SET LOCAL ROLE ${SYSTEM_LESER}`);
    const { rows } = await verbindung.query("SELECT DISTINCT tenant_id FROM call ORDER BY tenant_id");
    return rows.map((zeile) => zeile.tenant_id);
  });
}

export async function stelleAlteLastdatenbankHin(staging) {
  await verwalte(staging, "DROP DATABASE IF EXISTS hermes_last WITH (FORCE)");
  await verwalte(staging, `CREATE DATABASE hermes_last OWNER "${ROLLE}"`);
  await verwalte(staging, "CREATE TABLE von_der_vorigen_reihe AS SELECT 1 AS zeile", "hermes_last");
}

export async function alteLastdatenbankSteht(staging) {
  const { rows } = await verwalte(staging, "SELECT to_regclass('von_der_vorigen_reihe') IS NOT NULL AS steht", "hermes_last");
  return rows[0].steht;
}

export function abbildVon(staging, stufe, { ohne = [], abgeschnittenAuf, ...angaben } = {}) {
  const ordner = neuerTempOrdner();
  const abbild = join(ordner, "bestand.dump");
  writeFileSync(abbild, readFileSync(staging.abbilder[stufe]));
  if (abgeschnittenAuf !== undefined) truncateSync(abbild, abgeschnittenAuf);
  const beschreibung = { stufe, ...ZAHLEN[stufe], commit: COMMIT, zeitpunkt: "2026-12-20T07:00:00.000Z", groesseBytes: 1000, datenbankBytes: 60_000_000, ...angaben };
  for (const feld of ohne) delete beschreibung[feld];
  writeFileSync(join(ordner, "beschreibung.json"), JSON.stringify(beschreibung));
  return {
    artefakt: { id: 1, name: `bestand-${stufe}`, expired: false, created_at: "2026-12-20T07:00:00Z", workflow_run: { id: 100, repository_id: HERMES, head_repository_id: HERMES, head_branch: "master" } },
    ordner,
  };
}

function legeProgrammeAn(ordner, { pgRestore, render }) {
  const programme = join(ordner, "programme");
  mkdirSync(programme);
  const lege = (name, inhalt) => writeFileSync(join(programme, name), `#!/bin/sh\n${inhalt}\n`, { mode: AUSFUEHRBAR });
  const netz = `RENDER_API_URL='${render.adresse}' TEST_WELT='${render.adresse}' TEST_STAGING='${STAGING_ADRESSE}' TEST_ERSATZ='${ERSATZ}' TEST_DATENBANK_RECHNER='${RECHNER_VON_AUSSEN}'`;
  const vorspanne = VORSPANNE.map((vorspann) => `--import '${vorspann}'`).join(" ");
  lege("node", `skript="$1"\nshift\n${netz} exec '${process.execPath}' ${vorspanne} "${WURZEL}/$skript" "$@"`);
  lege("gh", `exec '${process.execPath}' '${GH}' "$@"`);
  if (pgRestore) lege("pg_restore", pgRestore);
  return programme;
}

function schrittZumEinspielen(lage) {
  const ablauf = ladeLasttest();
  const { job } = artJobs(ablauf, lage).find(({ art }) => art === "kurz");
  const schritt = job.steps.find(spieltEin);
  assert.ok(schritt, "der Job für kurz im Ablauf „Lasttest“ hat keinen Schritt, der den Bestand mit scripts/last/bestand-einspielen.mjs nach hermes_last einspielt");
  return { ablauf, job, schritt };
}

const ANWEISUNG = /\b(?:statement|execute [^:]*):/;

function anweisungenDerRolle(protokoll) {
  const zeilen = protokoll.split("\n");
  return zeilen.filter((zeile) => zeile.startsWith(`[${ROLLE}]`) && ANWEISUNG.test(zeile));
}

async function mitRender(lage, arbeit) {
  const aufraeumen = [];
  try {
    return await arbeit(await starteRender({ after: (schritt) => aufraeumen.push(schritt) }, lage));
  } finally {
    for (const schritt of aufraeumen) schritt();
  }
}

const spieleEin = (staging, { beiRender, ...optionen } = {}) => mitRender(beiRender, (render) => fuehreSchrittAus(staging, render, optionen));

async function fuehreSchrittAus(staging, render, { start = VON_HAND("kurz"), abbilder = [abbildVon(staging, "S1")], adresse = adresseVon(staging), pgRestore }) {
  const ordner = neuerTempOrdner();
  const lage = { ...start, github: { ...start.github, sha: COMMIT, token: LAUF_TOKEN, workspace: ordner }, runner: { temp: ordner }, secrets: { ...ZUGAENGE, STAGING_DATENBANK_URL: adresse } };
  const { ablauf, job, schritt } = schrittZumEinspielen(start);
  const [seite, artefakte] = [join(ordner, "seite.md"), join(ordner, "artefakte.json")];
  writeFileSync(seite, "");
  writeFileSync(artefakte, JSON.stringify(abbilder));
  const imSchritt = umgebungImSchritt({ ablauf, job, schritt }, lage);
  const umgebung = runnerUmgebung({
    ...imSchritt,
    GITHUB_SHA: COMMIT,
    GITHUB_STEP_SUMMARY: seite,
    GITHUB_OUTPUT: join(ordner, "ausgaben"),
    PGHOSTADDR: RECHNER_IP,
    NODE_EXTRA_CA_CERTS: staging.zertifikat,
    SSL_CERT_FILE: staging.zertifikat,
    TEST_ARTEFAKTE_DATEI: artefakte,
    TEST_LAUF_TOKEN: LAUF_TOKEN,
    PATH: `${legeProgrammeAn(ordner, { pgRestore, render })}${delimiter}${process.env.PATH}`,
  });
  const vorher = staging.protokoll().length;
  const { status, ausgabe } = await bashSchritt(schritt, { cwd: ordner, umgebung });
  const anweisungen = anweisungenDerRolle(staging.protokoll().slice(vorher));
  assert.ok(imSchritt.ERGEBNIS_DATEI, "der Schritt sagt, wo das Ergebnis der Art liegt");
  const ergebnisDatei = join(ordner, imSchritt.ERGEBNIS_DATEI);
  const ergebnis = existsSync(ergebnisDatei) ? readFileSync(ergebnisDatei, "utf8") : "{}";
  return { status, ausgabe, ergebnis, anweisungen, render, veroeffentlicht: `${ausgabe}\n${readFileSync(seite, "utf8")}\n${ergebnis}` };
}

function pruefeOhneZugang(text, adresse) {
  const { host, hostname, username, password } = new URL(adresse);
  const geheim = [ZUGAENGE.RENDER_API_KEY, ZUGAENGE.STAGING_STATUS_TOKEN, adresse, host, hostname, RECHNER, RECHNER_IP, username, decodeURIComponent(username), password, decodeURIComponent(password)];
  for (const wert of geheim) assert.ok(!text.includes(wert), `„${wert}“ aus der Adresse der Datenbank ist zu lesen: ${text}`);
}

export async function pruefeGelungen(staging, optionen) {
  const lauf = await spieleEin(staging, optionen);
  assert.equal(lauf.status, 0, lauf.ausgabe);
  pruefeOhneZugang(lauf.veroeffentlicht, adresseVon(staging));
  return lauf;
}

export async function pruefeAbbruch(staging, optionen = {}) {
  const lauf = await spieleEin(staging, optionen);
  assert.notEqual(lauf.status, 0, `der Schritt ist rot, war: ${lauf.ausgabe}`);
  const { abbruch: grund } = JSON.parse(lauf.ergebnis);
  assert.ok(grund, `das Ergebnis der Art nennt den Grund, war: ${lauf.ergebnis}, Protokoll: ${lauf.ausgabe}`);
  assert.notEqual(grund, OHNE_ERGEBNIS);
  assert.ok(lauf.ausgabe.includes(grund), `das Protokoll nennt denselben Grund „${grund}“, war: ${lauf.ausgabe}`);
  pruefeOhneZugang(lauf.veroeffentlicht, optionen.adresse ?? adresseVon(staging));
  return { ...lauf, grund };
}

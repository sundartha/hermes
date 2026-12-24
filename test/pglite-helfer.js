import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite, types } from "@electric-sql/pglite";
import { pg_stat_statements as abfragestatistik } from "@electric-sql/pglite/contrib/pg_stat_statements";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

import { abfragenZaehlendeHuelle, abwartenBisNichtsMehrLaeuft } from "./gemeinsam/pglite-instanz.js";
import { testkostenZaehler } from "./testkosten.js";

const PGLITE_NAME = "@electric-sql/pglite";
const PGLITE_PAKET = paketDateiFinden(PGLITE_NAME);
const PAKETE_ORDNER = path.resolve(path.dirname(PGLITE_PAKET), ...PGLITE_NAME.split("/").map(() => ".."));
export const VORLAGEN_ORDNER = path.join(PAKETE_ORDNER, ".cache", "hermes-pglite-vorlagen");
const STRYKER_VARIABLE = "__STRYKER_ACTIVE_MUTANT__";
const DATENBANK_VARIABLE = "HERMES_TESTDATENBANK";
const AUF_POSTGRES = "postgres";
const ABFRAGESTATISTIK = "pg_stat_statements";

function paketDateiFinden(name) {
  let ordner = path.dirname(fileURLToPath(import.meta.resolve(name)));
  for (;;) {
    const datei = path.join(ordner, "package.json");
    if (fs.existsSync(datei) && JSON.parse(fs.readFileSync(datei, "utf8")).name === name) return datei;
    const oben = path.dirname(ordner);
    if (oben === ordner) throw new Error(`package.json von ${name} nicht gefunden`);
    ordner = oben;
  }
}

const offene = new Set();
const datenbankStarts = testkostenZaehler("datenbankStarts");
const schliessVorgaenge = new WeakMap();

function pruefwert(schluesselTeile) {
  const hash = createHash("sha256");
  const teile = [
    fs.readFileSync(PGLITE_PAKET, "utf8"),
    process.env.TZ ?? "",
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...schluesselTeile,
  ];
  for (const teil of teile) hash.update(`${teil.length}:${teil}`);
  return hash.digest("hex");
}

async function postgresWennGewuenscht() {
  const wunsch = process.env[DATENBANK_VARIABLE];
  if (!wunsch) return null;
  if (wunsch !== AUF_POSTGRES)
    throw new Error(`${DATENBANK_VARIABLE}=${wunsch} gibt es nicht. Erlaubt ist ${DATENBANK_VARIABLE}=${AUF_POSTGRES}; ohne die Variable laufen die Tests auf PGlite.`);
  const { testdatenbankenAufPostgres } = await import("./gemeinsam/postgres-datenbank.js");
  return testdatenbankenAufPostgres({ pruefwert, types, jetzt: () => Date.now() });
}

const postgres = await postgresWennGewuenscht();

export const hermesVerbindungUhrStellen = (verbindung, senden) => postgres.hermesVerbindungUhrStellen(verbindung, senden);

async function abbildBauen(einrichten) {
  const pg = new PGlite();
  await einrichten(pg);
  const abbild = await pg.dumpDataDir("none");
  await pg.close();
  return abbild;
}

export async function vorlage(name, einrichten, schluesselTeile) {
  const unterMutant = process.env[STRYKER_VARIABLE] !== undefined;
  if (postgres) return unterMutant ? postgres.vorlageFuerDiesenProzess(einrichten) : postgres.vorlage(name, einrichten, schluesselTeile);
  if (unterMutant) return abbildBauen(einrichten);
  return ausDemCache(name, einrichten, schluesselTeile);
}

async function ausDemCache(name, einrichten, schluesselTeile) {
  const ziel = path.join(VORLAGEN_ORDNER, `${name}-${pruefwert(schluesselTeile)}.tar`);
  if (fs.existsSync(ziel)) return new Blob([fs.readFileSync(ziel)]);
  const abbild = await abbildBauen(einrichten);
  fs.mkdirSync(VORLAGEN_ORDNER, { recursive: true });
  const zwischen = `${ziel}.${process.pid}.tmp`;
  fs.writeFileSync(zwischen, Buffer.from(await abbild.arrayBuffer()));
  fs.renameSync(zwischen, ziel);
  return abbild;
}

const LEERE_VORLAGE = await vorlage("leer", async () => {}, []);

const OHNE_TESTRAHMEN = process.channel !== undefined;
const nachDemLauf = OHNE_TESTRAHMEN ? () => {} : (await import("node:test")).after;

async function flushesAbwartenOhneFehlerFolge(storeHolen) {
  const store = storeHolen?.();
  if (store) await Promise.allSettled([store.schreibvorgaengeAbwarten()]);
}

async function schliessenSobaldNichtsMehrLaeuft(eintrag) {
  await abwartenBisNichtsMehrLaeuft(eintrag.laufend, () => flushesAbwartenOhneFehlerFolge(eintrag.storeHolen));
  await eintrag.pg.close();
  eintrag.freigeben();
}

function aufraeumen(eintrag) {
  if (!eintrag.pg) return undefined;
  offene.delete(eintrag);
  if (!schliessVorgaenge.has(eintrag)) {
    schliessVorgaenge.set(eintrag, schliessenSobaldNichtsMehrLaeuft(eintrag));
  }
  return schliessVorgaenge.get(eintrag);
}

export function aufraeumenVormerken(storeHolen) {
  const eintrag = {
    pg: null,
    laufend: new Set(),
    storeHolen,
    freigeben() {
      eintrag.pg = null;
      eintrag.storeHolen = null;
    },
  };
  nachDemLauf(() => aufraeumen(eintrag));
  return async (abbild, optionen = {}) => {
    const beginn = performance.now();
    try {
      eintrag.pg = postgres ? await postgres.oeffnen(abbild) : await PGlite.create({ loadDataDir: abbild, ...optionen });
    } finally {
      datenbankStarts.zaehle(performance.now() - beginn);
    }
    offene.add(eintrag);
    return abfragenZaehlendeHuelle(eintrag.pg, eintrag.laufend);
  };
}

export function neuePglite() {
  return aufraeumenVormerken()(LEERE_VORLAGE);
}

async function abfragestatistikEinschalten(db) {
  const { rows } = await db.query("SHOW shared_preload_libraries");
  const [{ shared_preload_libraries: vorgeladen }] = rows;
  if (!vorgeladen.split(/\s*,\s*/).includes(ABFRAGESTATISTIK))
    throw new Error(`Das Postgres der Tests lädt ${ABFRAGESTATISTIK} nicht vor. Starte es mit -c shared_preload_libraries=${ABFRAGESTATISTIK} -c ${ABFRAGESTATISTIK}.track=none.`);
  await db.exec(`DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET ${ABFRAGESTATISTIK}.track = ''top''', current_database()); END $$`);
  await db.exec(`SET ${ABFRAGESTATISTIK}.track = 'top'`);
}

export async function neuePgliteMitAbfragestatistik() {
  const db = await aufraeumenVormerken()(LEERE_VORLAGE, { extensions: { [ABFRAGESTATISTIK]: abfragestatistik } });
  if (postgres) await abfragestatistikEinschalten(db);
  return db;
}

nachDemLauf(() => Promise.all([...offene].map(aufraeumen)));

function nurMitPglite(funktion) {
  if (postgres) throw new Error(`${funktion} spricht das Protokoll von PGlite und geht mit ${DATENBANK_VARIABLE}=${AUF_POSTGRES} nicht (Issue #8633).`);
}

export function pgliteSocketServer(db, optionen = {}) {
  nurMitPglite("pgliteSocketServer");
  return new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1", ...optionen });
}

export async function datenbankAdresse(db, pgliteServer = () => pgliteSocketServer(db)) {
  if (postgres) return { adresse: await db.adresse(), schliessen: async () => undefined };
  const server = pgliteServer();
  await server.start();
  return { adresse: `postgres://postgres@${server.getServerConn()}/postgres?sslmode=disable`, schliessen: () => server.stop() };
}

const ERWEITERT_BEGINN = new Set("PBDECHF".split("").map((zeichen) => zeichen.charCodeAt(0)));
const SYNC = "S".charCodeAt(0);
const BEREIT = "Z".charCodeAt(0);
const FEHLER = "E".charCodeAt(0);
const KOPF_BYTES = 5;

function bereitNachFehlerFilter() {
  let fehlerGesehen = false;
  return (daten) => {
    const puffer = Buffer.from(daten);
    const behalten = [];
    for (let beginn = 0; beginn < puffer.length; ) {
      const ende = beginn + 1 + puffer.readInt32BE(beginn + 1);
      if (!(fehlerGesehen && puffer[beginn] === BEREIT)) behalten.push(puffer.subarray(beginn, ende));
      if (puffer[beginn] === FEHLER) fehlerGesehen = true;
      beginn = Math.max(ende, beginn + KOPF_BYTES);
    }
    return Buffer.concat(behalten);
  };
}

export function pgliteSocketServerMitVerbindungen(db, hoechstens) {
  nurMitPglite("pgliteSocketServerMitVerbindungen");
  const server = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1", maxConnections: hoechstens });
  const warteschlange = server.queryQueue;
  const einreihen = warteschlange.enqueue.bind(warteschlange);
  const freigeben = warteschlange.clearQueueForHandler.bind(warteschlange);
  let halter = null;
  let wartende = [];
  const loslassen = () => {
    halter = null;
    const aufwecken = wartende;
    wartende = [];
    for (const weiter of aufwecken) weiter();
  };
  warteschlange.enqueue = async (kennung, nachricht, beiDaten) => {
    const erweitert = ERWEITERT_BEGINN.has(nachricht[0]);
    const fremdeTransaktion = () => erweitert && db.isInTransaction() && warteschlange.lastHandlerId !== null && warteschlange.lastHandlerId !== kennung;
    while ((halter !== null && halter !== kennung) || fremdeTransaktion()) await new Promise((weiter) => wartende.push(weiter));
    if (erweitert) halter = kennung;
    const filter = bereitNachFehlerFilter();
    const weitergeben = erweitert ? (daten) => beiDaten(filter(daten)) : beiDaten;
    try {
      return await einreihen(kennung, nachricht, weitergeben);
    } finally {
      if (halter === kennung && nachricht[0] === SYNC) loslassen();
      else {
        const aufwecken = wartende;
        wartende = [];
        for (const weiter of aufwecken) weiter();
      }
    }
  };
  warteschlange.clearQueueForHandler = (kennung) => {
    freigeben(kennung);
    if (halter === kennung) loslassen();
  };
  return server;
}

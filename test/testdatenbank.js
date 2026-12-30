import { createHash } from "node:crypto";

import { angehalteneZeit, jetztMs, monotonMs } from "../src/utils/zeitquelle.ts";
import { abfragenZaehlendeHuelle, abwartenBisNichtsMehrLaeuft } from "./gemeinsam/testdatenbank-instanz.js";
import { echteZeitMs, testdatenbankenAufPostgres } from "./gemeinsam/postgres-datenbank.js";
import { testkostenZaehler } from "./testkosten.js";

const FRISCH_VARIABLE = "TESTVORLAGEN_FRISCH";
const ABFRAGESTATISTIK = "pg_stat_statements";

const offene = new Set();
const datenbankStarts = testkostenZaehler("datenbankStarts");
const schliessVorgaenge = new WeakMap();

function pruefwert(schluesselTeile) {
  const hash = createHash("sha256");
  const teile = [
    process.env.TZ ?? "",
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...schluesselTeile,
  ];
  for (const teil of teile) hash.update(`${teil.length}:${teil}`);
  return hash.digest("hex");
}

const echteOderVerstellteZeit = () => (angehalteneZeit() === null ? jetztMs() : echteZeitMs());
const postgres = await testdatenbankenAufPostgres({ pruefwert, jetzt: echteOderVerstellteZeit });

export const { hermesVerbindungUhrStellen } = postgres;

export function vorlage(name, einrichten, schluesselTeile) {
  const frisch = process.env[FRISCH_VARIABLE] !== undefined;
  return frisch ? postgres.vorlageFuerDiesenProzess(einrichten) : postgres.vorlage(name, einrichten, schluesselTeile);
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
  return async (abbild) => {
    const beginn = monotonMs();
    try {
      eintrag.pg = await postgres.oeffnen(abbild);
    } finally {
      datenbankStarts.zaehle(monotonMs() - beginn);
    }
    offene.add(eintrag);
    return abfragenZaehlendeHuelle(eintrag.pg, eintrag.laufend);
  };
}

export function neueTestdatenbank() {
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

export async function neueTestdatenbankMitAbfragestatistik() {
  const db = await neueTestdatenbank();
  await abfragestatistikEinschalten(db);
  return db;
}

nachDemLauf(() => Promise.all([...offene].map(aufraeumen)));

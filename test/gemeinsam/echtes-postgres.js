import { readFileSync } from "node:fs";
import pg from "pg";

import { nameMitProzess, resteLoeschen } from "./testdatenbank-namen.js";

export const POSTGRES_VARIABLE = "HERMES_TEST_POSTGRES_URL";
const OHNE_POSTGRES = `kein Postgres, übersprungen (${POSTGRES_VARIABLE} fehlt)`;
const SQUAWK = readFileSync(new URL("../../tools/basis/squawk.toml", import.meta.url), "utf8");
const { Client } = pg;
const HAUPTVERSION = /^pg_version = "(\d+)\./m;
const aufgeraeumt = new Map();

export function hauptversionLautSquawk() {
  return Number(HAUPTVERSION.exec(SQUAWK)[1]);
}

async function verbunden(adresse) {
  const verbindung = new Client({ connectionString: adresse });
  verbindung.on("error", () => undefined);
  await verbindung.connect();
  return verbindung;
}

export async function mitVerbindung(adresse, arbeit) {
  const verbindung = await verbunden(adresse);
  try {
    return await arbeit(verbindung);
  } finally {
    await verbindung.end();
  }
}

export function resteEinmalLoeschen(adresse) {
  if (!aufgeraeumt.has(adresse)) aufgeraeumt.set(adresse, mitVerbindung(adresse, resteLoeschen));
  return aufgeraeumt.get(adresse);
}

export function adresseFuer(adresse, datenbank) {
  const url = new URL(adresse);
  url.pathname = `/${datenbank}`;
  return url.href;
}

async function aufraeumen(verwaltung, offene, datenbank) {
  await Promise.allSettled(offene.map((verbindung) => verbindung.end()));
  try {
    await verwaltung.query(`DROP DATABASE IF EXISTS ${datenbank} WITH (FORCE)`);
  } finally {
    await verwaltung.end();
  }
}

export function adresseOderUeberspringen(t) {
  const adresse = process.env[POSTGRES_VARIABLE];
  if (adresse) return adresse;
  t.diagnostic(OHNE_POSTGRES);
  t.skip(OHNE_POSTGRES);
  return null;
}

export async function echteDatenbank(t) {
  const adresse = adresseOderUeberspringen(t);
  if (!adresse) return null;
  await resteEinmalLoeschen(adresse);
  const verwaltung = await verbunden(adresse);
  const datenbank = nameMitProzess("test");
  try {
    await verwaltung.query(`CREATE DATABASE ${datenbank}`);
  } catch (fehler) {
    await verwaltung.end();
    throw fehler;
  }
  const offene = [];
  t.after(() => aufraeumen(verwaltung, offene, datenbank));
  const eigene = adresseFuer(adresse, datenbank);
  return {
    adresse: eigene,
    async verbinden() {
      const verbindung = await verbunden(eigene);
      offene.push(verbindung);
      return verbindung;
    },
  };
}

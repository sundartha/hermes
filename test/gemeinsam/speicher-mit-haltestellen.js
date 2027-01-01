import assert from "node:assert/strict";
import pg from "pg";

import { warteBis } from "../pg-helpers.js";
import { echteDatenbank } from "./postgres-datenbank.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "./erfundene-geheimnisse.js";
import { warteAuf } from "./instanz-ausgabe.js";
import { pgSpeicherKonfiguration } from "./pg-start-umgebung.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";
import { importNachKonfiguration } from "./umgebung-import.js";

export const DATENBANKFEHLER = "Platte voll (Test)";
export const LESEFRIST_MS = 20_000;
const RUNDEN_DER_DATENBANK = 40;

const haltestellen = [];

export function halteAn(muster, { betrifft } = {}) {
  const angekommen = Promise.withResolvers();
  const entscheidung = Promise.withResolvers();
  const trifft = (text, werte) => muster.test(text) && (betrifft === undefined || Boolean(werte?.includes(betrifft)));
  haltestellen.push({ trifft, angekommen: angekommen.resolve, entschieden: entscheidung.promise });
  return {
    angekommen: angekommen.promise,
    weiter: () => entscheidung.resolve(null),
    scheitern: () => entscheidung.resolve(new Error(DATENBANKFEHLER)),
  };
}

export const vergissHaltestellen = () => haltestellen.splice(0);

async function anHaltestelle(text, werte) {
  const stelle = haltestellen.findIndex(({ trifft }) => trifft(text, werte));
  if (stelle < 0) return;
  const [halt] = haltestellen.splice(stelle, 1);
  halt.angekommen();
  const fehler = await halt.entschieden;
  if (fehler) throw fehler;
}

function poolMitHaltestellen(t) {
  const Unveraendert = pg.Pool;
  t.after(() => {
    pg.Pool = Unveraendert;
  });
  pg.Pool = class PoolMitHaltestellen extends Unveraendert {
    async connect() {
      const verbindung = await super.connect();
      return {
        query: async (text, werte) => {
          await anHaltestelle(text, werte);
          return verbindung.query(text, werte);
        },
        release: (fehler) => verbindung.release(fehler),
      };
    }
  };
}

export async function oeffneSpeicherMitHaltestellen(t, konfiguration = {}) {
  const db = await echteDatenbank(t);
  if (!db) return null;
  poolMitHaltestellen(t);
  const [modul] = await importNachKonfiguration(
    {},
    {
      store: { ...pgSpeicherKonfiguration(db.adresse), webhookZustellungZugriffFristMs: LESEFRIST_MS },
      auth: { webhookZustellungSecret: WEB_SITZUNGS_GEHEIMNIS },
      ...konfiguration,
    },
    () => import("../../src/store/eingang.js"),
  );
  const { anrufdaten } = await import("../../src/anrufdaten/eingang.ts");
  const store = { ...(await oeffneSpeicherAn(modul)), ...anrufdaten };
  const verwaltung = await db.verbinden();
  verwaltung.on("error", () => {});
  return { store, db, sql: (text, werte) => verwaltung.query(text, werte) };
}

export async function halteTabelleAn(t, { db, sperren }, { tabelle, auch }) {
  const halter = await db.verbinden();
  t.after(() => halter.end());
  const loslassen = () => halter.query("ROLLBACK");
  await halter.query("BEGIN");
  await halter.query(`LOCK TABLE ${tabelle} IN ${auch === "lesen" ? "ACCESS EXCLUSIVE" : "SHARE"} MODE`);
  const { rows } = await halter.query("SELECT pg_backend_pid() AS pid");
  const wartender = warteBis(t, { quellen: [sperren] }, async () => (await sperren.wartendeHinter(rows[0].pid))[0]);
  return {
    angekommen: wartender,
    weiter: loslassen,
    scheitern: async () => {
      await halter.query("SELECT pg_cancel_backend($1)", [await wartender]);
      await loslassen();
    },
  };
}

export async function datenbankAntwortetWeiter({ sql }) {
  for (let runde = 0; runde < RUNDEN_DER_DATENBANK; runde += 1) await sql("SELECT 1");
}

export async function bisAngehalten(halt, vorgang) {
  const vorzeitig = vorgang.then(
    () => "fertig",
    (fehler) => fehler.message,
  );
  const zuerst = await Promise.race([halt.angekommen.then(() => null), vorzeitig]);
  assert.equal(zuerst, null, `Testaufbau: der Schreibvorgang endete vor der Haltestelle: ${zuerst}`);
}

export function ohneZuWarten(vorgang, meldung) {
  const bisZumAbbruch = (abbruch) =>
    new Promise((_erfuellen, ablehnen) => {
      abbruch.addEventListener("abort", () => ablehnen(new assert.AssertionError({ message: meldung })), { once: true });
    });
  return warteAuf(() => meldung, (abbruch) => Promise.race([vorgang, bisZumAbbruch(abbruch)]));
}

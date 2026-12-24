import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import pg from "pg";
import { BOOTSTRAP_TENANT_ID, KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { poolAufPglite, serverImportieren } from "../abrechnung/server-mit-testdatenbank.js";
import { neueHermesDatenbank } from "../pg-helpers.js";
import { auftraegeBedienen, uhrAuftraege } from "./auftraege-bedienen.js";
import { starteElternwaechter } from "./elternwaechter.mjs";
import { leseBestand, saeeBestand } from "./pglite-bestand.js";
import { SITZUNG_BELEGT } from "./postgres-datenbank.js";
import { aenderungAnEltern, meldeNachSchreiben } from "../helpers/speicher-aenderung-melden.js";

const ROLLE = "hermes_dienst";
const POOL_GETEILT = process.env.HERMES_PGLITE_POOL_GETEILT === "1";
const KOPIE_FRIST_MS = 10_000;

async function rolleEinrichten(db) {
  await db.exec(`CREATE ROLE ${ROLLE} NOLOGIN NOSUPERUSER NOBYPASSRLS;
    GRANT USAGE, CREATE ON SCHEMA public TO ${ROLLE};
    GRANT ALL ON ALL TABLES IN SCHEMA public TO ${ROLLE};
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO ${ROLLE};
    SET ROLE ${ROLLE};`);
}

async function inEigenerSitzung(pool, arbeit) {
  const verbindung = await pool.connect();
  try {
    return await arbeit();
  } finally {
    verbindung.release();
  }
}

async function alsEigentuemer(db, arbeit) {
  await db.exec("RESET ROLE");
  try {
    return await arbeit();
  } finally {
    await db.exec(`SET ROLE ${ROLLE}`);
  }
}

async function kopieren({ db, pool }, kopie) {
  const frist = AbortSignal.timeout(KOPIE_FRIST_MS);
  for (;;) {
    try {
      return await inEigenerSitzung(pool, () => alsEigentuemer(db, kopie));
    } catch (fehler) {
      const hermesArbeitetInDerGeteiltenSitzung = POOL_GETEILT && fehler.code === SITZUNG_BELEGT;
      if (!hermesArbeitetInDerGeteiltenSitzung || frist.aborted) throw fehler;
    }
  }
}

function alsDienst(db, { mandant, text, werte }) {
  return db.transaction(async (transaktion) => {
    if (mandant !== undefined) await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [mandant]);
    const { rows } = await transaktion.query(text, werte);
    await transaktion.rollback();
    return { rows };
  });
}

const beobachter = new Map();
const melden = aenderungAnEltern(process);
const gezaehlteAnfrageMelden = aenderungAnEltern(process, Object.freeze({ art: "aenderung", quelle: "anfragen" }));
const stoerung = { muster: null, weise: null, haengt: null, freigeben: null, gehalten: 0 };
const speicherHalt = { kontext: new AsyncLocalStorage(), tor: null, erreicht: null, freigeben: null, gespeichert: null };
const zugriffe = Object.assign(new EventEmitter(), { offen: 0 });
let abfragen = 0;
let bereitGemeldet = false;
const nachBereitMelden = () => {
  if (bereitGemeldet) melden();
};

function zaehlen(text, werte) {
  const treffer = [...beobachter.values()].filter(({ muster, wert }) => muster.test(String(text)) && (werte ?? []).includes(wert));
  for (const eintrag of treffer) eintrag.anzahl += 1;
  if (treffer.length > 0) gezaehlteAnfrageMelden();
}

function zugriffBeginnen() {
  zugriffe.offen += 1;
  let beendet = false;
  return () => {
    if (beendet) return;
    beendet = true;
    zugriffe.offen -= 1;
    zugriffe.emit("geaendert");
  };
}

const naechsteRunde = () => new Promise(setImmediate);
const testHaeltAnfragenFest = () => stoerung.gehalten > 0;

async function keineLesefristDurchUhrsprungAusloesen() {
  await naechsteRunde();
  while (zugriffe.offen > 0 && !testHaeltAnfragenFest()) {
    await once(zugriffe, "geaendert");
    await naechsteRunde();
  }
}

function anfragenBeobachten() {
  const Unbeobachtet = pg.Pool;
  pg.Pool = class BeobachteterPool extends Unbeobachtet {
    async connect() {
      if (speicherHalt.tor && speicherHalt.kontext.getStore()) {
        speicherHalt.erreicht();
        await speicherHalt.tor;
      }
      const beenden = zugriffBeginnen();
      const verbindung = await super.connect().catch((fehler) => {
        beenden();
        throw fehler;
      });
      const abfrage = meldeNachSchreiben((text, werte) => verbindung.query(text, werte), nachBereitMelden);
      return {
        ...verbindung,
        release: (...werte) => {
          verbindung.release(...werte);
          beenden();
        },
        query: async (text, werte) => {
          abfragen += 1;
          zaehlen(text, werte);
          if (stoerung.muster?.test(String(text))) {
            if (stoerung.weise === "fehler") throw new Error("Testaufbau: Anfrage gestoert");
            stoerung.gehalten += 1;
            zugriffe.emit("geaendert");
            gezaehlteAnfrageMelden();
            await stoerung.haengt;
          }
          return abfrage(text, werte);
        },
      };
    }
  };
  return Unbeobachtet;
}

async function serverMitStartabfragen() {
  const echtesListen = http.Server.prototype.listen;
  let startabfragen = 0;
  http.Server.prototype.listen = function listenNachStartabfragen(...args) {
    startabfragen = abfragen;
    return echtesListen.apply(this, args);
  };
  try {
    const server = await serverImportieren();
    return { server, startabfragen };
  } finally {
    http.Server.prototype.listen = echtesListen;
  }
}

async function offeneSchreibvorgaengeAbwarten() {
  const { schreibvorgaengeAbwarten } = await import("../../src/store.js");
  await Promise.allSettled([schreibvorgaengeAbwarten()]);
}

const AUFTRAEGE = Object.freeze({
  sql: ({ db, pool }, { text, werte }) =>
    inEigenerSitzung(pool, () => alsEigentuemer(db, async () => ({ rows: (await db.query(text, werte)).rows }))),
  sqlAlsHermes: ({ db, pool }, auftrag) => inEigenerSitzung(pool, () => alsDienst(db, auftrag)),
  async abbild({ db, pool }, { datei }) {
    await offeneSchreibvorgaengeAbwarten();
    const abzug = await kopieren({ db, pool }, () => db.dumpDataDir("none"));
    fs.writeFileSync(datei, Buffer.from(await abzug.arrayBuffer()));
    return datei;
  },
  async abschlussAbwarten() {
    const { abrechnungsverfolgung } = await import("../../src/server.js");
    if (!abrechnungsverfolgung) return { gewartet: false };
    await abrechnungsverfolgung.warteAufOffeneAbrechnungen();
    return { gewartet: true };
  },
  async leseSpeicher({ db, pool }) {
    await offeneSchreibvorgaengeAbwarten();
    return inEigenerSitzung(pool, () => leseBestand(db));
  },
  ...uhrAuftraege({ vorDemSprung: keineLesefristDurchUhrsprungAusloesen }),
  async anfragenZaehlen(_datenbank, { kennung, muster, wert }) {
    beobachter.set(kennung, { muster: new RegExp(muster), wert, anzahl: 0 });
    return kennung;
  },
  async anfragenGezaehlt(_datenbank, { kennung }) {
    return beobachter.get(kennung).anzahl;
  },
  async anfragenStoeren(_datenbank, { muster, weise }) {
    stoerung.haengt = new Promise((erfuellen) => {
      stoerung.freigeben = erfuellen;
    });
    Object.assign(stoerung, { muster: new RegExp(muster), weise });
    return true;
  },
  async anfragenGehalten() {
    return stoerung.gehalten;
  },
  async anfragenFreigeben() {
    stoerung.freigeben?.();
    Object.assign(stoerung, { muster: null, weise: null, haengt: null, freigeben: null, gehalten: 0 });
    return true;
  },
  async speichernAnhalten() {
    const { setKycLevel } = await import("../../src/store.js");
    const erreicht = new Promise((erfuellen) => {
      speicherHalt.erreicht = erfuellen;
    });
    speicherHalt.tor = new Promise((erfuellen) => {
      speicherHalt.freigeben = erfuellen;
    });
    speicherHalt.gespeichert = speicherHalt.kontext.run(true, () => setKycLevel(BOOTSTRAP_TENANT_ID, KYC_LEVEL.ID_VERIFIED));
    await erreicht;
    return true;
  },
  async speichernFreigeben() {
    speicherHalt.tor = null;
    speicherHalt.freigeben?.();
    await speicherHalt.gespeichert;
    return true;
  },
});

async function starten() {
  const bestellt = once(process, "message");
  process.send({ art: "wartet" });
  const [{ bestand, vorStart = [] }] = await bestellt;
  const db = await neueHermesDatenbank();
  await saeeBestand(db, bestand);
  for (const { text, werte } of vorStart) await db.query(text, werte);
  await rolleEinrichten(db);
  poolAufPglite(db, { exklusiv: !POOL_GETEILT });
  const Unbeobachtet = anfragenBeobachten();
  const { server, startabfragen } = await serverMitStartabfragen();
  auftraegeBedienen(AUFTRAEGE, { db, pool: new Unbeobachtet() });
  process.send({ art: "bereit", port: server.address().port, startabfragen });
  bereitGemeldet = true;
}

starteElternwaechter({ sanft: true });

starten().catch((fehler) => {
  process.send({ art: "fehler", meldung: fehler.message }, () => process.exit(1));
});

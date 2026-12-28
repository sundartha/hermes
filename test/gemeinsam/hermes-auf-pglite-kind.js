import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import pg from "pg";
import { BOOTSTRAP_TENANT_ID, KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { poolAufPglite, serverImportieren } from "../abrechnung/server-mit-testdatenbank.js";
import { HERMES_VERBINDUNGEN, neueHermesDatenbank } from "../pg-helpers.js";
import { hermesVerbindungUhrStellen } from "../pglite-helfer.js";
import { haeltGeradeAntworten, haltAnzahl, haltFreigeben, halteEreignisse, poolMitAntwortHalt } from "./antwort-halt.js";
import { auftraegeBedienen, hintergrundAuftraege, uhrAuftraege } from "./auftraege-bedienen.js";
import { starteElternwaechter } from "./elternwaechter.mjs";
import { keineLesefristDurchUhrsprungAusloesen, offeneZugriffeNeuPruefen, zugriffZaehlen } from "./offene-zugriffe.js";
import { leseBestand, saeeBestand } from "./pglite-bestand.js";
import { mitEigenenRollen } from "./postgres-datenbank.js";
import { aenderungAnEltern, meldeNachSchreiben } from "../helpers/speicher-aenderung-melden.js";

const ROLLE = "hermes_dienst";
const AUF_POSTGRES = process.env.HERMES_TESTDATENBANK === "postgres";
const ZUGRIFF_FRIST_IM_TEST_MS = 120_000;
const ABBILD_KENNUNG = "hermes-testdatenbank-auf-postgres:";

const ROLLE_ANLEGEN = `CREATE ROLE ${ROLLE} NOLOGIN NOSUPERUSER NOBYPASSRLS CREATEROLE;
    GRANT USAGE, CREATE ON SCHEMA public TO ${ROLLE};
    GRANT ALL ON ALL TABLES IN SCHEMA public TO ${ROLLE};
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO ${ROLLE};`;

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

const kopieren = ({ db, pool }, kopie) => inEigenerSitzung(pool, () => alsEigentuemer(db, kopie));

function alsDienst(db, { mandant, text, werte }, rolleSetzen) {
  return db.transaction(async (transaktion) => {
    if (rolleSetzen) await transaktion.query(`SET LOCAL ROLE ${ROLLE}`);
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
const start = Object.assign(new EventEmitter(), { laeuft: true, abfragen: 0, offen: 0 });
let bereitGemeldet = false;
const nachBereitMelden = () => {
  if (bereitGemeldet) melden();
};

function zaehlen(text, werte) {
  const treffer = [...beobachter.values()].filter(({ muster, wert }) => muster.test(String(text)) && (wert === undefined || (werte ?? []).flat().includes(wert)));
  for (const eintrag of treffer) eintrag.anzahl += 1;
  if (treffer.length > 0) gezaehlteAnfrageMelden();
}

function zugriffBeginnen() {
  const imStart = start.laeuft;
  const zugriffBeenden = zugriffZaehlen();
  if (imStart) start.offen += 1;
  const beenden = () => {
    if (!zugriffBeenden() || !imStart) return;
    start.offen -= 1;
    start.emit("geaendert");
  };
  return { imStart, beenden };
}

async function startzugriffeAbwarten() {
  while (start.offen > 0) await once(start, "geaendert");
}

const testHaeltAnfragenFest = () => stoerung.gehalten > 0 || haeltGeradeAntworten();

halteEreignisse.on("aenderung", () => {
  offeneZugriffeNeuPruefen();
  gezaehlteAnfrageMelden();
});

function anfragenBeobachten(vorDemAusleihen) {
  const Unbeobachtet = pg.Pool;
  pg.Pool = class BeobachteterPool extends Unbeobachtet {
    async connect() {
      if (speicherHalt.tor && speicherHalt.kontext.getStore()) {
        speicherHalt.erreicht();
        await speicherHalt.tor;
      }
      const { imStart, beenden } = zugriffBeginnen();
      const verbindung = await super.connect().catch((fehler) => {
        beenden();
        throw fehler;
      });
      const senden = verbindung.query.bind(verbindung);
      const eigeneAbfrage = Object.getOwnPropertyDescriptor(verbindung, "query");
      const loslassen = verbindung.release;
      await vorDemAusleihen(verbindung, senden).catch((fehler) => {
        loslassen(fehler);
        beenden();
        throw fehler;
      });
      const abfrage = meldeNachSchreiben(senden, nachBereitMelden);
      verbindung.release = (...werte) => {
        if (eigeneAbfrage) Object.defineProperty(verbindung, "query", eigeneAbfrage);
        else delete verbindung.query;
        verbindung.release = loslassen;
        loslassen(...werte);
        beenden();
      };
      verbindung.query = async (text, werte) => {
        if (imStart) start.abfragen += 1;
        zaehlen(text, werte);
        if (stoerung.muster?.test(String(text))) {
          if (stoerung.weise === "fehler") throw new Error("Testaufbau: Anfrage gestoert");
          stoerung.gehalten += 1;
          offeneZugriffeNeuPruefen();
          gezaehlteAnfrageMelden();
          await stoerung.haengt;
        }
        return abfrage(text, werte);
      };
      return verbindung;
    }
  };
  return Unbeobachtet;
}

async function serverMitStartabfragen() {
  const echtesListen = http.Server.prototype.listen;
  http.Server.prototype.listen = function listenNachStartabfragen(...args) {
    start.laeuft = false;
    return echtesListen.apply(this, args);
  };
  try {
    const server = await serverImportieren();
    await startzugriffeAbwarten();
    return { server, startabfragen: start.abfragen };
  } finally {
    http.Server.prototype.listen = echtesListen;
  }
}

async function offeneSchreibvorgaengeAbwarten() {
  const { schreibvorgaengeAbwarten } = await import("../../src/store/eingang.js");
  await Promise.allSettled([schreibvorgaengeAbwarten()]);
}

const AUF_PGLITE_AUFTRAEGE = Object.freeze({
  sql: ({ db, pool }, { text, werte }) =>
    inEigenerSitzung(pool, () => alsEigentuemer(db, async () => ({ rows: (await db.query(text, werte)).rows }))),
  sqlAlsHermes: ({ db, pool }, auftrag) => inEigenerSitzung(pool, () => alsDienst(db, auftrag, false)),
  async abbild({ db, pool }, { datei }) {
    await offeneSchreibvorgaengeAbwarten();
    const abzug = await kopieren({ db, pool }, () => db.dumpDataDir("none"));
    fs.writeFileSync(datei, Buffer.from(await abzug.arrayBuffer()));
    return datei;
  },
  async leseSpeicher({ db, pool }) {
    await offeneSchreibvorgaengeAbwarten();
    return inEigenerSitzung(pool, () => leseBestand(db));
  },
});

const AUF_POSTGRES_AUFTRAEGE = Object.freeze({
  sql: async ({ db }, { text, werte }) => ({ rows: (await db.query(text, werte)).rows }),
  sqlAlsHermes: ({ db }, auftrag) => alsDienst(db, auftrag, true),
  async abbild({ db }, { datei }) {
    await offeneSchreibvorgaengeAbwarten();
    fs.writeFileSync(datei, `${ABBILD_KENNUNG}${new URL(await db.adresse()).pathname.slice(1)}`);
    return datei;
  },
  async leseSpeicher({ db }) {
    await offeneSchreibvorgaengeAbwarten();
    return leseBestand(db);
  },
});

const GEMEINSAME_AUFTRAEGE = Object.freeze({
  ...hintergrundAuftraege,
  ...uhrAuftraege({ vorDemSprung: () => keineLesefristDurchUhrsprungAusloesen({ nichtLaengerWarten: testHaeltAnfragenFest }) }),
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
  async preislisteStand() {
    const { preisliste } = await import("../../src/store/eingang.js");
    return preisliste.stand();
  },
  async preisJeMinute(_datenbank, { von, nach }) {
    const { preisliste } = await import("../../src/store/eingang.js");
    return preisliste.preisJeMinute({ von, nach });
  },
  haltAnzahl: async (_datenbank, { name }) => haltAnzahl(name),
  async haltFreigeben(_datenbank, { name }) {
    haltFreigeben(name);
    return true;
  },
  async ueberHermesVerbindung(_datenbank, { anweisungen }) {
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const verbindung = await pool.connect();
    const antworten = [];
    try {
      for (const text of anweisungen) antworten.push(await verbindung.query(text).then(({ rows }) => rows, (fehler) => fehler.message));
    } finally {
      verbindung.release();
      await pool.end();
    }
    return antworten;
  },
  async speichernAnhalten() {
    const { setKycLevel } = await import("../../src/store/eingang.js");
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

const nichtsVorDemAusleihen = async () => undefined;

const AUF_PGLITE_WEG = Object.freeze({
  auftraege: AUF_PGLITE_AUFTRAEGE,
  async verbinden(db) {
    await db.exec(`${ROLLE_ANLEGEN} SET ROLE ${ROLLE};`);
    poolAufPglite(db);
    const Unbeobachtet = anfragenBeobachten(nichtsVorDemAusleihen);
    return { db, pool: new Unbeobachtet() };
  },
});

async function hermesAufDieTestdatenbankLenken(db) {
  const adresse = new URL(await db.adresse());
  const zeitzone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  adresse.searchParams.set("options", `-c role=${ROLLE} -c TimeZone=${zeitzone}`);
  adresse.searchParams.set("application_name", HERMES_VERBINDUNGEN);
  process.env.DATABASE_URL = adresse.href;
  const { config } = await import("../../src/config.ts");
  config.store.databaseUrl = adresse.href;
}

function hermesWechseltInDieRollenDerTestdatenbank() {
  class ClientMitEigenenRollen extends pg.Client {
    query(text, ...rest) {
      return super.query(typeof text === "string" ? mitEigenenRollen(text, this.database) : text, ...rest);
    }
  }
  const Echt = pg.Pool;
  pg.Pool = class PoolMitEigenenRollen extends Echt {
    constructor(optionen) {
      super({ ...optionen, Client: ClientMitEigenenRollen });
    }
  };
}

async function echteDatenbankfristAusschalten() {
  if (process.env.WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS) return;
  const { config } = await import("../../src/config.ts");
  config.store.webhookZustellungZugriffFristMs = ZUGRIFF_FRIST_IM_TEST_MS;
}

const AUF_POSTGRES_WEG = Object.freeze({
  auftraege: AUF_POSTGRES_AUFTRAEGE,
  async verbinden(db) {
    await db.exec(ROLLE_ANLEGEN);
    await hermesAufDieTestdatenbankLenken(db);
    hermesWechseltInDieRollenDerTestdatenbank();
    poolMitAntwortHalt();
    anfragenBeobachten(hermesVerbindungUhrStellen);
    return { db };
  },
});

async function starten() {
  const bestellt = once(process, "message");
  process.send({ art: "wartet" });
  const [{ bestand, vorStart = [] }] = await bestellt;
  const db = await neueHermesDatenbank();
  await saeeBestand(db, bestand);
  for (const { text, werte } of vorStart) await db.query(text, werte);
  const { auftraege, verbinden } = AUF_POSTGRES ? AUF_POSTGRES_WEG : AUF_PGLITE_WEG;
  const datenbank = await verbinden(db);
  await echteDatenbankfristAusschalten();
  const { server, startabfragen } = await serverMitStartabfragen();
  auftraegeBedienen({ ...GEMEINSAME_AUFTRAEGE, ...auftraege }, datenbank);
  process.send({ art: "bereit", port: server.address().port, startabfragen });
  bereitGemeldet = true;
}

starteElternwaechter({ sanft: true });

starten().catch((fehler) => {
  process.send({ art: "fehler", meldung: fehler.message }, () => process.exit(1));
});

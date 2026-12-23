import { AsyncLocalStorage } from "node:async_hooks";
import { once } from "node:events";
import fs from "node:fs";
import pg from "pg";
import { poolAufPglite, serverImportieren } from "../abrechnung/server-mit-testdatenbank.js";
import { neueHermesDatenbank } from "../pg-helpers.js";
import { starteElternwaechter } from "./elternwaechter.mjs";
import { leseBestand, saeeBestand } from "./pglite-bestand.js";
import { aenderungAnEltern, meldeNachSchreiben } from "../helpers/speicher-aenderung-melden.js";

const ROLLE = "hermes_dienst";
const POOL_GETEILT = process.env.HERMES_PGLITE_POOL_GETEILT === "1";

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
const stoerung = { muster: null, weise: null, haengt: null, freigeben: null };
const speicherHalt = { kontext: new AsyncLocalStorage(), tor: null, erreicht: null, freigeben: null, gespeichert: null };
let bereitGemeldet = false;
const nachBereitMelden = () => {
  if (bereitGemeldet) melden();
};

function zaehlen(text, werte) {
  const treffer = [...beobachter.values()].filter(({ muster, wert }) => muster.test(String(text)) && (werte ?? []).includes(wert));
  for (const eintrag of treffer) eintrag.anzahl += 1;
  if (treffer.length > 0) gezaehlteAnfrageMelden();
}

function anfragenBeobachten() {
  const Unbeobachtet = pg.Pool;
  pg.Pool = class BeobachteterPool extends Unbeobachtet {
    async connect() {
      if (speicherHalt.tor && speicherHalt.kontext.getStore()) {
        speicherHalt.erreicht();
        await speicherHalt.tor;
      }
      const verbindung = await super.connect();
      const abfrage = meldeNachSchreiben((text, werte) => verbindung.query(text, werte), nachBereitMelden);
      return {
        ...verbindung,
        query: async (text, werte) => {
          zaehlen(text, werte);
          if (stoerung.muster?.test(String(text))) {
            if (stoerung.weise === "fehler") throw new Error("Testaufbau: Anfrage gestoert");
            await stoerung.haengt;
          }
          return abfrage(text, werte);
        },
      };
    }
  };
  return Unbeobachtet;
}

const AUFTRAEGE = Object.freeze({
  sql: ({ db, pool }, { text, werte }) =>
    inEigenerSitzung(pool, () => alsEigentuemer(db, async () => ({ rows: (await db.query(text, werte)).rows }))),
  sqlAlsHermes: ({ db, pool }, auftrag) => inEigenerSitzung(pool, () => alsDienst(db, auftrag)),
  async abbild({ db, pool }, { datei }) {
    const { drainFlushes } = await import("../../src/store.js");
    await drainFlushes();
    const abzug = await inEigenerSitzung(pool, () => alsEigentuemer(db, () => db.dumpDataDir("none")));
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
    const { drainFlushes } = await import("../../src/store.js");
    await drainFlushes();
    return leseBestand(await inEigenerSitzung(pool, () => alsEigentuemer(db, () => db.clone())));
  },
  async uhrAnhalten() {
    const { steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
    steuereTestUhr({ art: "anhalten" });
  },
  async uhrVorstellen(_datenbank, { ms }) {
    const { steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
    steuereTestUhr({ art: "vorstellen", ms });
  },
  async uhrStellen(_datenbank, { zeitpunkt }) {
    const { jetztMs, steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
    steuereTestUhr({ art: "anhalten" });
    steuereTestUhr({ art: "vorstellen", ms: Date.parse(zeitpunkt) - jetztMs() });
  },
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
  async anfragenFreigeben() {
    stoerung.freigeben?.();
    Object.assign(stoerung, { muster: null, weise: null, haengt: null, freigeben: null });
    return true;
  },
  async speichernAnhalten() {
    const { save } = await import("../../src/store.js");
    const erreicht = new Promise((erfuellen) => {
      speicherHalt.erreicht = erfuellen;
    });
    speicherHalt.tor = new Promise((erfuellen) => {
      speicherHalt.freigeben = erfuellen;
    });
    speicherHalt.gespeichert = speicherHalt.kontext.run(true, () => save());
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

function bediene(datenbank) {
  process.on("message", ({ id, art, ...auftrag }) => {
    AUFTRAEGE[art](datenbank, auftrag).then(
      (ergebnis) => process.send({ id, ergebnis }),
      (fehler) => process.send({ id, fehler: fehler.message }),
    );
  });
}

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
  const server = await serverImportieren();
  bediene({ db, pool: new Unbeobachtet() });
  process.send({ art: "bereit", port: server.address().port });
  bereitGemeldet = true;
}

starteElternwaechter({ sanft: true });

starten().catch((fehler) => {
  process.send({ art: "fehler", meldung: fehler.message }, () => process.exit(1));
});

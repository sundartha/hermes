import fs from "node:fs";
import pg from "pg";

import { angehalteneZeit, jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { starteElternwaechter } from "../gemeinsam/elternwaechter.mjs";
import { pgliteAenderungen } from "../gemeinsam/pglite-instanz.js";
import { aenderungAnEltern } from "../helpers/speicher-aenderung-melden.js";
import { aufraeumenVormerken } from "../pglite-helfer.js";
import { liesAlsMandant } from "./nachbuchlauf-hilfen.js";
import { poolAufPglite, serverImportieren } from "./server-mit-testdatenbank.js";

starteElternwaechter({ sanft: true });
pgliteAenderungen.on("aenderung", aenderungAnEltern(process));

const abzugLesen = new Blob([fs.readFileSync(process.argv[2])]);
const db = await aufraeumenVormerken()(abzugLesen);
await db.exec("SET ROLE migrations_rolle");
poolAufPglite(db);
const pool = new pg.Pool();

const AUFTRAEGE = Object.freeze({
  lies: (auftrag) => liesAlsMandant(db, auftrag),
  fuehreAus: ({ text }) => db.exec(text),
  async zieheAb({ ziel }) {
    const abzug = await db.dumpDataDir("none");
    fs.writeFileSync(ziel, Buffer.from(await abzug.arrayBuffer()));
  },
  uhrStellen({ zeitpunkt }) {
    steuereTestUhr({ art: "anhalten" });
    steuereTestUhr({ art: "vorstellen", ms: Date.parse(zeitpunkt) - jetztMs() });
    return angehalteneZeit();
  },
  uhrVorstellen({ ms }) {
    steuereTestUhr({ art: "vorstellen", ms });
    return angehalteneZeit();
  },
});

async function inEigenerSitzung(auftrag) {
  const verbindung = await pool.connect();
  try {
    return await AUFTRAEGE[auftrag.art](auftrag);
  } finally {
    verbindung.release();
  }
}

process.on("message", (auftrag) => {
  inEigenerSitzung(auftrag).then(
    (ergebnis) => process.send({ ergebnis: ergebnis ?? null }),
    (fehler) => process.send({ fehler: fehler.message }),
  );
});

await serverImportieren();

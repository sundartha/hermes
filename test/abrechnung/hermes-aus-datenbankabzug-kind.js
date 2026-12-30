import fs from "node:fs";
import pg from "pg";

import { starteElternwaechter } from "../gemeinsam/elternwaechter.mjs";
import { testdatenbankAenderungen } from "../gemeinsam/testdatenbank-instanz.js";
import { aenderungAnEltern } from "../helpers/speicher-aenderung-melden.js";
import { aufraeumenVormerken } from "../testdatenbank.js";
import { liesAlsMandant } from "./nachbuchlauf-hilfen.js";
import { poolAufTestdatenbank, serverImportieren } from "./server-mit-testdatenbank.js";

starteElternwaechter({ sanft: true });
testdatenbankAenderungen.on("aenderung", aenderungAnEltern(process));

const abzugLesen = new Blob([fs.readFileSync(process.argv[2])]);
const db = await aufraeumenVormerken()(abzugLesen);
await db.exec("SET ROLE migrations_rolle");
poolAufTestdatenbank(db);
const pool = new pg.Pool();

const AUFTRAEGE = Object.freeze({
  lies: (auftrag) => liesAlsMandant(db, auftrag),
  fuehreAus: ({ text }) => db.exec(text),
  async zieheAb({ ziel }) {
    const abzug = await db.dumpDataDir("none");
    fs.writeFileSync(ziel, Buffer.from(await abzug.arrayBuffer()));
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

process.on("message", ({ id, ...auftrag }) => {
  inEigenerSitzung(auftrag).then(
    (ergebnis) => process.send({ id, ergebnis: ergebnis ?? null }),
    (fehler) => process.send({ id, fehler: fehler.message }),
  );
});

await serverImportieren();

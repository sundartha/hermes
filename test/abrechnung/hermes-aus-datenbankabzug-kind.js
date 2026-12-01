import fs from "node:fs";
import pg from "pg";

import { starteElternwaechter } from "../gemeinsam/elternwaechter.mjs";
import { aufraeumenVormerken } from "../pglite-helfer.js";
import { poolAufPglite, serverImportieren } from "./server-mit-testdatenbank.js";

starteElternwaechter({ sanft: true });

const abzugLesen = new Blob([fs.readFileSync(process.argv[2])]);
const db = await aufraeumenVormerken()(abzugLesen);
await db.exec("SET ROLE migrations_rolle");
poolAufPglite(db);
const pool = new pg.Pool();

const AUFTRAEGE = Object.freeze({
  lies: ({ mandant, text, werte }) =>
    db.transaction(async (transaktion) => {
      await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [mandant]);
      return (await transaktion.query(text, werte)).rows;
    }),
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

process.on("message", (auftrag) => {
  inEigenerSitzung(auftrag).then(
    (ergebnis) => process.send({ ergebnis }),
    (fehler) => process.send({ fehler: fehler.message }),
  );
});

await serverImportieren();

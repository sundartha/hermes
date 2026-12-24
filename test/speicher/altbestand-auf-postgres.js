import { adresseFuer, mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { saeeBestand } from "../gemeinsam/pglite-bestand.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { migrationenStarten } from "../pg-helpers.js";

const alsTestdatenbank = (verbindung) => {
  const db = {
    query: (text, werte) => verbindung.query(text, werte),
    exec: (text) => verbindung.query(text),
    close: async () => {},
  };
  const transaction = async (arbeit) => {
    await db.exec("BEGIN");
    return arbeit({ ...db, rollback: () => db.exec("ROLLBACK") });
  };
  return { ...db, transaction };
};

export async function altbestandAnlegen(t, { seed, alsHermes = [], alsVerwaltung = [] }) {
  const mitRolle = await echteDatenbankMitRolle(t);
  if (!mitRolle) return null;
  const db = { ...mitRolle, verwaltung: adresseFuer(process.env[POSTGRES_VARIABLE], new URL(mitRolle.adresse).pathname.slice(1)) };
  await mitVerbindung(db.adresse, async (hermes) => {
    await migrationenStarten(alsTestdatenbank(hermes));
    for (const { text, werte } of alsHermes) await hermes.query(text, werte);
  });
  await mitVerbindung(db.verwaltung, async (verwaltung) => {
    await saeeBestand(alsTestdatenbank(verwaltung), seed);
    for (const { text, werte } of alsVerwaltung) await verwaltung.query(text, werte);
  });
  return db;
}

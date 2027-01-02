import { mitSchritten } from "../../src/store/eingang.ts";

export function runnerMitAbrissBeimZuruecknehmen(db, verworfen) {
  const client = {
    query: async (text, werte) => {
      const antwort = await db.query(text, werte);
      if (text === "ROLLBACK") throw new Error("Verbindung beim Zuruecknehmen abgerissen");
      return antwort;
    },
    exec: (sql) => db.exec(sql),
  };
  return mitSchritten({ withClient: (arbeit) => arbeit(client, (fehler) => verworfen.push(fehler.message)) });
}

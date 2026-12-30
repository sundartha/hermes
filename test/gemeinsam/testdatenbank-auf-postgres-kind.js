import { neueTestdatenbank } from "../testdatenbank.js";

let db = null;

const AUFTRAEGE = {
  async oeffnen() {
    db = await neueTestdatenbank();
  },
  abfragen: async ({ text }) => (await db.query(text)).rows,
  ausfuehren: async ({ text }) => {
    await db.exec(text);
  },
  schliessen: () => db.close(),
  beenden: () => db.close(),
};

process.on("message", async ({ id, art, ...angaben }) => {
  try {
    process.send({ id, ergebnis: await AUFTRAEGE[art](angaben) });
  } catch (fehler) {
    process.send({ id, fehler: fehler.stack });
  }
  if (art === "beenden") process.disconnect();
});
process.send({ bereit: true });

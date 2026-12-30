import assert from "node:assert/strict";
import { test } from "node:test";

import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { zweiProzesseAnAdresse } from "../gemeinsam/zwei-prozesse-an-adresse.js";
import { warteBis } from "../pg-helpers.js";
import { bestandUeber, LAUF } from "./kundenkennzahlen-hermes.js";

const ZEITGRENZE = { timeout: 180_000 };
const MITTWOCH_DANACH = "2027-01-13T10:00:00.000Z";
const ZEILEN_SQL = "SELECT zeitraum::text AS woche, zaehler::int AS zaehler, nenner::int AS nenner FROM kundenkennzahl WHERE kennzahl = 'kunden_mit_ergebnis'";

test("Halten zwei Server dieselbe Woche gleichzeitig fest, enden beide ohne Fehler, und die Woche steht einmal da", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const { a, b } = await zweiProzesseAnAdresse(t, db.adresse);
  for (const server of [a, b]) {
    await server.hintergrund.abwarten();
    await server.hintergrund.anhalten();
    await server.uhr.stellen(MITTWOCH_DANACH);
  }
  await mitVerbindung(db.adresse, async (verbindung) => {
    await verbindung.query("SELECT set_config('app.current_tenant', 'kunde-gemeinsam', false)");
    const bestand = bestandUeber((text, werte) => verbindung.query(text, werte));
    await bestand.legeZahlendenKundenAn("kunde-gemeinsam");
    await bestand.legeAnrufAn("anruf-gemeinsam", "kunde-gemeinsam");
    const sperren = await sperrAenderungen(t, db.adresse);

    await verbindung.query("BEGIN");
    await verbindung.query("LOCK TABLE kundenkennzahl IN EXCLUSIVE MODE");
    const laeufe = Promise.all([a.hintergrund.starte(LAUF), b.hintergrund.starte(LAUF)]);
    const beideWollenSchreiben = warteBis(t, { quellen: [sperren] }, async () => (await sperren.wartendeHinter(verbindung.processID)).length === 2);
    await Promise.race([beideWollenSchreiben, laeufe]);
    await verbindung.query("COMMIT");
    await laeufe;

    assert.deepEqual((await verbindung.query(ZEILEN_SQL)).rows, [{ woche: "2027-01-04", zaehler: 1, nenner: 1 }]);
  });
});

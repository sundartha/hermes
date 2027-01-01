import assert from "node:assert/strict";
import { test } from "node:test";

import { macheAbrechnungsdaten } from "../../src/billing/eingang.ts";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { liestUeber, mitschreibenderRunner, zugriffeDerAbfragen } from "../gemeinsam/abfrageplan.js";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";

const ZEITGRENZE = Object.freeze({ timeout: 180_000 });
const VIELE_PREISE_SQL = `INSERT INTO telnyx_preis (land, zielvorwahl, herkunft, mikro_usd, genau)
  SELECT 'DE', (49000000 + nummer)::text, '{}', 10000, false FROM generate_series(0, 199999) AS nummer`;

test("Bei 200.000 Preisen findet Hermes den Minutenpreis über den Index, ohne die ganze Tabelle zu lesen", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  await (await starteHermesAufEchtemPostgres(db.adresse)).stop();
  await mitVerbindung(db.adresse, async (verbindung) => {
    const { runner, gesendeteAbfragen } = mitschreibenderRunner(verbindung);
    const { preisliste } = macheAbrechnungsdaten({ runner, schreiber: runner });
    await verbindung.query(VIELE_PREISE_SQL);
    await verbindung.query("ANALYZE telnyx_preis");

    const { ergebnis, abfragen } = await gesendeteAbfragen(() => preisliste.preisJeMinute({ von: "+14155550100", nach: "+4900012345" }));

    assert.equal(ergebnis, 10_000, "der Preis steht in der Tabelle");
    liestUeber(await zugriffeDerAbfragen(verbindung, abfragen, "telnyx_preis"), "telnyx_preis_zielvorwahl_idx", "Minutenpreis");
  });
});

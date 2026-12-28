import assert from "node:assert/strict";
import { test } from "node:test";

import { makePostgresPreisliste } from "../../src/store/eingang.js";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { liestUeber, mitschreibenderRunner, zugriffeDerAbfragen } from "../gemeinsam/abfrageplan.js";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";

const ZEITGRENZE = Object.freeze({ timeout: 180_000 });
const PREISE = 200_000;

async function* vielePreiszeilen() {
  for (let nummer = 0; nummer < PREISE; nummer += 1) {
    yield { land: "DE", zielvorwahl: String(49_000_000 + nummer), herkunft: [], mikroUsd: 10_000, genau: false };
  }
}

test("Bei 200.000 Preisen findet Hermes den Minutenpreis über den Index, ohne die ganze Tabelle zu lesen", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  await (await starteHermesAufEchtemPostgres(db.adresse)).stop();
  await mitVerbindung(db.adresse, async (verbindung) => {
    const { runner, gesendeteAbfragen } = mitschreibenderRunner(verbindung);
    const preisliste = makePostgresPreisliste(runner);
    await preisliste.ladeInLeere({ link: "https://preise.example/liste.csv", preiszeilen: vielePreiszeilen() });
    await verbindung.query("ANALYZE telnyx_preis");

    const { ergebnis, abfragen } = await gesendeteAbfragen(() => preisliste.preisJeMinute({ von: "+14155550100", nach: "+4900012345" }));

    assert.equal(ergebnis, 10_000, "der Preis steht in der Tabelle");
    liestUeber(await zugriffeDerAbfragen(verbindung, abfragen, "telnyx_preis"), "telnyx_preis_zielvorwahl_idx", "Minutenpreis");
  });
});

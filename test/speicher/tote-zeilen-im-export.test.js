import assert from "node:assert/strict";
import { test } from "node:test";

import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { merkmaleVon, punkteVon, starteExport, zahl } from "../gemeinsam/tageszahlen-export.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";

const speicher = await import("../../src/store/eingang.js");

const ZEITGRENZE = { timeout: 120_000 };

const jeTabelle = (export_, name) => Object.fromEntries(punkteVon(export_, name).map((punkt) => [merkmaleVon(punkt).tabelle, zahl(punkt)]));

const gemeldet = (export_) => ({
  anteil: jeTabelle(export_, "hermes.db.rows.dead_share"),
  tot: jeTabelle(export_, "hermes.db.rows.dead"),
  zeilen: jeTabelle(export_, "hermes.db.rows.counted"),
});

async function legeTabelleAn(verbindung, name, zeilen) {
  await verbindung.query(`CREATE TABLE ${name} (wert int) WITH (autovacuum_enabled = false)`);
  await verbindung.query(`INSERT INTO ${name} SELECT generate_series(1, ${zeilen})`);
}

const uebertrageStatistik = (verbindung) => verbindung.query("SELECT pg_stat_force_next_flush()");

test("Werden alle 1.000 Zeilen einer Tabelle geändert, meldet der Export für sie 50 % tote Zeilen und für alle Tabellen zusammen 20 %, und nach dem Aufräumen durch Postgres 0 %", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  await mitVerbindung(db.adresse, (messende) =>
    mitVerbindung(db.adresse, async (schreibende) => {
      const runner = { withClient: (arbeit) => arbeit(messende, () => undefined) };
      const naechsterExport = await starteExport(t, { datenbankzustand: speicher.macheDatenbankzustand(runner) });
      await legeTabelleAn(schreibende, "geaendert", 1000);
      await legeTabelleAn(schreibende, "unberuehrt", 3000);

      await schreibende.query("UPDATE geaendert SET wert = wert + 1");
      await uebertrageStatistik(schreibende);
      const nachDemAendern = await naechsterExport();
      await schreibende.query("VACUUM geaendert");
      await uebertrageStatistik(schreibende);
      const nachDemAufraeumen = await naechsterExport();

      assert.deepEqual(
        gemeldet(nachDemAendern),
        {
          anteil: { "alle Tabellen": 0.2, "public.geaendert": 0.5 },
          tot: { "alle Tabellen": 1000, "public.geaendert": 1000 },
          zeilen: { "alle Tabellen": 5000, "public.geaendert": 2000 },
        },
        "nach dem Ändern",
      );
      assert.deepEqual(
        gemeldet(nachDemAufraeumen),
        { anteil: { "alle Tabellen": 0 }, tot: { "alle Tabellen": 0 }, zeilen: { "alle Tabellen": 4000 } },
        "nach dem Aufräumen",
      );
    }),
  );
});

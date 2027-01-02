import assert from "node:assert/strict";
import { test } from "node:test";

import { adresseFuer, mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { merkmaleVon, punkteVon, starteExport, zahl } from "../gemeinsam/tageszahlen-export.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";

const speicher = await import("../../src/store/eingang.ts");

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

function verliereStatistik(adresse) {
  const datenbank = new URL(adresse).pathname.slice(1);
  return mitVerbindung(adresseFuer(process.env[POSTGRES_VARIABLE], datenbank), (verwaltung) => verwaltung.query("SELECT pg_stat_reset()"));
}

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

test("Verliert Postgres seine Statistik, etwa nach einem Absturz, und werden danach 1.000 von 9.000 Zeilen einer Tabelle geändert, meldet der Export 10 % tote Zeilen und nicht 100 %", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  await mitVerbindung(db.adresse, (messende) =>
    mitVerbindung(db.adresse, async (schreibende) => {
      const runner = { withClient: (arbeit) => arbeit(messende, () => undefined) };
      const naechsterExport = await starteExport(t, { datenbankzustand: speicher.macheDatenbankzustand(runner) });
      await legeTabelleAn(schreibende, "gesund", 9000);
      await uebertrageStatistik(schreibende);
      await schreibende.query("VACUUM ANALYZE gesund");
      await uebertrageStatistik(schreibende);

      await verliereStatistik(db.adresse);
      await schreibende.query("UPDATE gesund SET wert = wert + 1 WHERE wert <= 1000");
      await uebertrageStatistik(schreibende);

      assert.deepEqual(gemeldet(await naechsterExport()), {
        anteil: { "alle Tabellen": 0.1, "public.gesund": 0.1 },
        tot: { "alle Tabellen": 1000, "public.gesund": 1000 },
        zeilen: { "alle Tabellen": 10_000, "public.gesund": 10_000 },
      });
    }),
  );
});

test("Ist eine Tabelle in Partitionen geteilt und als Ganzes analysiert, zählt der Export ihre Zeilen einmal: 2.000 tote von 10.000 sind 20 %", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  await mitVerbindung(db.adresse, (messende) =>
    mitVerbindung(db.adresse, async (schreibende) => {
      const runner = { withClient: (arbeit) => arbeit(messende, () => undefined) };
      const naechsterExport = await starteExport(t, { datenbankzustand: speicher.macheDatenbankzustand(runner) });
      await schreibende.query("CREATE TABLE geteilt (wert int) PARTITION BY RANGE (wert)");
      await schreibende.query("CREATE TABLE teil PARTITION OF geteilt DEFAULT WITH (autovacuum_enabled = false)");
      await schreibende.query("INSERT INTO geteilt SELECT generate_series(1, 8000)");
      await uebertrageStatistik(schreibende);
      await schreibende.query("ANALYZE geteilt");
      await schreibende.query("UPDATE geteilt SET wert = wert WHERE wert <= 2000");
      await uebertrageStatistik(schreibende);

      assert.deepEqual(gemeldet(await naechsterExport()), {
        anteil: { "alle Tabellen": 0.2, "public.teil": 0.2 },
        tot: { "alle Tabellen": 2000, "public.teil": 2000 },
        zeilen: { "alle Tabellen": 10_000, "public.teil": 10_000 },
      });
    }),
  );
});

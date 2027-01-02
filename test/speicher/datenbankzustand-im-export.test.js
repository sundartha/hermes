import assert from "node:assert/strict";
import { test } from "node:test";

import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { messwerte } from "../gemeinsam/otlp-empfaenger.js";
import { punkteVon, starteExport, zahl } from "../gemeinsam/tageszahlen-export.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";

const speicher = await import("../../src/store/eingang.ts");

const ZEITGRENZE = { timeout: 120_000 };
const BELEGT = "hermes.db.connections.used";
const GRENZE = "hermes.db.connections.limit";
const ALTER = "hermes.db.transaction.oldest_age";

function starteMessungUeber(t, verbindung) {
  const runner = { withClient: (arbeit) => arbeit(verbindung, () => undefined) };
  return starteExport(t, { datenbankzustand: speicher.macheDatenbankzustand?.(runner) });
}

const werteVon = (export_, name) => punkteVon(export_, name).map(zahl);

async function offenSeitSekunden(verbindung) {
  const { rows } = await verbindung.query("SELECT extract(epoch FROM clock_timestamp() - now())::float8 AS sekunden");
  return rows[0].sekunden;
}

async function exportMitOffenerTransaktion(naechsterExport, offene) {
  const vorher = await offenSeitSekunden(offene);
  const export_ = await naechsterExport();
  const nachher = await offenSeitSekunden(offene);
  const [alter] = werteVon(export_, ALTER);
  assert.ok(alter >= vorher && alter <= nachher, `Alter der offenen Transaktion: laut Postgres zwischen ${vorher} und ${nachher} Sekunden, gemeldet ${alter}`);
  return { alter, einheit: messwerte(export_)[ALTER].einheit };
}

test("Bleibt eine Transaktion offen, steigt ihr Alter im Export von Mal zu Mal, und nach ihrem COMMIT ist es 0", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  await mitVerbindung(db.adresse, (messende) =>
    mitVerbindung(db.adresse, async (offene) => {
      const naechsterExport = await starteMessungUeber(t, messende);
      await offene.query("BEGIN");

      const erster = await exportMitOffenerTransaktion(naechsterExport, offene);
      const zweiter = await exportMitOffenerTransaktion(naechsterExport, offene);
      await offene.query("COMMIT");
      const nachCommit = await naechsterExport();

      assert.equal(erster.einheit, "s", "Einheit des Alters");
      assert.ok(zweiter.alter > erster.alter, `Alter im zweiten Export: erwartet über ${erster.alter}, gemeldet ${zweiter.alter}`);
      assert.deepEqual(werteVon(nachCommit, ALTER), [0], "Alter nach dem COMMIT");
    }),
  );
});

test("Eine offene Transaktion in einer anderen Datenbank desselben Servers lässt das Alter bei 0", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const andere = new URL(db.adresse);
  andere.pathname = new URL(process.env[POSTGRES_VARIABLE]).pathname;
  await mitVerbindung(db.adresse, (messende) =>
    mitVerbindung(andere.href, async (fremde) => {
      const naechsterExport = await starteMessungUeber(t, messende);
      await fremde.query("BEGIN");

      assert.deepEqual(werteVon(await naechsterExport(), ALTER), [0]);
    }),
  );
});

async function mitGleichbleibendemStandDerVerbindungen(verbindung, arbeit) {
  await verbindung.query("BEGIN");
  try {
    return await arbeit();
  } finally {
    await verbindung.query("ROLLBACK");
  }
}

test("Belegte Verbindungen und Grenze im Export stimmen mit Postgres überein, auch wenn Verbindungen einer anderen Datenbankrolle gehören", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  await mitVerbindung(process.env[POSTGRES_VARIABLE], async (verwaltung) => {
    const naechsterExport = await starteMessungUeber(t, verwaltung);

    const { export_, lautPostgres } = await mitGleichbleibendemStandDerVerbindungen(verwaltung, async () => {
      await verwaltung.query(`SET LOCAL ROLE ${db.rolle}`);
      const gesendet = await naechsterExport();
      await verwaltung.query("RESET ROLE");
      const { rows } = await verwaltung.query(
        `SELECT count(*)::int AS belegt, current_setting('max_connections')::int AS grenze
         FROM pg_stat_activity WHERE backend_type = 'client backend'`,
      );
      return { export_: gesendet, lautPostgres: rows[0] };
    });

    assert.deepEqual({ belegt: werteVon(export_, BELEGT), grenze: werteVon(export_, GRENZE) }, { belegt: [lautPostgres.belegt], grenze: [lautPostgres.grenze] });
  });
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { LEBENSZEICHEN_TAKT_MS } from "../../src/begriffe/speicher.ts";
import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { gemeinsameUmgebung } from "../gemeinsam/zwei-prozesse.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";

const ZEITGRENZE_MS = 120_000;

async function mitOffenemSpeicher(t, lauf) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  Object.assign(process.env, gemeinsameUmgebung(db.adresse, {}));
  const { schemaMitStartdatenAnlegen, oeffneSpeicherAufGesetzterUmgebung } = await import("../pg-helpers.js");
  await mitVerbindung(db.adresse, (verbindung) => schemaMitStartdatenAnlegen({ query: (text, werte) => verbindung.query(text, werte), exec: (text) => verbindung.query(text) }));
  const speicher = await oeffneSpeicherAufGesetzterUmgebung();
  const verwaltung = new URL(process.env[POSTGRES_VARIABLE]);
  verwaltung.pathname = new URL(db.adresse).pathname;
  t.mock.method(console, "error", () => {});
  await mitVerbindung(verwaltung.href, (sql) => lauf({ db, sql, speicher }));
}

const lebenszeichen = async (sql) => (await sql.query("SELECT kennung FROM instanz_lebenszeichen")).rows.map(({ kennung }) => kennung);

test("Lebenszeichen: Lehnt die Datenbank ab, laeuft der Betrieb weiter", { timeout: ZEITGRENZE_MS }, (t) =>
  mitOffenemSpeicher(t, async ({ db, sql, speicher }) => {
    const { eigene } = await speicher.besitzLage();

    await t.test("Laesst es sich nicht schreiben, startet der Takt trotzdem, nur ohne Lebenszeichen", async () => {
      await sql.query(`REVOKE INSERT ON instanz_lebenszeichen FROM ${db.rolle}`);
      const takt = await speicher.starteInstanzTakt();
      await takt.stoppen();
      assert.deepEqual(await lebenszeichen(sql), []);
      await sql.query(`GRANT INSERT ON instanz_lebenszeichen TO ${db.rolle}`);
    });

    await t.test("Nimmt die Datenbank es wieder an, schreibt derselbe Takt es beim naechsten Mal", async (t) => {
      const { warteBis } = await import("../pg-helpers.js");
      const { postgresAenderungen } = await import("../anrufe/hermes-mit-postgres.js");
      const aenderungen = await postgresAenderungen(t, db.adresse);
      t.mock.timers.enable({ apis: ["setInterval"] });
      await sql.query(`REVOKE INSERT ON instanz_lebenszeichen FROM ${db.rolle}`);
      const takt = await speicher.starteInstanzTakt();
      await sql.query(`GRANT INSERT ON instanz_lebenszeichen TO ${db.rolle}`);

      t.mock.timers.tick(LEBENSZEICHEN_TAKT_MS);

      await warteBis(t, { quellen: [aenderungen] }, async () => (await lebenszeichen(sql)).includes(eigene));
      await takt.stoppen();
      await takt.abmelden();
    });

    await t.test("Laesst es sich beim Abmelden nicht loeschen, endet die Instanz trotzdem, und die Zeile bleibt stehen", async () => {
      const takt = await speicher.starteInstanzTakt();
      await takt.stoppen();
      await sql.query(`REVOKE DELETE ON instanz_lebenszeichen FROM ${db.rolle}`);
      await assert.doesNotReject(async () => takt.abmelden());
      assert.deepEqual(await lebenszeichen(sql), [eigene]);
    });

    await t.test("Laesst es sich nicht lesen, nennt die Besitzlage die eigene Kennung und sagt, dass sie die lebenden nicht kennt", async () => {
      await sql.query(`REVOKE SELECT ON instanz_lebenszeichen FROM ${db.rolle}`);
      assert.deepEqual(await speicher.besitzLage(), { eigene, lebende: null });
    });
  }),
);

import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { readAcrossTenants } from "../../scripts/prod-read.mjs";
import { createPortalRunner } from "../../src/kundenkonto/eingang.ts";
import { portalPoolOptionen } from "../../src/utils/eingang.ts";
import { merkeTrennungen } from "../helpers/pool-getrennt.js";
import { befuellteDatenbank } from "../last/bestand-welt.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const KUNDE_DER_SITZUNG_SQL = "SELECT coalesce(current_setting('app.current_tenant', true), '') AS kunde";

async function mitEigenerVerbindung(db, pruefe) {
  const pool = new pg.Pool(portalPoolOptionen(db.adresse, { max: 1 }));
  const allesGetrennt = merkeTrennungen(pool);
  try {
    const { withClient } = await createPortalRunner({ pool });
    const kundeDerSitzung = async () => {
      const { rows } = await pool.query(KUNDE_DER_SITZUNG_SQL);
      return rows[0].kunde;
    };
    await pruefe({ runner: { withClient }, kundeDerSitzung });
  } finally {
    await pool.end();
    await allesGetrennt();
  }
}

test("Das Betriebsskript liest die Anrufe aller Kunden, und seine Verbindung gehoert danach zu keinem Kunden", ZEITGRENZE, async (t) => {
  const db = await befuellteDatenbank(t, [
    { mandant: "kunde-a", konten: [], anrufe: 1 },
    { mandant: "kunde-b", konten: [], anrufe: 2 },
  ]);
  if (!db) return;

  await t.test("gelingt das Lesen, liefert es jeden Anruf einmal", () =>
    mitEigenerVerbindung(db, async ({ runner, kundeDerSitzung }) => {
      const zeilen = await readAcrossTenants(async (client) => (await client.query("SELECT id FROM call")).rows, { runner });

      assert.deepEqual(zeilen.map(({ id }) => id).toSorted(), ["kunde-a-anruf-0", "kunde-b-anruf-0", "kunde-b-anruf-1"]);
      assert.equal(await kundeDerSitzung(), "");
    }));

  await t.test("scheitert das Lesen eines Kunden, kommt der Fehler an", () =>
    mitEigenerVerbindung(db, async ({ runner, kundeDerSitzung }) => {
      const lesen = readAcrossTenants(async (client) => (await client.query("SELECT gibt_es_nicht FROM call")).rows, { runner });

      await assert.rejects(lesen, { message: /gibt_es_nicht/ });
      assert.equal(await kundeDerSitzung(), "");
    }));
});

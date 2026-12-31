import { test } from "node:test";
import assert from "node:assert/strict";

import { mitZweiHermesAufPostgres, neueAnrufe, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

const ABO_ZUSTAND_SETZEN_SQL = "UPDATE tenant SET abo_zustand = $2 WHERE id = $1";
const SPALTE_VERSTECKEN_SQL = "ALTER TABLE tenant RENAME COLUMN abo_zustand TO abo_zustand_versteckt";
const SPALTE_ZEIGEN_SQL = "ALTER TABLE tenant RENAME COLUMN abo_zustand_versteckt TO abo_zustand";

async function rufeUeber(instanz, { rufeAn, anbieter }) {
  const vorher = anbieter.starts().length;
  const antwort = await rufeAn(instanz);
  const { error } = await antwort.json();
  return { status: antwort.status, error, gewaehlt: anbieter.starts().length - vorher };
}

test("Ist die Zahlung des Kunden offen, lehnt Hermes seinen Anruf mit abo ab und wählt nicht; ist das Abo wieder aktiv, ruft derselbe Server sofort wieder an", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiHermesAufPostgres(t, {}, async ({ b, anbieter, sql }) => {
    const { rufeAn } = neueAnrufe();
    const anruf = () => rufeUeber(b, { rufeAn, anbieter });
    assert.deepEqual(await anruf(), { status: 200, error: undefined, gewaehlt: 1 });

    await sql(ABO_ZUSTAND_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, "zahlung_offen"]);
    assert.deepEqual(await anruf(), { status: 403, error: "abo", gewaehlt: 0 });

    await sql(ABO_ZUSTAND_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, "aktiv"]);
    assert.deepEqual(await anruf(), { status: 200, error: undefined, gewaehlt: 1 });
  });
});

test("Ist die Sperre des Kunden nicht lesbar, lehnt Hermes seinen Anruf mit gate_error ab und wählt nicht; ist sie wieder lesbar, ruft Hermes an", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiHermesAufPostgres(t, {}, async ({ b, anbieter, sql }) => {
    const { rufeAn } = neueAnrufe();
    const anruf = () => rufeUeber(b, { rufeAn, anbieter });

    await sql(SPALTE_VERSTECKEN_SQL);
    assert.deepEqual(await anruf(), { status: 503, error: "gate_error", gewaehlt: 0 });

    await sql(SPALTE_ZEIGEN_SQL);
    assert.deepEqual(await anruf(), { status: 200, error: undefined, gewaehlt: 1 });
  });
});

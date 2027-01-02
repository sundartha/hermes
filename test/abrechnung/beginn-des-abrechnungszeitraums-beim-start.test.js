import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { echteDatenbank } from "../gemeinsam/postgres-datenbank.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const sekunden = (zeitpunkt) => Date.parse(zeitpunkt) / 1000;

const KUNDEN = [
  { id: "a-nur-ende", beginn: null, ende: sekunden("2026-05-15T08:30:00Z") },
  { id: "b-beides", beginn: sekunden("2026-05-01T00:00:00Z"), ende: sekunden("2026-05-15T08:30:00Z") },
  { id: "c-ohne-abo", beginn: null, ende: null },
];

test("Kennt Hermes von einem Kunden nur das Ende des Abrechnungszeitraums, trägt der Start den Beginn einen Monat davor ein und lässt alle anderen Kunden unverändert", ZEITGRENZE, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  Object.assign(config.store, pgSpeicherKonfiguration(db.adresse));
  await (await import("../../src/store/eingang.ts?erster-start")).oeffneSpeicher();
  const sql = await db.verbinden();
  for (const { id, beginn, ende } of KUNDEN)
    await sql.query("INSERT INTO tenant (id, status, stripe_current_period_start, stripe_current_period_end) VALUES ($1, 'active', $2, $3)", [id, beginn, ende]);

  await (await import("../../src/store/eingang.ts?zweiter-start")).oeffneSpeicher();

  const { rows } = await sql.query(
    "SELECT id, to_char(to_timestamp(stripe_current_period_start) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS beginn FROM tenant WHERE id = ANY ($1) ORDER BY id",
    [KUNDEN.map(({ id }) => id)],
  );
  assert.deepEqual(rows, [
    { id: "a-nur-ende", beginn: "2026-04-15 08:30" },
    { id: "b-beides", beginn: "2026-05-01 00:00" },
    { id: "c-ohne-abo", beginn: null },
  ]);
});

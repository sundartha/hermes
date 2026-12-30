import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import pg from "pg";

import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { importNachKonfiguration } from "../gemeinsam/umgebung-import.js";
import { legeMandantAn, migrationenStarten, warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const MANDANT = "t_ausrollen";
const ANRUF = "call_ausrollen";
const EINE_STUNDE_MS = 3_600_000;
const LOESCHUNG_STEHT_NOCH_AUS_SQL = "DELETE FROM schema_migrations WHERE name LIKE '%\\_alte\\_fristspalten\\_loeschen'";

async function verbinde(t, adresse) {
  const client = new pg.Client({ connectionString: adresse });
  client.on("error", () => {});
  await client.connect();
  t.after(() => client.end().catch(() => {}));
  return client;
}

const migriere = (client) => migrationenStarten({ query: (text, werte) => client.query(text, werte), exec: (sql) => client.query(sql) });

function beobachtet(versprechen) {
  const lauf = { fertig: false, quelle: new EventEmitter() };
  const melden = (ergebnis) => {
    lauf.fertig = true;
    lauf.quelle.emit("aenderung", "fertig");
    return ergebnis;
  };
  lauf.ergebnis = versprechen.then(
    (wert) => melden({ wert, fehler: null }),
    (fehler) => melden({ wert: null, fehler: fehler.message }),
  );
  return lauf;
}

test("Werden die alten Fristspalten gelöscht, während Anrufe laufen, kann ein Anruf seinen Vorspann-Zustand trotzdem laden; notfalls gibt die Migration auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await echteDatenbankMitRolle(t);
  if (!datenbank) return;
  const [speicher] = await importNachKonfiguration({}, { store: pgSpeicherKonfiguration(datenbank.adresse) }, () => import("../../src/store/eingang.js"));
  await speicher.oeffneSpeicher();
  const andererAnruf = await verbinde(t, datenbank.adresse);
  const ausrollen = await verbinde(t, datenbank.adresse);
  await legeMandantAn(andererAnruf, MANDANT);
  await andererAnruf.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, el_call_control_id)
      VALUES ($1, $2, 'tok', 'outbound', 'active', now()::text, 'v3:el-bein')`,
    [ANRUF, MANDANT],
  );
  await speicher.vorspannZustand.anlegen({ tenantId: MANDANT, callId: ANRUF, token: "tok_vorspann", text: "Guten Tag", ttlMs: EINE_STUNDE_MS });
  const { rowCount } = await andererAnruf.query(LOESCHUNG_STEHT_NOCH_AUS_SQL);
  assert.equal(rowCount, 1, "src/db/migrations braucht genau eine Migration *_alte_fristspalten_loeschen.sql");
  const { rows } = await andererAnruf.query("SELECT pg_backend_pid() AS pid");
  const sperren = await sperrAenderungen(t, datenbank.adresse);
  const wartetOderFertig = (lauf, wartende) =>
    warteBis(t, { quellen: [sperren, lauf.quelle] }, async () => lauf.fertig || (await sperren.wartendeHinter(rows[0].pid)).length >= wartende);

  await andererAnruf.query("BEGIN");
  await andererAnruf.query("SELECT id FROM call WHERE id = $1 FOR UPDATE", [ANRUF]);
  const migration = beobachtet(migriere(ausrollen));
  await wartetOderFertig(migration, 1);
  const laden = beobachtet(speicher.vorspannZustand.lade({ tenantId: MANDANT, callId: ANRUF }));
  await wartetOderFertig(laden, 2);
  await andererAnruf.query("COMMIT");

  assert.deepEqual(await laden.ergebnis, {
    wert: { calleeId: null, token: "tok_vorspann", text: "Guten Tag", stand: {}, aufgelegt: [], abgehoben: false, elBeinId: "v3:el-bein" },
    fehler: null,
  });
  const { fehler } = await migration.ergebnis;
  assert.match(fehler ?? "durchgelaufen", /^durchgelaufen$|lock timeout/, "die Migration läuft durch oder gibt wegen lock timeout auf");
});

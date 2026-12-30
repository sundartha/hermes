import assert from "node:assert/strict";
import { test } from "node:test";

import { datenbankVorDemAusrollen } from "../gemeinsam/datenbank-vor-dem-ausrollen.js";
import { migrationenStarten, neueHermesDatenbank, testdatenbankAlsRolleOhneSuperuser, schemaErneutAnwenden } from "../pg-helpers.js";

const ZEITGRENZE = { timeout: 120_000 };
const LETZTE_MIGRATION_DAVOR = 20261230115046;
const KUNDE = "kunde-a";

const TABELLEN = ["anruf_schluessel", "konsult_platz", "mandant_arbeit", "nummer_lebend_zahl", "nummer_schluessel", "offener_auftrag_schluessel"];
const FUNKTIONEN = [
  "anruf_schluessel_pflegen",
  "mandant_arbeit_anruf",
  "mandant_arbeit_melden",
  "mandant_arbeit_tabelle",
  "mandant_arbeit_transkript_frist",
  "mandant_arbeit_transkript_zeile",
  "nummer_lebend_pflegen",
  "nummer_schluessel_pflegen",
  "nummern_lebend_gesamt",
  "offener_auftrag_schluessel_pflegen",
];
const TRIGGER = [
  "action_item.mandant_arbeit_tabelle",
  "anruf_ki_offen.mandant_arbeit_tabelle",
  "call.anruf_schluessel_pflegen",
  "call.mandant_arbeit_anruf",
  "call.mandant_arbeit_transkript_frist",
  "notification.mandant_arbeit_tabelle",
  "number.mandant_arbeit_tabelle",
  "number.nummer_schluessel_pflegen",
  "provisioning_job.offener_auftrag_schluessel_pflegen",
  "transcript_segment.mandant_arbeit_transkript_zeile",
  "vorspann_zustand.mandant_arbeit_tabelle",
];
const ALLES_DA = { tabellen: TABELLEN, funktionen: FUNKTIONEN, trigger: TRIGGER, spalten: ["transcript_delete_by"] };
const NICHTS_DA = { tabellen: [], funktionen: [], trigger: [], spalten: [] };

const VORHANDEN_SQL = `SELECT
  ARRAY(SELECT name FROM unnest($1::text[]) AS name WHERE to_regclass(name) IS NOT NULL ORDER BY name COLLATE "C") AS tabellen,
  ARRAY(SELECT proname::text FROM pg_proc WHERE proname = ANY ($2::text[]) ORDER BY proname::text COLLATE "C") AS funktionen,
  ARRAY(SELECT relname || '.' || tgname FROM pg_trigger JOIN pg_class ON pg_class.oid = tgrelid
    WHERE relname || '.' || tgname = ANY ($3::text[]) ORDER BY (relname || '.' || tgname) COLLATE "C") AS trigger,
  ARRAY(SELECT attname::text FROM pg_attribute WHERE attrelid = 'call'::regclass AND attname = 'transcript_delete_by') AS spalten`;

const vorhanden = async (db) => (await db.query(VORHANDEN_SQL, [TABELLEN, FUNKTIONEN, TRIGGER])).rows[0];

const BESTAND_ANLEGEN = `INSERT INTO tenant (id, status) VALUES ('${KUNDE}', 'active');
  INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
    VALUES ('anruf-1', '${KUNDE}', 'token-1', 'outbound', 'active', '2026-12-30T09:00:00.000Z');
  INSERT INTO number (id, tenant_id, e164, provider, status, country) VALUES ('nummer-1', '${KUNDE}', '+4930555000948', 'telnyx', 'provisioning', 'DE');
  INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key)
    VALUES ('auftrag-1', '${KUNDE}', 'nummer-1', 'provision_number', 'queued', 'schluessel-1');`;
const BESTAND_LESEN = {
  anruf: "SELECT id, tenant_id, stream_token, direction, status, started_at FROM call",
  nummer: "SELECT id, tenant_id, e164, provider, status, country FROM number",
  auftrag: "SELECT id, tenant_id, number_id, kind, status, idempotency_key FROM provisioning_job",
};
const BESTAND = {
  anruf: [{ id: "anruf-1", tenant_id: KUNDE, stream_token: "token-1", direction: "outbound", status: "active", started_at: "2026-12-30T09:00:00.000Z" }],
  nummer: [{ id: "nummer-1", tenant_id: KUNDE, e164: "+4930555000948", provider: "telnyx", status: "provisioning", country: "DE" }],
  auftrag: [{ id: "auftrag-1", tenant_id: KUNDE, number_id: "nummer-1", kind: "provision_number", status: "queued", idempotency_key: "schluessel-1" }],
};

const HERMES_ARBEITET_WEITER = {
  transkriptzeile: `INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ('anruf-1', '${KUNDE}', 'agent', 'Guten Tag', '2026-12-30T09:00:05.000Z') RETURNING tenant_id`,
  vorspann: `INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at) VALUES ('anruf-1', '${KUNDE}', 'token-1', 'Guten Tag', '2099-01-01T00:00:00Z') RETURNING tenant_id`,
  anrufende: "UPDATE call SET status = 'completed', ended_at = '2026-12-30T09:05:00.000Z' WHERE id = 'anruf-1' RETURNING tenant_id",
  aktionspunkt: `INSERT INTO action_item (id, tenant_id, call_id, text, type, done, created_at) VALUES ('punkt-1', '${KUNDE}', 'anruf-1', 'Rückruf', 'todo', false, '2026-12-30T09:05:00.000Z') RETURNING tenant_id`,
  meldung: `INSERT INTO notification (id, tenant_id, title, body, call_id, at) VALUES ('meldung-1', '${KUNDE}', 'Anruf', 'beendet', 'anruf-1', '2026-12-30T09:05:00.000Z') RETURNING tenant_id`,
  kiKosten: `INSERT INTO anruf_ki_offen (id, tenant_id, call_id, zweck, modell, eingabe_tokens, cache_schreib_tokens, cache_lese_tokens, ausgabe_tokens, grund)
    VALUES ('ki-1', '${KUNDE}', 'anruf-1', 'briefing', 'modell', 1, 0, 0, 1, 'preis') RETURNING tenant_id`,
  nummer: "UPDATE number SET status = 'active', e164 = '+4930555000949' WHERE id = 'nummer-1' RETURNING tenant_id",
  auftrag: "UPDATE provisioning_job SET status = 'done' WHERE id = 'auftrag-1' RETURNING tenant_id",
};

async function datenbankMitBestand(t) {
  const db = await datenbankVorDemAusrollen(t, LETZTE_MIGRATION_DAVOR, testdatenbankAlsRolleOhneSuperuser);
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE]);
  await db.exec(BESTAND_ANLEGEN);
  assert.deepEqual(await vorhanden(db), ALLES_DA, "Vorbedingung: vor dem Ausrollen gibt es alle alten Merklisten");
  return db;
}

async function bestand(db) {
  const zeilen = {};
  for (const [name, sql] of Object.entries(BESTAND_LESEN)) zeilen[name] = (await db.query(sql)).rows;
  return zeilen;
}

test("Startet Hermes auf einer Datenbank im Stand davor, sind die alten Merklisten samt Triggern, Funktionen und gespeicherter Transkriptfrist weg, und Anruf, Nummer und Auftrag stehen unverändert da", ZEITGRENZE, async (t) => {
  const db = await datenbankMitBestand(t);

  await migrationenStarten(db);

  assert.deepEqual(await vorhanden(db), NICHTS_DA);
  assert.deepEqual(await bestand(db), BESTAND);
});

test("Ist ein Anruf beim Ausrollen im Gang, speichert Hermes danach sein Ende, sein Transkript und alles Weitere, und der offene Nummernauftrag wird fertig", ZEITGRENZE, async (t) => {
  const db = await datenbankMitBestand(t);
  await migrationenStarten(db);
  assert.deepEqual(await vorhanden(db), NICHTS_DA, "Vorbedingung: die alten Merklisten sind gelöscht");

  const betroffen = {};
  for (const [schritt, sql] of Object.entries(HERMES_ARBEITET_WEITER)) betroffen[schritt] = (await db.query(sql)).rows.length;

  assert.deepEqual(betroffen, { transkriptzeile: 1, vorspann: 1, anrufende: 1, aktionspunkt: 1, meldung: 1, kiKosten: 1, nummer: 1, auftrag: 1 });
});

test("Startet Hermes auf einer leeren Datenbank, gibt es dort keine der alten Merklisten", ZEITGRENZE, async () => {
  assert.deepEqual(await vorhanden(await neueHermesDatenbank()), NICHTS_DA);
});

test("Wendet Hermes alle Migrationen noch einmal an, bleiben die alten Merklisten weg", ZEITGRENZE, async () => {
  const db = await neueHermesDatenbank();

  await schemaErneutAnwenden(db);

  assert.deepEqual(await vorhanden(db), NICHTS_DA);
});

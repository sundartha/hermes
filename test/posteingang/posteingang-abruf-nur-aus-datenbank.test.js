import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } from "../pg-helpers.js";

const ZIEL_OHNE_ZEILE = "Anruf ohne Zeile";
const ABLEHNUNG_SQL = `CREATE OR REPLACE FUNCTION posteingang_ohne_zeile() RETURNS trigger AS $$ BEGIN
  IF NEW.goal = '${ZIEL_OHNE_ZEILE}' THEN RAISE EXCEPTION 'anruf abgelehnt'; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER posteingang_ohne_zeile BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION posteingang_ohne_zeile()`;

const eingehend = (store, goal) =>
  store.createCall({ direction: "inbound", from: "+4915112346775", to: "+4930555006775", goal, tenantId: BOOTSTRAP_TENANT_ID });

const abrufen = (store, includeSeen = false) => store.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 10, includeSeen });

const kennungen = (seite) => seite.entries.map((eintrag) => eintrag.call_id);

async function anrufDerInstanzA() {
  const { store: a, db, runner } = await makePgTestStore();
  const call = eingehend(a, "Rueckruf");
  await a.persistCall(call.id);
  return { a, db, runner, call };
}

async function weitereInstanz(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

const markenVon = async (db, callId) =>
  (await db.query(`SELECT inbox_entry_at, inbox_seen_at FROM call WHERE id = $1`, [callId])).rows[0];

const ZUSAMMENFASSUNG_VON_A = { summary: "Rueckruf vereinbart", objectiveAchieved: true, result: null, actionItems: [] };

const schreibeZusammenfassung = (store, callId) => store.zusammenfassungAbschliessen(callId, ZUSAMMENFASSUNG_VON_A);

async function posteingangMitAnrufOhneZeile(t) {
  t.mock.method(console, "error", () => {});
  const { a, db, call } = await anrufDerInstanzA();
  await a.markInboxEntry(call.id, true);
  await db.exec(ABLEHNUNG_SQL);
  const ohneZeile = eingehend(a, ZIEL_OHNE_ZEILE);
  await Promise.allSettled([a.markInboxEntry(ohneZeile.id, true)]);
  return { a, call };
}

test("Speichert die Datenbank einen Anruf nicht, fehlt er in der Rückschau und zählt nicht als Rest", async (t) => {
  const { a, call } = await posteingangMitAnrufOhneZeile(t);
  const seite = await abrufen(a, true);
  assert.deepEqual(kennungen(seite), [call.id]);
  assert.equal(seite.remaining, 0);
  assert.equal(seite.marked, 0, "die Rückschau markiert nichts als gesehen");
});

test("Speichert die Datenbank einen Anruf nicht, fehlt er beim Abruf neuer Einträge und zählt nicht als Rest", async (t) => {
  const { a, call } = await posteingangMitAnrufOhneZeile(t);
  const seite = await abrufen(a);
  assert.deepEqual(kennungen(seite), [call.id]);
  assert.equal(seite.remaining, 0);
  assert.equal(seite.marked, 1);
});

test("Markiert Instanz B den Anruf für den Posteingang und ruft ihn ab, setzt die Zusammenfassung von A keine der beiden Marken zurück", async () => {
  const { a, db, runner, call } = await anrufDerInstanzA();
  const b = await weitereInstanz(runner);
  await b.markInboxEntry(call.id, true);
  assert.equal((await abrufen(b)).marked, 1);
  const nachAbruf = await markenVon(db, call.id);
  assert.match(nachAbruf.inbox_entry_at, /^\d{4}-\d\d-\d\dT/);
  await schreibeZusammenfassung(a, call.id);
  assert.deepEqual(await markenVon(db, call.id), nachAbruf);
  assert.deepEqual(await abrufen(a), { entries: [], remaining: 0, marked: 0 });
});

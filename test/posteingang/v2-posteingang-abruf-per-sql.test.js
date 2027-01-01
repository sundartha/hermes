import { test } from "node:test";
import assert from "node:assert/strict";
import { andereInstanzSchreibtZuerst } from "../gemeinsam/datenbank-stoerung.js";
import {
  makePgStore,
  BOOTSTRAP_TENANT_ID,
  makePgTestStore,
  legeMandantAn,
  testdatenbankAlsRolleOhneSuperuser,
} from "../pg-helpers.js";

const runnerFuer = (db) => ({ withClient: (fn) => fn(db) });

async function markeVon(db, callId) {
  const { rows } = await db.query(`SELECT inbox_seen_at FROM call WHERE id = $1`, [callId]);
  return rows[0].inbox_seen_at;
}

async function markierterAnruf() {
  const { store: a, db } = await makePgTestStore();
  const b = makePgStore(runnerFuer(db));
  await b.init();
  const call = a.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await a.persistCall(call.id);
  await a.markInboxEntry(call.id, true);
  return { a, b, db, callId: call.id };
}

test("Der Posteingang von B liefert den markierten Anruf von A samt offenem Punkt", async () => {
  const { a, b, callId } = await markierterAnruf();
  await a.addActionItem(callId, "Rueckruf bei Meier", "todo");
  const seite = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  assert.deepEqual(seite.entries.map((e) => [e.call_id, e.caller, e.action_items]), [
    [callId, "+4915112345678", ["Rueckruf bei Meier"]],
  ]);
  assert.equal(seite.remaining, 0);
  assert.equal(seite.marked, 1);
});

test("Ein zweiter Abruf liefert den Anruf nicht mehr, die Marke steht in der Datenbank", async () => {
  const { a, b, db, callId } = await markierterAnruf();
  await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  const marke = await markeVon(db, callId);
  assert.match(marke, /^\d{4}-\d\d-\d\dT/);
  const zweiter = await a.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  assert.deepEqual(zweiter.entries, []);
  assert.equal(zweiter.marked, 0);
  assert.equal(await markeVon(db, callId), marke);
});

test("Mit includeSeen kommt der gesehene Anruf wieder und die Marke bleibt unveraendert", async () => {
  const { a, b, db, callId } = await markierterAnruf();
  await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  await a.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  const davor = await markeVon(db, callId);
  const seite = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: true });
  assert.deepEqual(seite.entries.map((e) => e.call_id), [callId]);
  assert.equal(seite.marked, 0);
  assert.equal(await markeVon(db, callId), davor);
  const eigener = await a.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: true });
  assert.deepEqual(eigener.entries.map((e) => e.call_id), [callId]);
});

test("Das Limit schneidet nach Anrufbeginn, remaining zaehlt den Rest", async () => {
  const { a, b, db } = await markierterAnruf();
  const zweiter = a.createCall({ direction: "inbound", from: "+4915199999999", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await a.persistCall(zweiter.id);
  await a.markInboxEntry(zweiter.id, true);
  await db.query(`UPDATE call SET started_at = '2020-01-01T00:00:00.000Z' WHERE id = $1`, [zweiter.id]);
  const seite = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 1, includeSeen: false });
  assert.deepEqual(seite.entries.map((e) => e.call_id), [zweiter.id]);
  assert.equal(seite.remaining, 1);
});

test("Wird ein Anruf in Auswertung zwischen Lesen und Markieren fertig, gilt er nicht als gesehen und kommt beim naechsten Abruf mit Ergebnis", async () => {
  const { store: a, db } = await makePgTestStore();
  const call = a.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await a.persistCall(call.id);
  await a.markInboxEntry(call.id, true);
  await db.query(`UPDATE call SET auswertung = 'offen' WHERE id = $1`, [call.id]);
  let fertigNachLesen = true;
  const b = makePgStore({
    withClient: (fn) =>
      fn({
        query: async (text, params) => {
          const gelesen = await db.query(text, params);
          if (fertigNachLesen && gelesen.rows.some((zeile) => zeile.id === call.id && zeile.auswertung === "offen")) {
            fertigNachLesen = false;
            await db.query(`UPDATE call SET auswertung = 'fertig', summary = 'Kurz.', result = '{"reached":"person","counterpartyAnswer":null,"nextSteps":[]}' WHERE id = $1`, [call.id]);
          }
          return gelesen;
        },
        exec: (sql) => db.exec(sql),
      }),
  });
  await b.init();
  const abruf = async () => {
    const { entries } = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
    return entries.map((e) => [e.call_id, e.result_pending, e.result_summary]);
  };
  assert.deepEqual(await abruf(), [[call.id, true, null]]);
  assert.equal(fertigNachLesen, false, "Vorbedingung: das Ergebnis kam waehrend des Abrufs");
  assert.deepEqual(await abruf(), [[call.id, false, "Kurz."]]);
  assert.deepEqual(await abruf(), []);
});

test("Mandant X sieht keinen Eintrag von Mandant Y", async () => {
  const { store: a, db } = await makePgTestStore();
  await legeMandantAn(a, "mandant-y");
  const b = makePgStore(runnerFuer(db));
  await b.init();
  const call = a.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: "mandant-y" });
  await a.persistCall(call.id);
  await a.markInboxEntry(call.id, true);
  const fuerX = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: true });
  assert.deepEqual(fuerX.entries, []);
  const fuerY = await b.takeInboxEntries("mandant-y", { limit: 5, includeSeen: true });
  assert.deepEqual(fuerY.entries.map((e) => e.call_id), [call.id]);
});

test("Ohne Superuser-Rechte bleibt die Trennung der Mandanten bestehen", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = makePgStore(runnerFuer(db));
  await a.init();
  await db.query(`SELECT set_config('app.current_tenant', 'mandant-y', false)`);
  await db.query(`INSERT INTO tenant (id, status) VALUES ('mandant-y', 'active')`);
  const b = makePgStore(runnerFuer(db));
  await b.init();
  const call = a.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: "mandant-y" });
  await a.persistCall(call.id);
  await a.markInboxEntry(call.id, true);
  const fuerX = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: true });
  assert.deepEqual(fuerX.entries, []);
  const fuerY = await b.takeInboxEntries("mandant-y", { limit: 5, includeSeen: true });
  assert.deepEqual(fuerY.entries.map((e) => e.call_id), [call.id]);
});

test("Mit includeSeen kommt ein ungesehener Anruf ohne Marke, danach liefert der Abruf ohne includeSeen ihn genau einmal", async () => {
  const { b, db, callId } = await markierterAnruf();
  await b.init();
  const mitSeen = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: true });
  assert.deepEqual(mitSeen.entries.map((e) => e.call_id), [callId]);
  assert.equal(mitSeen.marked, 0);
  assert.equal(await markeVon(db, callId), null);
  const ohneSeen = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  assert.deepEqual(ohneSeen.entries.map((e) => e.call_id), [callId]);
  assert.equal(ohneSeen.marked, 1);
  const dritter = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  assert.deepEqual(dritter.entries, []);
});

test("Gleicher Anrufbeginn: die Anrufe kommen in der Reihenfolge ihrer Anlage", async () => {
  const { a, b, db, callId } = await markierterAnruf();
  const zweiter = a.createCall({ direction: "inbound", from: "+4915199999999", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await a.persistCall(zweiter.id);
  await a.markInboxEntry(zweiter.id, true);
  await db.query(`UPDATE call SET started_at = '2021-05-05T10:00:00.000Z'`);
  const seite = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  assert.deepEqual(seite.entries.map((e) => e.call_id), [callId, zweiter.id]);
});

test("Setzt eine andere Instanz zwischen Lesen und Markieren die Marke, liefert der Abruf den Anruf nicht, und ihre Marke bleibt stehen", async (t) => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const store = makePgStore(runnerFuer(db));
  await store.init();
  const call = store.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(call.id);
  await store.markInboxEntry(call.id, true);
  const andere = await andereInstanzSchreibtZuerst(t, (text) => db.query(text), {
    tabelle: "call",
    wenn: `gelesen.id = '${call.id}'`,
    schreibt: `UPDATE call SET inbox_seen_at = '2001-01-02T00:00:00.000Z' WHERE id = '${call.id}'`,
  });
  const { entries, marked } = await store.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  await andere.beheben();
  assert.deepEqual({ entries, marked }, { entries: [], marked: 0 });
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [BOOTSTRAP_TENANT_ID]);
  assert.equal(await markeVon(db, call.id), "2001-01-02T00:00:00.000Z");
});

test("Solange die Uebersetzung laeuft, haelt der Abruf keine Datenbankverbindung, damit ein langsames Sprachmodell andere Kunden nicht aufhaelt", async () => {
  const { store: a, runner } = await makePgTestStore();
  const call = a.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await a.persistCall(call.id);
  await a.markInboxEntry(call.id, true);
  let gehalten = 0;
  const b = makePgStore({
    withClient: async (fn) => {
      gehalten += 1;
      try {
        return await runner.withClient(fn);
      } finally {
        gehalten -= 1;
      }
    },
  });
  await b.init();
  const waehrendDerUebersetzung = [];
  const uebersetzen = async (anrufe) => {
    waehrendDerUebersetzung.push(gehalten);
    return anrufe;
  };
  const { entries } = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false, uebersetzen });
  assert.deepEqual(entries.map((eintrag) => eintrag.call_id), [call.id]);
  assert.deepEqual(waehrendDerUebersetzung, [0], "gehaltene Verbindungen, je Uebersetzung");
});

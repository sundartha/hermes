import { test, mock } from "node:test";
import assert from "node:assert/strict";
import {
  makePgStore,
  BOOTSTRAP_TENANT_ID,
  makePgTestStore,
  legeMandantAn,
  testdatenbankAlsRolleOhneSuperuser,
} from "../pg-helpers.js";

function runnerFuer(db, vorQuery = () => {}) {
  return {
    withClient: (fn) =>
      fn({
        query: (text, params) => {
          vorQuery(text, params);
          return db.query(text, params);
        },
        exec: (sql) => db.exec(sql),
      }),
  };
}

async function markeVon(db, callId) {
  const { rows } = await db.query(`SELECT inbox_seen_at FROM call WHERE id = $1`, [callId]);
  return rows[0].inbox_seen_at;
}

async function markierterAnruf({ tenantId = BOOTSTRAP_TENANT_ID, vorQuery } = {}) {
  const { store: a, db } = await makePgTestStore();
  const b = makePgStore(runnerFuer(db, vorQuery));
  await b.init();
  const call = a.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId });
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

test("Hat eine andere Instanz den Anruf zwischen Lesen und Markieren geliefert, liefert B ihn nicht und ueberschreibt die Marke nicht", async () => {
  let eingriff = null;
  const { b, db, callId } = await markierterAnruf({
    vorQuery: (text) => {
      if (/UPDATE call SET inbox_seen_at/.test(text)) eingriff?.();
    },
  });
  eingriff = () => {
    eingriff = null;
    db.query(`UPDATE call SET inbox_seen_at = 'FRUEHER' WHERE id = $1`, [callId]);
  };
  const seite = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  assert.deepEqual(seite.entries, []);
  assert.equal(seite.marked, 0);
  assert.equal(await markeVon(db, callId), "FRUEHER");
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

test("Ein Anruf, den die eigene Instanz markiert hat, kommt einmal und ist danach gesehen", async () => {
  const { store } = await makePgTestStore();
  const call = store.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.markInboxEntry(call.id, true);
  const erster = await store.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  assert.deepEqual(erster.entries.map((e) => e.call_id), [call.id]);
  assert.equal(erster.marked, 1);
  const zweiter = await store.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  assert.deepEqual(zweiter.entries, []);
  assert.equal(zweiter.remaining, 0);
  assert.equal(zweiter.marked, 0);
});

test("Zwei gleichzeitige Abrufe liefern einen selbst markierten Anruf nur einmal", async () => {
  const { store } = await makePgTestStore();
  const call = store.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.markInboxEntry(call.id, true);
  const seiten = await Promise.all([
    store.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false }),
    store.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false }),
  ]);
  assert.deepEqual(seiten.flatMap((seite) => seite.entries.map((e) => e.call_id)), [call.id]);
  assert.equal(seiten.reduce((summe, seite) => summe + seite.marked, 0), 1);
});

test("Schlaegt das Lesen fehl, wirft der Abruf und liefert keine leere Seite", async () => {
  let kaputt = false;
  const { b } = await markierterAnruf({
    vorQuery: (text) => {
      if (kaputt && /FROM call WHERE tenant_id = \$1 AND inbox_entry_at/.test(text)) throw new Error("Lesefehler");
    },
  });
  kaputt = true;
  await assert.rejects(() => b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false }), /Lesefehler/);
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

test("Mit includeSeen bleibt ein selbst markierter Anruf ungesehen und kommt danach genau einmal", async () => {
  const { store } = await makePgTestStore();
  const call = store.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.markInboxEntry(call.id, true);
  const mitSeen = await store.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: true });
  assert.deepEqual(mitSeen.entries.map((e) => e.call_id), [call.id]);
  assert.equal(mitSeen.marked, 0);
  assert.equal((await store.leseCall(call.id)).inboxSeenAt ?? null, null);
  const ohneSeen = await store.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  assert.deepEqual(ohneSeen.entries.map((e) => e.call_id), [call.id]);
  assert.equal(ohneSeen.marked, 1);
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

async function eigenerAnruf(store, startedAt, { marke = true } = {}) {
  const call = store.createCall({ direction: "inbound", from: "+4915177777777", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  call.startedAt = startedAt;
  await store.persistCall(call.id);
  if (marke) await store.markInboxEntry(call.id, true);
  return call;
}

test("Ein eigener markierter Anruf mit frueherem Beginn kommt vor dem Anruf der anderen Instanz, der spaetere zaehlt in remaining", async () => {
  const { b, callId } = await markierterAnruf();
  const frueh = await eigenerAnruf(b, "2001-01-01T00:00:00.000Z");
  const seite = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 1, includeSeen: false });
  assert.deepEqual(seite.entries.map((e) => e.call_id), [frueh.id]);
  assert.equal(seite.remaining, 1);
  assert.notEqual(frueh.id, callId);
});

test("Ein eigener markierter Anruf mit spaeterem Beginn kommt nach zwei Anrufen der anderen Instanz und zaehlt in remaining", async () => {
  const { a, b, db, callId } = await markierterAnruf();
  const zweiter = a.createCall({ direction: "inbound", from: "+4915199999999", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await a.persistCall(zweiter.id);
  await a.markInboxEntry(zweiter.id, true);
  await db.query(`UPDATE call SET started_at = '2001-01-01T00:00:00.000Z' WHERE id = $1`, [zweiter.id]);
  await db.query(`UPDATE call SET started_at = '2002-01-01T00:00:00.000Z' WHERE id = $1`, [callId]);
  await b.init();
  const spaet = await eigenerAnruf(b, "2099-01-01T00:00:00.000Z");
  const seite = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 2, includeSeen: false });
  assert.deepEqual(seite.entries.map((e) => e.call_id), [zweiter.id, callId]);
  assert.equal(seite.remaining, 1);
  assert.notEqual(spaet.id, callId);
});

test("Schon aufsteigend vorliegende Anrufe bleiben nach Anrufbeginn geordnet, der spaeteste faellt beim Limit weg und zaehlt in remaining", async () => {
  const { a, b, db, callId } = await markierterAnruf();
  const zweiter = a.createCall({ direction: "inbound", from: "+4915199999999", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await a.persistCall(zweiter.id);
  await a.markInboxEntry(zweiter.id, true);
  await db.query(`UPDATE call SET started_at = '2003-01-01T00:00:00.000Z' WHERE id = $1`, [zweiter.id]);
  await db.query(`UPDATE call SET started_at = '2002-01-01T00:00:00.000Z' WHERE id = $1`, [callId]);
  await b.init();
  const spaet = await eigenerAnruf(b, "2099-01-01T00:00:00.000Z");
  const alle = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: true });
  assert.deepEqual(alle.entries.map((e) => e.call_id), [callId, zweiter.id, spaet.id]);
  const seite = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 2, includeSeen: false });
  assert.deepEqual(seite.entries.map((e) => e.call_id), [callId, zweiter.id]);
  assert.equal(seite.remaining, 1);
});

test("Ein eigener Anruf ohne Posteingangs-Marke taucht in keinem Abruf auf", async () => {
  const { b, callId } = await markierterAnruf();
  const ohne = await eigenerAnruf(b, "2001-01-01T00:00:00.000Z", { marke: false });
  const seite = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  assert.deepEqual(seite.entries.map((e) => e.call_id), [callId]);
  assert.equal(seite.marked, 1);
  assert.equal(seite.remaining, 0);
  const mitSeen = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: true });
  assert.deepEqual(mitSeen.entries.map((e) => e.call_id), [callId]);
  assert.notEqual(ohne.id, callId);
});

test("Ein eigener markierter und in der Datenbank gesehener Anruf wird ohne includeSeen weder geliefert noch gezaehlt", async () => {
  const { b, db, callId } = await markierterAnruf();
  const gesehen = await eigenerAnruf(b, "2001-01-01T00:00:00.000Z");
  await db.query(`UPDATE call SET inbox_seen_at = '2001-01-02T00:00:00.000Z' WHERE id = $1`, [gesehen.id]);
  const seite = await b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 1, includeSeen: false });
  assert.deepEqual(seite.entries.map((e) => e.call_id), [callId]);
  assert.equal(seite.remaining, 0);
  assert.equal(seite.marked, 1);
});

test("Setzt eine andere Stelle die Marke waehrend des Markierens, bleibt ihr Zeitstempel in der Zeile erhalten", async () => {
  const GESETZTE_MARKE = "2001-01-02T00:00:00.000Z";
  let eingriff = null;
  const { db } = await makePgTestStore();
  const eigener = makePgStore({
    withClient: (fn) =>
      fn({
        query: async (text, params) => {
          if (/UPDATE call SET inbox_seen_at/.test(text)) await eingriff?.();
          return db.query(text, params);
        },
        exec: (sql) => db.exec(sql),
      }),
  });
  await eigener.init();
  const call = eigener.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await eigener.persistCall(call.id);
  await eigener.markInboxEntry(call.id, true);
  eingriff = () => {
    eingriff = null;
    return db.query(`UPDATE call SET inbox_seen_at = $2 WHERE id = $1`, [call.id, GESETZTE_MARKE]);
  };
  const seite = await eigener.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  assert.equal(seite.marked, 0, "ein schon von anderer Stelle markierter Anruf zaehlt nicht als vom Abruf markiert");
  assert.equal(
    new Date(await markeVon(db, call.id)).toISOString(),
    GESETZTE_MARKE,
    "der Abruf ueberschreibt die gleichzeitig gesetzte Marke nicht",
  );
});

test("Schlaegt das Markieren fehl, wirft der Abruf und der Fehler wird gemeldet", async () => {
  let kaputt = false;
  const { b } = await markierterAnruf({
    vorQuery: (text) => {
      if (kaputt && /UPDATE call SET inbox_seen_at/.test(text)) throw new Error("Markierfehler");
    },
  });
  kaputt = true;
  const meldung = mock.method(console, "error", () => {});
  try {
    await assert.rejects(() => b.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false }), /Markierfehler/);
    assert.deepEqual(meldung.mock.calls.map((aufruf) => aufruf.arguments), [["[pg] posteingang lesen fehlgeschlagen:", "Markierfehler"]]);
  } finally {
    meldung.mock.restore();
  }
});

test("Ein in der Datenbank markierter Anruf ist vor dem Abruf ungesehen, danach steht die Marke in der Datenbank", async () => {
  const { store, db } = await makePgTestStore();
  const call = store.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(call.id);
  await db.query(`UPDATE call SET inbox_entry_at = '2001-01-01T00:00:00.000Z' WHERE id = $1`, [call.id]);
  assert.equal((await store.leseCall(call.id)).inboxSeenAt ?? null, null);
  const seite = await store.takeInboxEntries(BOOTSTRAP_TENANT_ID, { limit: 5, includeSeen: false });
  assert.deepEqual(seite.entries.map((e) => e.call_id), [call.id]);
  assert.equal(seite.marked, 1);
  assert.match(await markeVon(db, call.id), /^\d{4}-\d\d-\d\dT/);
});

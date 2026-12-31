import assert from "node:assert/strict";
import { test } from "node:test";

import { andereInstanzSchreibtZuerst } from "../gemeinsam/datenbank-stoerung.js";
import { SYSTEM_LESER } from "../gemeinsam/system-leser.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_bewacht_kunde";
const ZIEL = "+4915112349944";
const ALT = "2020-01-02T03:04:05.000Z";

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function mitKunde(db) {
  await neueInstanz(db);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  return neueInstanz(db);
}

async function legeAn(store, tenantId = KUNDE) {
  const call = store.createCall({ direction: "outbound", from: "+4930555000310", to: ZIEL, goal: "Test", tenantId });
  await store.persistCall(call.id);
  return call;
}

test("Eine Instanz bewacht einen eigenen Anruf bis zu seinem Ende", async (t) => {
  const a = await mitKunde(await testdatenbankAlsRolleOhneSuperuser());

  await t.test("BEWACHT-1: ein angelegter Anruf ist bewacht, eine unbekannte Kennung nicht", async () => {
    const call = await legeAn(a);
    assert.equal(a.anrufHierBewacht(call.id), true);
    assert.equal(a.anrufHierBewacht("call_gibt_es_nicht"), false);
  });

  for (const { fall, beende } of [
    { fall: "BEWACHT-3: mit dem Ende des Anrufs", beende: (id) => a.endCallRecord(id, "completed") },
    { fall: "BEWACHT-4: mit einem nachgetragenen Ende", beende: (id) => a.setCallEndedAt(id, "failed", ALT) },
  ])
    await t.test(`${fall} hört die Bewachung auf`, async () => {
      const call = await legeAn(a);
      assert.equal(a.anrufHierBewacht(call.id), true, "Vorbedingung: der laufende Anruf ist bewacht");
      await beende(call.id);
      assert.equal(a.anrufHierBewacht(call.id), false);
    });
});

test("BEWACHT-5: die Uebernahme eines laufenden Anrufs einer anderen Instanz bindet ihn", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunde(db);
  const b = await neueInstanz(db);
  const call = await legeAn(a);
  assert.equal(b.anrufHierBewacht(call.id), false);
  await b.attachActiveCall(call.id);
  assert.equal(b.anrufHierBewacht(call.id), true);
});

test("BEWACHT-6: ein Anruf, der schon im Spiegel steht, wird bei der Uebernahme trotzdem gebunden; ein nur gelesener bleibt ungebunden", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunde(db);
  const [b, c, d] = [await neueInstanz(db), await neueInstanz(db), await neueInstanz(db)];
  const call = await legeAn(a);
  await b.leseCall(call.id);
  assert.equal(b.anrufHierBewacht(call.id), false);
  await b.attachActiveCall(call.id);
  assert.equal(b.anrufHierBewacht(call.id), true);
  await c.leseCallUngebunden(call.id);
  assert.equal(c.anrufHierBewacht(call.id), false);
  assert.equal(await d.attachActiveCall("call_gibt_es_nicht"), null);
  assert.equal(d.anrufHierBewacht("call_gibt_es_nicht"), false);
});

test("BEWACHT-9: pruneOldData loest die Bewachung eines abgelaufenen Anrufs, den nur der Spiegel noch als gebunden kennt", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunde(db);
  const call = await legeAn(a);
  const eigener = await legeAn(a);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`UPDATE call SET status = 'completed', ended_at = $1 WHERE id = $2`, [ALT, call.id]);
  const entfernt = await a.pruneOldData(30, 7);
  assert.equal(entfernt.calls, 1);
  assert.equal(a.anrufHierBewacht(call.id), false);
  assert.equal(a.anrufHierBewacht(eigener.id), true);
});

test("6579: die Uebernahme im Mandanten liefert und bindet nur einen laufenden Anruf", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunde(db);
  const [b, c] = [await neueInstanz(db), await neueInstanz(db)];
  const call = await legeAn(a);
  assert.equal((await b.attachActiveCall(call.id, { mandant: KUNDE }))?.id, call.id);
  assert.equal(b.anrufHierBewacht(call.id), true);
  await a.endCallRecord(call.id, "completed");
  assert.equal(await c.attachActiveCall(call.id, { mandant: KUNDE }), null);
  assert.equal(c.anrufHierBewacht(call.id), false);
});

const zeileVerschwindetBeimSchreiben = (callId) => [
  `CREATE FUNCTION zeile_verschwindet() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN DELETE FROM call WHERE id = OLD.id; RETURN NULL; END $$`,
  `CREATE TRIGGER zeile_verschwindet BEFORE UPDATE ON call FOR EACH ROW
    WHEN (OLD.id = '${callId}') EXECUTE FUNCTION zeile_verschwindet()`,
];

test("8438: verschwindet die Zeile eines Anrufs beim Abheben, endet nur seine Bewachung, ohne Fehler", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunde(db);
  const call = await legeAn(a);
  const anderer = await legeAn(a);
  for (const anweisung of zeileVerschwindetBeimSchreiben(call.id)) await db.exec(anweisung);

  await a.markAnswered(call.id);

  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  const { rows } = await db.query("SELECT id FROM call");
  assert.deepEqual(rows, [{ id: anderer.id }], "Vorbedingung: beim Abheben verschwand genau diese Zeile");
  assert.equal(a.anrufHierBewacht(call.id), false, "ein Anruf ohne Zeile ist nicht mehr bewacht");
  assert.equal(a.anrufHierBewacht(anderer.id), true, "ein anderer Anruf desselben Kunden bleibt bewacht");
  assert.deepEqual(a.bewachteAnrufe().map(({ id }) => id), [anderer.id], "nur der andere zählt als laufend");
});

test("8455: verschwindet ein Anruf, während Hermes ihn sucht, gilt er als nicht vorhanden, ohne Fehler", async (t) => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunde(db);
  const call = await legeAn(a);
  const verschwinden = await andereInstanzSchreibtZuerst(t, (text) => db.query(text), {
    tabelle: "call",
    wenn: `gelesen.id = '${call.id}' AND current_setting('role') = '${SYSTEM_LESER}'`,
    schreibt: `DELETE FROM call WHERE id = '${call.id}'`,
  });
  assert.equal(await a.leseCall(call.id), null);
  await verschwinden.beheben();
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_bewacht_kunde";
const ZIEL = "+4915112349944";
const ALT = "2020-01-02T03:04:05.000Z";
const NACH_TOKEN = { schluessel: "streamToken" };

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

test("BEWACHT-1: ein angelegter Anruf gilt auf dieser Instanz als bewacht, eine unbekannte Kennung nicht", async () => {
  const a = await mitKunde(await pgliteAlsRolleOhneSuperuser());
  const call = await legeAn(a);
  assert.equal(a.anrufHierBewacht(call.id), true);
  assert.equal(a.anrufHierBewacht("call_gibt_es_nicht"), false);
});

test("BEWACHT-2: ein Anruf, dessen Zeile nicht gespeichert werden konnte, ist nicht bewacht", async () => {
  const a = await mitKunde(await pgliteAlsRolleOhneSuperuser());
  const call = a.createCall({ direction: "outbound", from: "+4930555000310", to: ZIEL, goal: "Test", tenantId: "t_bewacht_unbekannt" });
  assert.equal(a.anrufHierBewacht(call.id), true);
  await assert.rejects(a.persistCall(call.id));
  assert.equal(a.anrufHierBewacht(call.id), false);
});

test("BEWACHT-3: endCallRecord loest die Bewachung", async () => {
  const a = await mitKunde(await pgliteAlsRolleOhneSuperuser());
  const call = await legeAn(a);
  await a.endCallRecord(call.id, "completed");
  assert.equal(a.anrufHierBewacht(call.id), false);
});

test("BEWACHT-4: setCallEndedAt loest die Bewachung", async () => {
  const a = await mitKunde(await pgliteAlsRolleOhneSuperuser());
  const call = await legeAn(a);
  await a.setCallEndedAt(call.id, "failed", ALT);
  assert.equal(a.anrufHierBewacht(call.id), false);
});

test("BEWACHT-5: die Uebernahme eines laufenden Anrufs einer anderen Instanz bindet ihn, ueber Kennung wie ueber Stream-Token", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const a = await mitKunde(db);
  const [b, c] = [await neueInstanz(db), await neueInstanz(db)];
  const call = await legeAn(a);
  assert.equal(b.anrufHierBewacht(call.id), false);
  await b.attachActiveCall(call.id);
  assert.equal(b.anrufHierBewacht(call.id), true);
  await c.attachActiveCall(call.streamToken, NACH_TOKEN);
  assert.equal(c.anrufHierBewacht(call.id), true);
});

test("BEWACHT-6: ein Anruf, der schon im Spiegel steht, wird bei der Uebernahme trotzdem gebunden; ein nur gelesener bleibt ungebunden", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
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

test("BEWACHT-7: ein beendeter Anruf einer anderen Instanz wird bei der Uebernahme nicht gebunden", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const a = await mitKunde(db);
  const b = await neueInstanz(db);
  const call = await legeAn(a);
  await a.endCallRecord(call.id, "completed");
  assert.equal(await b.attachActiveCall(call.id), null);
  assert.equal(b.anrufHierBewacht(call.id), false);
});

test("BEWACHT-8: eraseTenantData loest die Bewachung der geloeschten Anrufe, auch eines laufenden", async () => {
  const a = await mitKunde(await pgliteAlsRolleOhneSuperuser());
  const call = await legeAn(a);
  await a.eraseTenantData(KUNDE);
  assert.equal(a.anrufHierBewacht(call.id), false);
});

test("BEWACHT-9: pruneOldData loest die Bewachung eines abgelaufenen Anrufs, den nur der Spiegel noch als gebunden kennt", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const a = await mitKunde(db);
  const call = await legeAn(a);
  const eigener = await legeAn(a);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`UPDATE call SET status = 'completed', ended_at = $1 WHERE id = $2`, [ALT, call.id]);
  const entfernt = await a.pruneOldData(30, 7, 7);
  assert.equal(entfernt.calls, 1);
  assert.equal(a.anrufHierBewacht(call.id), false);
  assert.equal(a.anrufHierBewacht(eigener.id), true);
});

test("BEWACHT-10: nach einem Neuaufbau des Zustands ist kein Anruf mehr gebunden, bis er uebernommen wird", async () => {
  const a = await mitKunde(await pgliteAlsRolleOhneSuperuser());
  const call = await legeAn(a);
  await a.init();
  assert.equal(a.anrufHierBewacht(call.id), false);
  await a.attachActiveCall(call.id);
  assert.equal(a.anrufHierBewacht(call.id), true);
});

test("6579: die Uebernahme im Mandanten liefert und bindet nur einen laufenden Anruf", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const a = await mitKunde(db);
  const [b, c] = [await neueInstanz(db), await neueInstanz(db)];
  const call = await legeAn(a);
  assert.equal((await b.attachActiveCall(call.id, { mandant: KUNDE }))?.id, call.id);
  assert.equal(b.anrufHierBewacht(call.id), true);
  await a.endCallRecord(call.id, "completed");
  assert.equal(await c.attachActiveCall(call.id, { mandant: KUNDE }), null);
  assert.equal(c.anrufHierBewacht(call.id), false);
});

const ABHEBEN_SCHREIBEN = "UPDATE call SET answered_at";

function runnerLoeschtVorAbheben(db) {
  let geloescht = false;
  const runner = {
    withClient: (fn) => fn({
      query: async (text, params) => {
        if (!geloescht && text.startsWith(ABHEBEN_SCHREIBEN)) {
          geloescht = true;
          await db.query(`DELETE FROM call WHERE id = $1`, [params[1]]);
        }
        return db.query(text, params);
      },
      exec: (sql) => db.exec(sql),
    }),
  };
  return { runner, geloescht: () => geloescht };
}

test("7868: verschwindet die Anrufzeile zwischen Lesen und Schreiben von markAnswered, endet die Bewachung", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await mitKunde(db);
  const { runner, geloescht } = runnerLoeschtVorAbheben(db);
  const a = makePgStore(runner);
  await a.init();
  const call = await legeAn(a);
  assert.equal(a.anrufHierBewacht(call.id), true);
  await a.markAnswered(call.id);
  assert.equal(geloescht(), true);
  assert.equal(a.anrufHierBewacht(call.id), false, "ein Anruf ohne Zeile darf auf der Instanz nicht mehr bewacht sein");
});

test("7868: bleibt die Anrufzeile bei markAnswered erhalten, bleibt der Anruf bewacht", async () => {
  const a = await mitKunde(await pgliteAlsRolleOhneSuperuser());
  const call = await legeAn(a);
  await a.markAnswered(call.id);
  assert.equal(a.anrufHierBewacht(call.id), true);
});

test("8438: verschwindet die Anrufzeile zwischen Lesen und Schreiben von markAnswered, faellt nur dieser Anruf aus der Bewachung, ohne Fehler", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await mitKunde(db);
  const { runner, geloescht } = runnerLoeschtVorAbheben(db);
  const a = makePgStore(runner);
  await a.init();
  const call = await legeAn(a);
  const anderer = await legeAn(a);
  await a.markAnswered(call.id);
  assert.equal(geloescht(), true, "die Zeile muss genau vor dem Schreiben von markAnswered geloescht worden sein");
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM call WHERE id = $1`, [call.id]);
  assert.equal(rows[0].n, 0);
  assert.equal(a.anrufHierBewacht(call.id), false, "ein Anruf ohne Zeile darf auf der Instanz nicht mehr bewacht sein");
  assert.equal(a.bewachteAnrufe().map((eintrag) => eintrag.id).includes(call.id), false, "ein Anruf ohne Zeile darf nicht als laufend zaehlen");
  assert.equal(a.anrufHierBewacht(anderer.id), true, "ein anderer Anruf desselben Kunden bleibt bewacht");
  assert.equal(a.bewachteAnrufe().map((eintrag) => eintrag.id).includes(anderer.id), true);
});

const ANRUFZEILE_LESEN = "SELECT * FROM call WHERE id = $1";

function runnerLoeschtVorZeileLesen(db) {
  let scharf = false;
  let geloescht = false;
  const runner = {
    withClient: (fn) => fn({
      query: async (text, params) => {
        if (scharf && !geloescht && text === ANRUFZEILE_LESEN) {
          geloescht = true;
          await db.query(`DELETE FROM call WHERE id = $1`, [params[0]]);
        }
        return db.query(text, params);
      },
      exec: (sql) => db.exec(sql),
    }),
  };
  return { runner, scharf: () => { scharf = true; }, geloescht: () => geloescht };
}

test("8455: verschwindet die Anrufzeile zwischen Schluesselsuche und Lesen der Zeile, liefert leseCall null statt eines Fehlers", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await mitKunde(db);
  const { runner, scharf, geloescht } = runnerLoeschtVorZeileLesen(db);
  const a = makePgStore(runner);
  await a.init();
  const call = await legeAn(a);
  scharf();
  assert.equal(await a.leseCall(call.id), null, "ein Anruf, dessen Zeile weg ist, gilt als nicht vorhanden");
  assert.equal(geloescht(), true, "die Zeile muss genau vor dem Lesen der Anrufzeile geloescht worden sein");
});

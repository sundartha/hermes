import assert from "node:assert/strict";
import { test } from "node:test";

import { andereInstanzSchreibtZuerst, andereInstanzSpeichertEnde, lesenDesAnrufs } from "../gemeinsam/datenbank-stoerung.js";
import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

async function instanz(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function neuerAnruf(store) {
  const call = store.createCall({ direction: "outbound", from: "+4915112345678", to: "+4915112399001", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(call.id);
  return call;
}

const zeile = async (db, callId) => (await db.query("SELECT status, failure_reason FROM call WHERE id = $1", [callId])).rows[0];

test("Beenden einmal: von zwei Instanzen, die den Anruf als aktiv im Spiegel haben, gewinnt die erste, die zweite meldet verloren und aendert die Zeile nicht", async () => {
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runner);
  const b = await instanz(runner);
  const call = await neuerAnruf(a);
  await b.leseCall(call.id);
  assert.equal((await a.beendeAnrufEinmal(call.id, "completed"))?.id, call.id);
  assert.equal(await b.beendeAnrufEinmal(call.id, "failed"), null);
  assert.deepEqual(await zeile(db, call.id), { status: "completed", failure_reason: null });
});

test("Beenden einmal: speichert eine andere Instanz das Ende, nachdem diese den Anruf noch als laufend gelesen hat, meldet diese verloren, und das Ende der anderen bleibt", async (t) => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await instanz({ withClient: (arbeit) => arbeit(db) });
  const call = await neuerAnruf(a);
  const { schreibt } = andereInstanzSpeichertEnde(call.id, { status: "failed", grund: "busy", endeUm: "2026-01-15T10:30:00.000Z" });
  const andere = await andereInstanzSchreibtZuerst(t, (text) => db.query(text), { ...lesenDesAnrufs(call.id), schreibt });
  const beendet = await a.beendeAnrufEinmal(call.id, "completed", null);
  await andere.beheben();
  assert.equal(beendet, null);
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [BOOTSTRAP_TENANT_ID]);
  assert.deepEqual(await zeile(db, call.id), { status: "failed", failure_reason: "busy" });
});

test("Beenden einmal: ein zweiter Aufruf auf derselben Instanz und ein unbekannter Anruf melden verloren", async () => {
  const { runner } = await makePgTestStore();
  const a = await instanz(runner);
  const call = await neuerAnruf(a);
  assert.equal((await a.beendeAnrufEinmal(call.id, "completed", null))?.id, call.id);
  assert.equal(await a.beendeAnrufEinmal(call.id, "completed", null), null);
  assert.equal(await a.beendeAnrufEinmal("call_gibt_es_nicht", "completed", null), null);
});

test("Beenden einmal: nur der Gewinner schreibt den Grund, der Verlierer aendert failure_reason nicht", async () => {
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runner);
  const b = await instanz(runner);
  const call = await neuerAnruf(a);
  await b.leseCall(call.id);
  assert.equal((await a.beendeAnrufEinmal(call.id, "failed", "el_nicht_angenommen"))?.id, call.id);
  assert.equal(await b.beendeAnrufEinmal(call.id, "failed", "zustand_fehlt"), null);
  assert.deepEqual(await zeile(db, call.id), { status: "failed", failure_reason: "el_nicht_angenommen" });
});

test("Beenden einmal: ohne Grund des Gewinners bleibt failure_reason leer, auch wenn der Verlierer einen nennt", async () => {
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runner);
  const b = await instanz(runner);
  const call = await neuerAnruf(a);
  await b.leseCall(call.id);
  assert.equal((await a.beendeAnrufEinmal(call.id, "completed", null))?.id, call.id);
  assert.equal(await b.beendeAnrufEinmal(call.id, "failed", "zustand_fehlt"), null);
  assert.deepEqual(await zeile(db, call.id), { status: "completed", failure_reason: null });
});

const spiegel = async (store, callId) => {
  const { status, failureReason } = await store.leseCall(callId);
  return { status, failureReason };
};

test("Beenden einmal: der Gewinner traegt Status und Grund im Spiegel und in der Zeile", async () => {
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runner);
  const call = await neuerAnruf(a);
  assert.equal((await a.beendeAnrufEinmal(call.id, "failed", "el_nicht_angenommen"))?.id, call.id);
  assert.deepEqual(await spiegel(a, call.id), { status: "failed", failureReason: "el_nicht_angenommen" });
  assert.deepEqual(await zeile(db, call.id), { status: "failed", failure_reason: "el_nicht_angenommen" });
});

test("Beenden einmal: ein Aufruf mit Grund nach dem Ende setzt keinen failureReason im Spiegel", async () => {
  const { runner } = await makePgTestStore();
  const a = await instanz(runner);
  const call = await neuerAnruf(a);
  assert.equal((await a.beendeAnrufEinmal(call.id, "completed", null))?.id, call.id);
  assert.deepEqual(await spiegel(a, call.id), { status: "completed", failureReason: null });
  assert.equal(await a.beendeAnrufEinmal(call.id, "failed", "zustand_fehlt"), null);
  assert.deepEqual(await spiegel(a, call.id), { status: "completed", failureReason: null });
});

test("Beenden einmal: ein vor dem Ende gesetzter failureReason bleibt beim Gewinner erhalten", async () => {
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runner);
  const call = await neuerAnruf(a);
  await a.recordFailureReason(call.id, "el_nicht_angenommen");
  assert.equal((await a.beendeAnrufEinmal(call.id, "failed", "zustand_fehlt"))?.id, call.id);
  assert.deepEqual(await spiegel(a, call.id), { status: "failed", failureReason: "el_nicht_angenommen" });
  assert.deepEqual(await zeile(db, call.id), { status: "failed", failure_reason: "el_nicht_angenommen" });
});

test("Beenden einmal: ein leerer Grund laesst failureReason im Spiegel und in der Zeile ohne Wert", async () => {
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runner);
  const call = await neuerAnruf(a);
  assert.equal((await a.beendeAnrufEinmal(call.id, "completed", ""))?.id, call.id);
  assert.deepEqual(await spiegel(a, call.id), { status: "completed", failureReason: null });
  assert.deepEqual(await zeile(db, call.id), { status: "completed", failure_reason: null });
});

const ENDE_SPERRE_SQL = `CREATE FUNCTION ende_gesperrt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'ende gesperrt'; END $$;
  CREATE TRIGGER ende_gesperrt BEFORE UPDATE OF status ON call FOR EACH ROW WHEN (NEW.status <> 'active') EXECUTE FUNCTION ende_gesperrt()`;

test("Beenden einmal: lehnt die Datenbank das Ende ab, bleibt der Anruf im Spiegel aktiv und ohne Grund", async () => {
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runner);
  const call = await neuerAnruf(a);
  await db.exec(ENDE_SPERRE_SQL);
  await assert.rejects(a.beendeAnrufEinmal(call.id, "failed", "zustand_fehlt"), /ende gesperrt/);
  assert.deepEqual(await spiegel(a, call.id), { status: "active", failureReason: null });
});

const SPAETE_LEITUNGEN_SQL = `UPDATE call SET call_control_id = $3, el_call_control_id = $4 WHERE tenant_id = $1 AND id = $2`;

function speichertLeitungenVorDemEnde(runner, call, kennungen) {
  const umweg = { an: false };
  umweg.runner = {
    withClient: (fn) =>
      runner.withClient((client, verwerfen) =>
        fn(
          {
            ...client,
            query: async (sql, werte) => {
              if (umweg.an && String(sql).startsWith("WITH beendet AS")) {
                await client.query(SPAETE_LEITUNGEN_SQL, [call.tenantId, call.id, kennungen.callControlId, kennungen.elCallControlId]);
              }
              return client.query(sql, werte);
            },
          },
          verwerfen,
        ),
      ),
  };
  return umweg;
}

test("Beenden einmal: speichert eine andere Instanz die Leitungen zum Angerufenen und zu ElevenLabs erst nach dem Lesen, liefert das Ende genau diese Kennungen zum Auflegen", async () => {
  const { runner } = await makePgTestStore();
  const kennungen = { callControlId: "cc_spaet", elCallControlId: "el_spaet" };
  const anlegen = await instanz(runner);
  const call = await neuerAnruf(anlegen);
  const umweg = speichertLeitungenVorDemEnde(runner, call, kennungen);
  const a = await instanz(umweg.runner);
  umweg.an = true;
  const beendet = await a.beendeAnrufEinmal(call.id, "completed", null);
  assert.equal(beendet?.id, call.id);
  assert.deepEqual({ callControlId: beendet.callControlId, elCallControlId: beendet.elCallControlId }, kennungen);
});

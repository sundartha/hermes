import assert from "node:assert/strict";
import { test } from "node:test";

import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_6759_h5_speichern";
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";
const ZEILE_SQL = `SELECT status, twilio_sid, answered_at, ended_at, assistant_id, telnyx_conversation_id,
  answered_unclear_reason, bridged_at, summary FROM call WHERE id = $1`;
const ANLEGEN_ANFANG = /^INSERT INTO call\n/;
const ANLEGEN_OHNE_AENDERN = /ON CONFLICT \(id\) DO NOTHING/;
const ANRUF_UEBERSCHREIBEN = /ON CONFLICT \(id\) DO UPDATE SET/;
const ANRUF_ZEILE_SCHREIBEN = /INSERT\s+INTO\s+call\b/i;

const KOPIE_AENDERUNG = Object.freeze({
  twilioSid: "CA-nur-in-der-kopie",
  answeredAt: "2026-12-10T08:01:00.000Z",
  assistantId: "assistent-nur-in-der-kopie",
  telnyxConversationId: "konversation-nur-in-der-kopie",
  answeredUnclearReason: "grund-nur-in-der-kopie",
  bridgedAt: "2026-12-10T08:02:00.000Z",
});

function protokollierenderLaeufer(runner, protokoll) {
  return {
    withClient: (arbeit) =>
      runner.withClient((client) =>
        arbeit({
          ...client,
          query: (text, werte) => {
            protokoll.push(text);
            return client.query(text, werte);
          },
        }),
      ),
  };
}

async function instanzAuf(runner) {
  const instanz = makePgStore(runner);
  await instanz.init();
  return instanz;
}

async function legeAnrufAn(store) {
  const call = store.createCall({ direction: "outbound", from: "+4930555026759", to: "+4915112366759", goal: "Termin", tenantId: MANDANT, provider: "telnyx" });
  await store.persistCall(call.id);
  await store.drainFlushes();
  return call.id;
}

async function zeileLesen(db, callId) {
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  return (await db.query(ZEILE_SQL, [callId])).rows[0] ?? null;
}

async function speichern(store) {
  await store.save();
  await store.drainFlushes();
}

function aendereKopie(kopie) {
  Object.assign(kopie, KOPIE_AENDERUNG);
}

async function mitEigenemAnruf() {
  const { store, db, runner } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  const protokoll = [];
  const a = await instanzAuf(protokollierenderLaeufer(runner, protokoll));
  await a.ensureTenant(MANDANT);
  const callId = await legeAnrufAn(a);
  return { a, db, runner, protokoll, callId };
}

test("Speichern H5-1: aendert eine Instanz ihren eigenen Anruf nur in der Kopie, laesst ihr Speichern die Zeile unveraendert", async () => {
  const { a, db, callId } = await mitEigenemAnruf();
  const vorher = await zeileLesen(db, callId);
  aendereKopie(await a.leseCall(callId));

  await speichern(a);

  assert.deepEqual(await zeileLesen(db, callId), vorher, "das Speichern schreibt keinen Anruf: die Zeile behaelt ihren Stand, die Aenderung der Kopie erreicht die Datenbank nicht");
});

test("Speichern H5-2: das Anlegen ist ein reines Anlegen und kein Statement des Speicherns ueberschreibt eine Anrufzeile", async () => {
  const { a, protokoll, callId } = await mitEigenemAnruf();
  const anlegen = protokoll.filter((text) => ANRUF_ZEILE_SCHREIBEN.test(text));
  assert.equal(anlegen.length, 1, "genau ein Statement legt die Anrufzeile an");
  assert.match(anlegen[0], ANLEGEN_ANFANG, "das Anlegen beginnt mit INSERT INTO call und Zeilenumbruch");
  assert.match(anlegen[0], ANLEGEN_OHNE_AENDERN, "das Anlegen aendert eine bestehende Zeile nicht (ON CONFLICT (id) DO NOTHING)");
  protokoll.length = 0;
  aendereKopie(await a.leseCall(callId));

  await speichern(a);

  assert.deepEqual(
    protokoll.filter((text) => ANRUF_ZEILE_SCHREIBEN.test(text) || ANRUF_UEBERSCHREIBEN.test(text)),
    [],
    "das Speichern setzt kein Statement ab, das eine Anrufzeile schreibt oder per ON CONFLICT (id) DO UPDATE SET ueberschreibt",
  );
});

test("Speichern H5-3: B hat den Anruf von A gelesen und aendert ihre Kopie; nach dem Ende durch A setzt das Speichern von B nichts zurueck", async () => {
  const { a, db, runner, callId } = await mitEigenemAnruf();
  const b = await instanzAuf(runner);
  const kopieVonB = await b.leseCall(callId);
  assert.equal(kopieVonB?.id, callId, "B hat den Anruf von A gelesen");
  await a.setzeZusammenfassung(callId, "Termin am Freitag bestaetigt");
  await a.endCallRecord(callId, "completed");
  const nachEnde = await zeileLesen(db, callId);
  assert.equal(nachEnde.status, "completed");
  aendereKopie(kopieVonB);

  await speichern(b);

  assert.deepEqual(await zeileLesen(db, callId), nachEnde, "das Speichern von B schreibt den gelesenen Anruf nicht zurueck: Status, Ende, Zusammenfassung und Kennungen bleiben wie von A geschrieben");
});

test("Speichern H5-4: fehlt die Zeile eines eigenen Anrufs beim bestaetigten Schreiben, ist er hier nicht mehr bewacht und das Speichern legt ihn nicht wieder an", async () => {
  const { a, db, callId } = await mitEigenemAnruf();
  assert.equal(a.anrufHierBewacht(callId), true, "der eigene Anruf ist nach dem Anlegen bewacht");
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  await db.query("DELETE FROM call WHERE id = $1", [callId]);

  assert.equal(await a.setzeZusammenfassung(callId, "zu spaet"), null);

  assert.equal(a.anrufHierBewacht(callId), false, "ein Schreiben, das die Zeile eines bestaetigt angelegten Anrufs fehlend findet, loest die Bewachung ohne ein Speichern");
  await speichern(a);
  assert.equal(await zeileLesen(db, callId), null, "das Speichern legt die fehlende Anrufzeile nicht wieder an");
});

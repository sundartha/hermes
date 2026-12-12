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

const ANLEGEN_GESPERRT = /anlegen gesperrt/;
const ANLEGEN_SPERREN_SQL = `CREATE FUNCTION anlegen_gesperrt_h5() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION 'anlegen gesperrt'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER anlegen_gesperrt_h5 BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION anlegen_gesperrt_h5()`;
const ZEILE_LOESCHEN_SQL = "DELETE FROM call WHERE id = $1";
const FREMDES_ENDE_SQL = "UPDATE call SET status = 'completed', ended_at = $2 WHERE id = $1";
const FREMDES_ENDE_AT = "2026-12-10T08:05:00.000Z";
const AUFLEGE_KENNUNG = "cc-h5-kennung";
const UNBEKANNTE_KENNUNG = "call_gibt_es_nirgends";
const ANBIETER_ERGEBNIS = Object.freeze({ outcome: "completed", reason: "h5" });

async function zeileLoeschen(db, callId) {
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  await db.query(ZEILE_LOESCHEN_SQL, [callId]);
}

test("Speichern H5-5: ein Schreiber aus anrufe.js findet die Zeile eines bestaetigt angelegten eigenen Anrufs fehlend: kein Fehler, die Kopie ist verworfen und das Speichern legt die Zeile nicht wieder an", async () => {
  const { a, db, callId } = await mitEigenemAnruf();
  await zeileLoeschen(db, callId);

  await a.markAnswered(callId);

  assert.equal(a.getCall(callId), null, "die Kopie eines Anrufs, dessen Zeile fehlt, ist nach dem Schreiben verworfen");
  assert.equal(a.anrufHierBewacht(callId), false, "der Anruf ist nach dem Schreiben auf die fehlende Zeile nicht mehr bewacht");
  await speichern(a);
  assert.equal(await zeileLesen(db, callId), null, "das Speichern legt die fehlende Anrufzeile nicht wieder an");
});

test("Speichern H5-5: ein Schreiben auf eine unbekannte Kennung ohne Kopie laesst die Kopie eines anderen eigenen Anrufs stehen", async () => {
  const { a, db, callId } = await mitEigenemAnruf();
  const vorher = await zeileLesen(db, callId);

  assert.equal(await a.setzeZusammenfassung(UNBEKANNTE_KENNUNG, "niemand"), null);

  assert.equal(a.getCall(callId)?.id, callId, "die Kopie des eigenen Anrufs bleibt, wenn ein Schreiben auf eine andere, unbekannte Kennung keine Zeile findet");
  assert.equal(a.anrufHierBewacht(callId), true, "der eigene Anruf bleibt bewacht");
  assert.deepEqual(await zeileLesen(db, callId), vorher);
});

test("Speichern H5-6: die Zeile ist da, aber das Ende trifft sie nicht, weil eine andere Instanz den Anruf schon beendet hat: die Kopie bleibt und die Zeile ist unveraendert", async () => {
  const { a, db, callId } = await mitEigenemAnruf();
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  await db.query(FREMDES_ENDE_SQL, [callId, FREMDES_ENDE_AT]);
  const vorher = await zeileLesen(db, callId);

  await a.endCallRecord(callId, "failed");

  assert.equal(a.getCall(callId)?.id, callId, "trifft das Schreiben eine vorhandene Zeile nicht, bleibt die Kopie lesbar");
  assert.deepEqual(await zeileLesen(db, callId), vorher, "die von der anderen Instanz beendete Zeile bleibt unveraendert");
});

test("Speichern H5-7: ist das Anlegen gescheitert, verwerfen Schreiber aus anrufe.js, das Anbieter-Ergebnis und die Kennung die Kopie nicht und legen keine Zeile an", async () => {
  const { store, db, runner } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  const a = await instanzAuf(runner);
  await a.ensureTenant(MANDANT);
  await db.exec(ANLEGEN_SPERREN_SQL);
  const call = a.createCall({ direction: "outbound", from: "+4930555026759", to: "+4915112366759", goal: "Termin", tenantId: MANDANT, provider: "telnyx" });
  await a.drainFlushes();

  await a.markAnswered(call.id);
  assert.equal(a.getCall(call.id)?.id, call.id, "nach gescheitertem Anlegen bleibt die Kopie nach einem Schreiber aus anrufe.js");
  await a.recordProviderCallResult(call.id, ANBIETER_ERGEBNIS);
  assert.equal(a.getCall(call.id)?.id, call.id, "nach gescheitertem Anlegen bleibt die Kopie nach dem Anbieter-Ergebnis");
  await a.recordCallControlId(call.id, AUFLEGE_KENNUNG);
  assert.equal(a.getCall(call.id)?.id, call.id, "nach gescheitertem Anlegen bleibt die Kopie nach der Kennung");

  await assert.rejects(a.persistCall(call.id), ANLEGEN_GESPERRT);
  await speichern(a);
  assert.equal(await zeileLesen(db, call.id), null, "es entsteht keine Anrufzeile");
});

test("Speichern H5-8: die Kennung auf einen bestaetigt angelegten Anruf mit fehlender Zeile verwirft die Kopie; dieselbe, schon gesetzte Kennung bei vorhandener Zeile laesst sie stehen", async () => {
  const { a, db, callId } = await mitEigenemAnruf();
  await a.recordCallControlId(callId, AUFLEGE_KENNUNG);
  assert.equal(a.getCall(callId)?.callControlId, AUFLEGE_KENNUNG);

  await a.recordCallControlId(callId, AUFLEGE_KENNUNG);
  assert.equal(a.getCall(callId)?.id, callId, "dieselbe, schon gesetzte Kennung schreibt nichts und laesst die Kopie stehen");

  const zweite = await legeAnrufAn(a);
  await zeileLoeschen(db, zweite);
  await a.recordCallControlId(zweite, AUFLEGE_KENNUNG);
  assert.equal(a.getCall(zweite), null, "die Kennung auf einen bestaetigt angelegten Anruf mit fehlender Zeile verwirft die Kopie");
  assert.equal(a.anrufHierBewacht(zweite), false);
});

const NUTZUNG_SCHREIBEN = /\busage\b/;
const POSTEINGANG_SCHREIBEN = /\bnotification\b/;
const KONVERSATION_SETZEN_SQL = "UPDATE call SET elevenlabs_conversation_id = $2 WHERE id = $1";
const KONVERSATION_VON_A = "konversation-h5-anruf-a";
const FREMDE_KONVERSATION = "konversation-h5-niemand";

function stoerbarerLaeufer(runner, protokoll, stoerung) {
  return {
    withClient: (arbeit) =>
      runner.withClient((client) =>
        arbeit({
          ...client,
          query: (text, werte) => {
            protokoll.push(text);
            const treffer = stoerung.schreiber.find(({ muster }) => muster.test(text));
            if (treffer) return Promise.reject(treffer.fehler);
            return client.query(text, werte);
          },
        }),
      ),
  };
}

async function mitStoerbaremAnruf() {
  const { store, db, runner } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  const protokoll = [];
  const stoerung = { schreiber: [] };
  const a = await instanzAuf(stoerbarerLaeufer(runner, protokoll, stoerung));
  await a.ensureTenant(MANDANT);
  const callId = await legeAnrufAn(a);
  const vorher = await zeileLesen(db, callId);
  protokoll.length = 0;
  return { a, db, protokoll, stoerung, callId, vorher };
}

function scheiterndesFlushen(fehler) {
  return async () => {
    throw fehler;
  };
}

async function pruefeAnrufUnberuehrt({ db, protokoll, callId, vorher }) {
  assert.deepEqual(await zeileLesen(db, callId), vorher, "die Anrufzeile bleibt beim gestoerten Speichern unveraendert");
  assert.deepEqual(
    protokoll.filter((text) => ANRUF_ZEILE_SCHREIBEN.test(text) || ANRUF_UEBERSCHREIBEN.test(text)),
    [],
    "das gestoerte Speichern setzt kein Statement ab, das eine Anrufzeile schreibt oder ueberschreibt",
  );
}

async function pruefeErholung(a, stoerung) {
  stoerung.schreiber.splice(0);
  await a.save();
  await assert.doesNotReject(a.drainFlushes(), "nach dem Ende der Stoerung gelingt das Speichern wieder");
}

test("Speichern H5-9a: scheitert nur das Flush-Schreiben, wirft save() nicht, drainFlushes() lehnt mit genau diesem Fehler ab, bis ein spaeteres Speichern gelingt", async () => {
  const fall = await mitStoerbaremAnruf();
  const { a } = fall;
  const flushFehler = new Error("flush abgelehnt h5-9a");

  await assert.doesNotReject(async () => a.save(scheiterndesFlushen(flushFehler)));

  await assert.rejects(a.drainFlushes(), (fehler) => fehler === flushFehler, "scheitert nur der Flush, meldet drainFlushes() genau dessen Fehler");
  await assert.rejects(a.drainFlushes(), (fehler) => fehler === flushFehler, "solange kein Speichern gelang, meldet auch ein zweiter Abruf den Fehler des Flushs");
  await pruefeAnrufUnberuehrt(fall);
  await pruefeErholung(a, fall.stoerung);
});

test("Speichern H5-9b: scheitert nur das Schreiben der Nutzung, lehnt drainFlushes() mit genau diesem Fehler ab", async () => {
  const fall = await mitStoerbaremAnruf();
  const { a, stoerung } = fall;
  const nutzungFehler = new Error("nutzung abgelehnt h5-9b");
  stoerung.schreiber = [{ muster: NUTZUNG_SCHREIBEN, fehler: nutzungFehler }];

  await a.save();

  await assert.rejects(a.drainFlushes(), (fehler) => fehler === nutzungFehler, "scheitert nur die Nutzung, meldet drainFlushes() genau deren Fehler");
  await pruefeAnrufUnberuehrt(fall);
  await pruefeErholung(a, stoerung);
});

test("Speichern H5-9c: scheitert nur das Schreiben des Posteingangs, lehnt drainFlushes() mit genau diesem Fehler ab", async () => {
  const fall = await mitStoerbaremAnruf();
  const { a, stoerung } = fall;
  const posteingangFehler = new Error("posteingang abgelehnt h5-9c");
  stoerung.schreiber = [{ muster: POSTEINGANG_SCHREIBEN, fehler: posteingangFehler }];

  a.addNotification("Hinweis h5-9c", "Benachrichtigung ohne Anruf");
  await a.save();

  await assert.rejects(a.drainFlushes(), (fehler) => fehler === posteingangFehler, "scheitert nur der Posteingang, meldet drainFlushes() genau dessen Fehler");
  await pruefeAnrufUnberuehrt(fall);
  await pruefeErholung(a, stoerung);
});

test("Speichern H5-9d: scheitern Flush und Nutzung, lehnt drainFlushes() mit dem Fehler des Flushs ab, nicht mit dem der Nutzung", async () => {
  const fall = await mitStoerbaremAnruf();
  const { a, stoerung } = fall;
  const flushFehler = new Error("flush abgelehnt h5-9d");
  const nutzungFehler = new Error("nutzung abgelehnt h5-9d");
  stoerung.schreiber = [{ muster: NUTZUNG_SCHREIBEN, fehler: nutzungFehler }];

  await a.save(scheiterndesFlushen(flushFehler));

  await assert.rejects(a.drainFlushes(), (fehler) => fehler === flushFehler, "scheitern mehrere Schreiber, geht der Fehler des Flushs vor");
  await pruefeAnrufUnberuehrt(fall);
  await pruefeErholung(a, stoerung);
});

test("Speichern H5-10: die Suche ueber die Datenbank findet den angelegten Anruf des Mandanten und seine Konversation", async () => {
  const { a, db, callId } = await mitEigenemAnruf();
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  await db.query(KONVERSATION_SETZEN_SQL, [callId, KONVERSATION_VON_A]);

  const anrufe = await a.anrufeDesMandanten(MANDANT);

  assert.deepEqual(anrufe.map((anruf) => anruf.id), [callId], "anrufeDesMandanten liefert genau den angelegten Anruf aus der Datenbank");
  const zweite = await legeAnrufAn(a);
  assert.equal(await a.anderesAnrufMitKonversation(zweite, KONVERSATION_VON_A), true, "die Konversation des ersten Anrufs ist fuer einen anderen Anruf belegt");
  assert.equal(await a.anderesAnrufMitKonversation(zweite, FREMDE_KONVERSATION), false, "eine Konversation, die kein Anruf traegt, ist frei");
  assert.equal(await a.anderesAnrufMitKonversation(callId, KONVERSATION_VON_A), false, "die eigene Konversation zaehlt fuer denselben Anruf nicht als belegt");
});

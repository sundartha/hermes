import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeReadRoutes } from "../../src/routes/api-read.ts";
import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_anzeige_lesen";
const ZIEL = "+4915112349966";
const JETZT = "2026-11-22T18:50:00.000Z";

function neuerZustand() {
  const zustand = {
    abfragen: 0,
    fehler: false,
    zaehlen: () => {
      zustand.abfragen += 1;
    },
  };
  return zustand;
}

function zaehlenderRunner(db, zustand) {
  return {
    withClient: (fn) => {
      if (zustand.fehler) throw new Error("db weg");
      return fn({
        query: (text, params) => {
          zustand.zaehlen();
          return db.query(text, params);
        },
        exec: (sql) => db.exec(sql),
      });
    },
  };
}

async function neueInstanz(db, zustand = neuerZustand()) {
  const store = makePgStore(zaehlenderRunner(db, zustand));
  await store.init();
  return store;
}

async function anrufAnlegen(db) {
  await neueInstanz(db);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
}

async function abfrage(store, callId) {
  const tenant = {
    requestTenant: () => KUNDE,
    requireTenant: () => KUNDE,
    tenantOwnsCall: (call, tenantId) => call.tenantId === tenantId,
  };
  const app = express();
  app.use(makeReadRoutes({ store, config: {}, audit: () => {}, tenant }));
  const http = await new Promise((listening) => {
    const server = app.listen(0, () => listening(server));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${http.address().port}/api/calls/${callId}`);
    return { status: antwort.status, body: antwort.headers.get("content-type")?.includes("json") ? await antwort.json() : {} };
  } finally {
    await new Promise((closed) => http.close(closed));
  }
}

async function zweiInstanzen() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await anrufAnlegen(db);
  const zustand = neuerZustand();
  const a = await neueInstanz(db, zustand);
  const b = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await a.persistCall(call.id);
  await b.leseCall(call.id);
  await b.markInboundElNachlaufStarted(call.id, JETZT);
  return { a, zustand, id: call.id };
}

test("Anzeige: Nachlauf der anderen Instanz zeigt completed", async () => {
  const { a, id } = await zweiInstanzen();
  assert.equal((await abfrage(a, id)).body.status, "completed");
});

test("Anzeige: Lesefehler der Datenbank ergibt auf der Instanz mit Kopie 500 und eine Zeile mit Präfix, nie den Spiegelstand", async () => {
  const { a, zustand, id } = await zweiInstanzen();
  const log = mock.method(console, "error", () => {});
  zustand.fehler = true;
  const antwort = await abfrage(a, id);
  zustand.fehler = false;
  const zeilen = log.mock.calls.map((aufruf) => String(aufruf.arguments[0]));
  log.mock.restore();
  assert.equal(antwort.status, 500, "ein Lesefehler darf nicht den Stand der Kopie zeigen");
  assert.equal(antwort.body.status, undefined);
  assert.ok(zeilen.includes("[pg] leseCall fehlgeschlagen:"), zeilen.join("|"));
});

test("leseCallUngebunden liest auch für einen eigenen Anruf die Datenbankzeile", async () => {
  const { a, zustand, id } = await zweiInstanzen();
  zustand.abfragen = 0;
  const call = await a.leseCallUngebunden(id);
  assert.ok(zustand.abfragen > 0, "auch ein eigener Anruf wird aus der Datenbank gelesen");
  assert.equal(call.id, id);
  assert.equal(call.elNachlaufStartedAt, JETZT, "der Nachlauf der anderen Instanz steht auf der Zeile");
});

test("leseCallUngebunden liest einen fremden Anruf aus der Datenbank", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await anrufAnlegen(db);
  const a = await neueInstanz(db);
  const zustand = neuerZustand();
  const b = await neueInstanz(db, zustand);
  const call = a.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await a.persistCall(call.id);
  const gelesen = await b.leseCallUngebunden(call.id);
  assert.equal(gelesen.id, call.id);
  assert.ok(zustand.abfragen > 0);
});

test("Anzeige: trägt der Spiegel den Nachlauf schon, liest die Route trotzdem die Datenbank und antwortet bei Lesefehler mit 500", async () => {
  const { a, zustand, id } = await zweiInstanzen();
  await a.markInboundElNachlaufStarted(id, JETZT);
  const log = mock.method(console, "error", () => {});
  zustand.fehler = true;
  const antwort = await abfrage(a, id);
  zustand.fehler = false;
  const zeilen = log.mock.calls.map((aufruf) => String(aufruf.arguments[0]));
  log.mock.restore();
  assert.equal(antwort.status, 500, "auch mit Nachlauf in der Kopie zeigt die Route nur die Zeile");
  assert.equal(antwort.body.status, undefined);
  assert.ok(zeilen.includes("[pg] leseCall fehlgeschlagen:"), zeilen.join("|"));
});

test("Anzeige: unbekannter Anruf ergibt 404", async () => {
  const { a } = await zweiInstanzen();
  const antwort = await abfrage(a, "gibt-es-nicht");
  assert.equal(antwort.status, 404);
});

async function beendetVonAnderer(status) {
  const db = await pgliteAlsRolleOhneSuperuser();
  await anrufAnlegen(db);
  const zustand = neuerZustand();
  const a = await neueInstanz(db, zustand);
  const b = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await a.persistCall(call.id);
  await b.leseCall(call.id);
  await b.setzeZusammenfassung(call.id, "Termin vereinbart");
  await b.trueUpAnsweredAt(call.id, "2026-11-22T18:51:00.000Z");
  await b.addTranscript(call.id, "agent", "Guten Tag");
  await b.persistCall(call.id);
  await b.save();
  await b.recordFailureReason(call.id, "el_uebergabe_gescheitert");
  await b.endCallRecord(call.id, status);
  return { a, b, zustand, id: call.id };
}

for (const status of ["completed", "failed"]) {
  test(`Anzeige: Kopie active, Zeile ${status} -> die Route zeigt die Zeile samt Zeiten, Zusammenfassung, Grund und Transkript`, async () => {
    const { a, b, id } = await beendetVonAnderer(status);
    const zeile = await b.leseCallUngebunden(id);
    const { body } = await abfrage(a, id);
    assert.equal(body.status, status);
    assert.equal(body.answeredAt, "2026-11-22T18:51:00.000Z");
    assert.equal(body.endedAt, zeile.endedAt);
    assert.ok(body.endedAt);
    assert.equal(body.summary, "Termin vereinbart");
    assert.equal(body.failureReason, "el_uebergabe_gescheitert");
    assert.equal(body.transcript.length, 1);
    assert.equal(body.transcript[0].text, "Guten Tag");
  });
}

test("Anzeige: leseCallUngebunden liefert auf der Instanz mit Kopie den Stand der Zeile", async () => {
  const { a, zustand, id } = await beendetVonAnderer("completed");
  zustand.abfragen = 0;
  const call = await a.leseCallUngebunden(id);
  assert.equal(call.status, "completed", "die Zeile gilt, nicht der Status der Kopie");
  assert.ok(zustand.abfragen > 0);
});

test("Anzeige: Kopie und Zeile active -> Spiegelstand", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await anrufAnlegen(db);
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await a.persistCall(call.id);
  const antwort = await abfrage(a, call.id);
  assert.equal(antwort.body.status, "active");
  assert.equal(antwort.body.endedAt ?? null, null);
});

test("Anzeige: Kopie schon beendet -> die Route zeigt die abweichende Zeile, nicht die eigene Kopie", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await anrufAnlegen(db);
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await a.persistCall(call.id);
  await b.leseCall(call.id);
  const eigen = await a.leseCall(call.id);
  eigen.summary = "Eigene Zusammenfassung";
  await a.endCallRecord(call.id, "completed");
  await db.query(`UPDATE call SET summary = 'Fremde Zusammenfassung' WHERE id = $1`, [call.id]);
  const { body } = await abfrage(a, call.id);
  assert.equal(body.status, "completed");
  assert.equal(body.summary, "Fremde Zusammenfassung", "die Zeile gilt, nicht die Zusammenfassung der Kopie");
});

test("Anzeige: Zeile fehlt -> 404 ohne Fehlerzeile, nie der Spiegelstand", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await anrufAnlegen(db);
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await a.persistCall(call.id);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  assert.equal((await db.query(`DELETE FROM call WHERE id = $1 RETURNING id`, [call.id])).rows.length, 1);
  const log = mock.method(console, "error", () => {});
  const antwort = await abfrage(a, call.id);
  const zeilen = log.mock.calls.length;
  log.mock.restore();
  assert.equal(antwort.status, 404, "ohne Zeile zeigt die Route keinen Stand der Kopie");
  assert.equal(antwort.body.status, undefined);
  assert.equal(zeilen, 0);
});

test("Anzeige: Kopie und Zeile active mit abweichenden Werten -> die Route zeigt die Werte der Zeile", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await anrufAnlegen(db);
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await a.persistCall(call.id);
  const eigen = await a.leseCall(call.id);
  eigen.summary = "Eigene Zusammenfassung";
  eigen.transcript.push({ role: "agent", text: "Eigener Satz", at: JETZT });
  await db.query(`UPDATE call SET summary = 'Fremde Zusammenfassung', answered_at = '2026-11-22T18:59:00.000Z' WHERE id = $1`, [call.id]);
  const log = mock.method(console, "error", () => {});
  const { body } = await abfrage(a, call.id);
  const zeilen = log.mock.calls.length;
  log.mock.restore();
  assert.equal(body.status, "active");
  assert.equal(body.summary, "Fremde Zusammenfassung", "die Zeile gilt, nicht die Zusammenfassung der Kopie");
  assert.equal(body.transcript.length, 0);
  assert.equal(body.answeredAt, "2026-11-22T18:59:00.000Z");
  assert.equal(zeilen, 0);
});

test("Anzeige: Kopie schon beendet und Zeile mit gleich vielen Transkriptzeilen -> die Route zeigt die Zusammenfassung der Zeile", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await anrufAnlegen(db);
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await a.persistCall(call.id);
  await a.addTranscript(call.id, "agent", "Eigener Satz");
  call.summary = "Eigene Zusammenfassung";
  await a.endCallRecord(call.id, "completed");
  await db.query(`UPDATE call SET summary = 'Fremde Zusammenfassung' WHERE id = $1`, [call.id]);
  const zeilen = await db.query(`SELECT text FROM transcript_segment WHERE call_id = $1`, [call.id]);
  assert.equal(zeilen.rows.length, 1);
  const { body } = await abfrage(a, call.id);
  assert.equal(body.status, "completed");
  assert.equal(body.transcript.length, 1);
  assert.equal(body.summary, "Fremde Zusammenfassung", "die Zeile gilt, nicht die Zusammenfassung der Kopie");
});

async function eigenerGespeicherterAnruf() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await anrufAnlegen(db);
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await a.persistCall(call.id);
  await a.drainFlushes();
  return { db, a, call };
}

async function genauEineZeileAendern(db, callId, zuweisung) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  const geaendert = await db.query(`UPDATE call SET ${zuweisung} WHERE id = $1 RETURNING id`, [callId]);
  assert.equal(geaendert.rows.length, 1);
}

test("Anzeige: Kopie active, Zeile completed mit gleich vielen Transkriptzeilen -> die Route zeigt die Zeile", async () => {
  const { db, a, call } = await eigenerGespeicherterAnruf();
  await genauEineZeileAendern(db, call.id, "status = 'completed', summary = 'Termin vereinbart'");
  const { body } = await abfrage(a, call.id);
  assert.equal(body.status, "completed");
  assert.equal(body.summary, "Termin vereinbart");
});

test("Anzeige: Kopie schon beendet, Zeile mit gleich vielen Transkriptzeilen -> eine nur in der Zeile stehende Zusammenfassung erscheint", async () => {
  const { db, a, call } = await eigenerGespeicherterAnruf();
  await a.endCallRecord(call.id, "completed");
  await genauEineZeileAendern(db, call.id, "summary = 'Fremde Zusammenfassung'");
  const { body } = await abfrage(a, call.id);
  assert.equal(body.status, "completed");
  assert.equal(body.summary, "Fremde Zusammenfassung", "die Zeile gilt, auch wenn die Kopie keine Zusammenfassung hat");
});

test("Anzeige: Kopie schon beendet, Zeile mit mehr Transkriptzeilen -> Endstand, Zusammenfassung, Transkript und Grund aus der Zeile", async () => {
  const { db, a, call } = await eigenerGespeicherterAnruf();
  const b = await neueInstanz(db);
  await b.leseCall(call.id);
  await b.addTranscript(call.id, "agent", "Guten Tag");
  await b.drainFlushes();
  call.summary = "Eigene Zusammenfassung";
  await a.endCallRecord(call.id, "cancelled");
  await genauEineZeileAendern(db, call.id, "status = 'completed', summary = 'Fremde Zusammenfassung', failure_reason = 'el_uebergabe_gescheitert'");
  const { body } = await abfrage(a, call.id);
  assert.equal(body.status, "completed", "die Zeile gilt, nicht der Endstand der Kopie");
  assert.equal(body.summary, "Fremde Zusammenfassung");
  assert.equal(body.failureReason, "el_uebergabe_gescheitert");
  assert.deepEqual(body.transcript.map((zeile) => zeile.text), ["Guten Tag"]);
});

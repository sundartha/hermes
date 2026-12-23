import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { seedCall, seedState } from "../helpers.js";
import { makePgStore, pgliteAlsRolleOhneSuperuser, starteHermesAufPglite } from "../pg-helpers.js";

const KUNDE = "t_6759_h14_zeile";
const ABSENDER = "+4930555006759";
const ZIEL = "+4915112346759";
const HTTP_NOT_FOUND = 404;
const HTTP_FEHLER = 500;
const LESEFEHLER_LOG = "[pg] leseCall fehlgeschlagen:";
const ANGENOMMEN_AM = "2026-01-01T00:00:00.000Z";
const HOECHSTDAUER_S = 2;
const KAPPUNGSGRUND = "max-duration-cap";
const LAUFENDER_ANRUF = "call_6759_h14_neustart";
const FRISTEN_TAKT_MS = "40";
const KAPPUNG_ZEITGRENZE_MS = 120_000;

const runnerFuer = (db, lage = { kaputt: false }) => ({
  withClient: (arbeit) => {
    if (lage.kaputt) return Promise.reject(new Error("db weg"));
    return arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) });
  },
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db, lage) {
  const store = makePgStore(runnerFuer(db, lage));
  await store.init();
  return store;
}

async function datenbankMitKunde() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await neueInstanz(db);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  return db;
}

async function angelegt(store, { answeredAt } = {}) {
  const call = store.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Termin vereinbaren", tenantId: KUNDE, provider: "telnyx" });
  if (answeredAt) call.answeredAt = answeredAt;
  await store.persistCall(call.id);
  return call;
}

async function anzeige(store, callId) {
  const tenant = {
    requestTenant: () => KUNDE,
    requireTenant: () => KUNDE,
    tenantOwnsCall: (call, tenantId) => call.tenantId === tenantId,
  };
  const app = express();
  app.use(makeReadRoutes({ store, config: {}, audit: () => {}, tenant }));
  const server = await new Promise((lauscht) => {
    const offen = app.listen(0, "127.0.0.1", () => lauscht(offen));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls/${callId}`);
    return { status: antwort.status, body: antwort.headers.get("content-type")?.includes("json") ? await antwort.json() : {} };
  } finally {
    await new Promise((geschlossen) => server.close(geschlossen));
  }
}

test("6759 H14-1: B hat den Anruf von A gelesen, A beendet ihn, B liefert ueber leseCall und GET /api/calls/:id completed", async () => {
  const db = await datenbankMitKunde();
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  const call = await angelegt(a);
  assert.equal((await b.leseCall(call.id)).status, "active");

  await a.endCallRecord(call.id, "completed");

  assert.equal((await b.leseCall(call.id)).status, "completed", "B liest die Zeile, nicht die Kopie von vorher");
  const { status, body } = await anzeige(b, call.id);
  assert.equal(status, 200);
  assert.equal(body.status, "completed");
});

test("6759 H14-2: B hat den Anruf gelesen, A schreibt Zusammenfassung, Ergebnis, erfasste Felder und Zeitzone, ein zweites leseCall auf B liefert die Werte von A", async () => {
  const db = await datenbankMitKunde();
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  const call = await angelegt(a);
  await b.leseCall(call.id);

  await a.recordProviderCallResult(call.id, { summary: "Termin am Freitag vereinbart", objectiveAchieved: "yes" });
  await a.recordProviderCollectedFields(call.id, { appointmentDate: "2026-12-18", appointmentTime: "10:30", amount: 45, currency: "EUR" });
  await a.recordCalleeConfirmedTimezone(call.id, { timezone: "Europe/Vienna", origin: "callee", confirmedAt: ANGENOMMEN_AM });

  const gelesen = await b.leseCall(call.id);
  assert.equal(gelesen.summary, "Termin am Freitag vereinbart", "B liest die Zusammenfassung von A aus der Zeile");
  assert.equal(gelesen.objectiveAchieved, "yes");
  assert.deepEqual(
    [gelesen.appointmentDate, gelesen.appointmentTime, Number(gelesen.amount), gelesen.currency],
    ["2026-12-18", "10:30", 45, "EUR"],
  );
  assert.equal(gelesen.calleeConfirmedTimezone, "Europe/Vienna");
});

test("6759 H14-3: nach einem Neustart liefert GET /api/calls/:id den laufenden Anruf als active, und der Fristen-Lauf beendet ihn bei Hoechstdauer", { timeout: KAPPUNG_ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({
    env: { FRISTEN_TAKT_MS: FRISTEN_TAKT_MS },
    seed: seedState({ calls: [seedCall({ id: LAUFENDER_ANRUF, status: "active", answeredAt: null, maxDurationS: HOECHSTDAUER_S })] }),
  });
  t.after(() => srv.stop());

  const vorher = await abrufMitFrist(`${srv.localUrl}/api/calls/${LAUFENDER_ANRUF}`);
  assert.equal(vorher.status, 200);
  assert.equal((await vorher.json()).status, "active", "ein Neustart verliert keinen laufenden Anruf");

  await srv.sql("UPDATE call SET answered_at = $2 WHERE id = $1", [LAUFENDER_ANRUF, ANGENOMMEN_AM]);
  const zeile = await srv.warteBis(t, async () => {
    const { rows } = await srv.sql("SELECT status, failure_reason FROM call WHERE id = $1", [LAUFENDER_ANRUF]);
    return rows[0]?.status !== "active" && rows[0];
  });
  assert.equal(zeile.failure_reason, KAPPUNGSGRUND, "der Fristen-Lauf beendet den Anruf bei Hoechstdauer");
  const nachher = await abrufMitFrist(`${srv.localUrl}/api/calls/${LAUFENDER_ANRUF}`);
  assert.notEqual((await nachher.json()).status, "active");
});

test("6759 H14-4: ein auf A angelegter Aktionspunkt ist auf B ueber callActionItems lesbar, ohne dass B den Anruf gelesen hat", async () => {
  const db = await datenbankMitKunde();
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  const call = await angelegt(a);
  await a.addActionItem(call.id, "Fahrzeugschein mitbringen", "todo");
  await a.addActionItem(call.id, "Rueckruf am Montag", "todo");

  const gelesen = await b.callActionItems(call.id);

  assert.deepEqual(gelesen.map((punkt) => punkt.text), ["Fahrzeugschein mitbringen", "Rueckruf am Montag"]);
});

async function vonAndererInstanzBeendet() {
  const db = await datenbankMitKunde();
  const lage = { kaputt: false };
  const a = await neueInstanz(db, lage);
  const b = await neueInstanz(db);
  const call = await angelegt(a, { answeredAt: ANGENOMMEN_AM });
  await b.leseCall(call.id);
  await b.addTranscript(call.id, "agent", "Guten Tag");
  await b.setzeZusammenfassung(call.id, "Termin vereinbart");
  await b.endCallRecord(call.id, "failed", { grund: "el_uebergabe_gescheitert" });
  return { a, b, lage, id: call.id };
}

test("6759 H14-5: auf der Instanz mit eigener Kopie zeigt GET /api/calls/:id Status, Zeiten, Zusammenfassung, Grund und Transkript der Zeile, die eine andere Instanz beendet hat", async () => {
  const { a, b, id } = await vonAndererInstanzBeendet();
  const zeile = await b.leseCall(id);

  const { status, body } = await anzeige(a, id);

  assert.equal(status, 200);
  assert.equal(body.status, "failed", "die Zeile gilt, nicht der Status der Kopie");
  assert.equal(body.answeredAt, ANGENOMMEN_AM);
  assert.ok(body.endedAt);
  assert.equal(body.endedAt, zeile.endedAt);
  assert.equal(body.summary, "Termin vereinbart");
  assert.equal(body.failureReason, "el_uebergabe_gescheitert");
  assert.deepEqual(body.transcript.map((eintrag) => eintrag.text), ["Guten Tag"]);
});

test("6759 H14-5: ein Lesefehler auf der Instanz mit eigener Kopie ergibt 500 mit Protokollzeile, nie 404 und nie den Stand der Kopie", async (t) => {
  const { a, lage, id } = await vonAndererInstanzBeendet();
  const fehler = t.mock.method(console, "error", () => {});
  lage.kaputt = true;
  const { status, body } = await anzeige(a, id);
  lage.kaputt = false;

  const zeilen = fehler.mock.calls.map((aufruf) => String(aufruf.arguments[0]));
  assert.notEqual(status, HTTP_NOT_FOUND, "ein Lesefehler ist nie nicht gefunden");
  assert.equal(status, HTTP_FEHLER, "ein Lesefehler zeigt nie den Stand der Kopie");
  assert.equal(body.status, undefined);
  assert.ok(zeilen.includes(LESEFEHLER_LOG), zeilen.join("|"));
});

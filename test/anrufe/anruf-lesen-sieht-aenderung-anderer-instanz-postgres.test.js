import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import {
  mitInstanzHinterDatenbankRelais,
  mitInstanzenAufEchtemPostgres,
} from "./instanzen-auf-echtem-postgres.js";

const HTTP_OK = 200;
const HTTP_NICHT_VERFUEGBAR = 503;
const HTTP_NICHT_GEFUNDEN = 404;
const EINE_ZEILE = 1;
const ANRUF = "call_h7c2a_kopie";
const GRUND = "von Instanz A beendet";
const BEENDEN_SQL = "UPDATE call SET status = 'completed', failure_reason = $2 WHERE id = $1";
const LOESCHEN_SQL = "DELETE FROM call WHERE id = $1";
const ZEILE_SQL = "SELECT status, failure_reason FROM call WHERE id = $1";

const lies = (instanz, id) => abrufMitFrist(`${instanz.localUrl}/api/calls/${id}`);

test("H7c2a-1: GET /api/calls/:id auf Instanz B zeigt den Stand, den Instanz A nach dem Laden von B geschrieben hat", async (t) => {
  await mitInstanzenAufEchtemPostgres(t, { anrufe: [ANRUF] }, async ({ instanzen: [, b], sql }) => {
    assert.equal((await sql(BEENDEN_SQL, [ANRUF, GRUND])).rowCount, EINE_ZEILE, "Anruf von Instanz A beendet");
    const antwort = await lies(b, ANRUF);
    assert.equal(antwort.status, HTTP_OK);
    const anruf = await antwort.json();
    assert.equal(anruf.status, "completed");
    assert.equal(anruf.failureReason, GRUND);
  });
});

test("H7c2a-2: POST /api/calls/:id/cancel auf Instanz B behandelt einen von A beendeten Anruf als beendet", async (t) => {
  await mitInstanzenAufEchtemPostgres(t, { anrufe: [ANRUF] }, async ({ instanzen: [, b], sql }) => {
    assert.equal((await sql(BEENDEN_SQL, [ANRUF, GRUND])).rowCount, EINE_ZEILE, "Anruf von Instanz A beendet");
    const antwort = await abrufMitFrist(`${b.localUrl}/api/calls/${ANRUF}/cancel`, { method: "POST" });
    assert.equal(antwort.status, HTTP_OK);
    assert.deepEqual(await antwort.json(), { status: "completed" });
    assert.deepEqual((await sql(ZEILE_SQL, [ANRUF])).rows[0], { status: "completed", failure_reason: GRUND });
    assert.equal((await (await lies(b, ANRUF)).json()).status, "completed");
  });
});

test("H7c2a-4: hängt die Datenbank, antwortet GET /api/calls/:id auf Instanz B mit 503 statt 404", async (t) => {
  await mitInstanzHinterDatenbankRelais(t, { anrufe: [ANRUF] }, async ({ a: b, relais }) => {
    relais.anhalten();
    try {
      const antwort = await lies(b, ANRUF);
      assert.equal(antwort.status, HTTP_NICHT_VERFUEGBAR);
    } finally {
      relais.fortsetzen();
    }
  });
});

test("H7c2a-5: ist der Anruf in der Datenbank nicht mehr da, antwortet GET /api/calls/:id auf Instanz B mit 404", async (t) => {
  await mitInstanzenAufEchtemPostgres(t, { anrufe: [ANRUF] }, async ({ instanzen: [, b], sql }) => {
    assert.equal((await sql(LOESCHEN_SQL, [ANRUF])).rowCount, EINE_ZEILE, "Anruf stand vor dem Loeschen in der Datenbank");
    const antwort = await lies(b, ANRUF);
    assert.equal(antwort.status, HTTP_NICHT_GEFUNDEN);
  });
});

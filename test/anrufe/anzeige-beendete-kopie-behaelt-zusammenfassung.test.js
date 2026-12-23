import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_anzeige_beendet_kopie";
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


async function beendeteKopie({ eigen, zeile }) {
  const db = await pgliteAlsRolleOhneSuperuser();
  await anrufAnlegen(db);
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: "+4930555000322", to: ZIEL, goal: "Test", tenantId: KUNDE });
  await a.persistCall(call.id);
  await a.endCallRecord(call.id, "completed");
  Object.assign(call, eigen);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  const geaendert = await db.query(
    `UPDATE call SET status = 'failed', summary = $2, failure_reason = $3, answered_at = $4, ended_at = $5 WHERE id = $1 RETURNING id`,
    [call.id, zeile.summary ?? null, zeile.failureReason ?? null, zeile.answeredAt ?? null, zeile.endedAt ?? null],
  );
  assert.equal(geaendert.rows.length, 1, "die Zeile des Anrufs wird geändert");
  for (const [role, text] of [["agent", "Erste Zeile"], ["user", "Zweite Zeile"]])
    await db.query(`INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1,$2,$3,$4,$5)`, [call.id, KUNDE, role, text, JETZT]);
  return { a, id: call.id };
}

test("Anzeige: auf der Instanz mit beendeter Kopie zeigt die Route die Zusammenfassung und alle Transkriptzeilen der Zeile", async () => {
  const { a, id } = await beendeteKopie({ eigen: { summary: "Eigene Zusammenfassung" }, zeile: { summary: "Alte Zusammenfassung" } });
  const { body } = await abfrage(a, id);
  assert.equal(body.summary, "Alte Zusammenfassung", "die Zeile gilt, nicht die Zusammenfassung der Kopie");
  assert.deepEqual(body.transcript.map((zeile) => zeile.text), ["Erste Zeile", "Zweite Zeile"]);
});

test("Anzeige: beendete Kopie ohne Zusammenfassung nimmt die der Zeile", async () => {
  const { a, id } = await beendeteKopie({ eigen: { summary: "" }, zeile: { summary: "Zeilen-Zusammenfassung" } });
  assert.equal((await abfrage(a, id)).body.summary, "Zeilen-Zusammenfassung");
});

test("Anzeige: auf der Instanz mit beendeter Kopie zeigt die Route den Fehlergrund der Zeile", async () => {
  const mitWert = await beendeteKopie({ eigen: { failureReason: "y" }, zeile: { failureReason: "x" } });
  assert.equal((await abfrage(mitWert.a, mitWert.id)).body.failureReason, "x", "die Zeile gilt, nicht der Fehlergrund der Kopie");
  const leer = await beendeteKopie({ eigen: { failureReason: null }, zeile: { failureReason: "x" } });
  assert.equal((await abfrage(leer.a, leer.id)).body.failureReason, "x");
});

test("Anzeige: auf der Instanz mit beendeter Kopie zeigt die Route Status und Zeiten der Zeile", async () => {
  const gesetzt = await beendeteKopie({
    eigen: { answeredAt: "2026-11-22T18:51:00.000Z", endedAt: "2026-11-22T19:00:00.000Z" },
    zeile: { answeredAt: "2026-11-22T18:52:00.000Z", endedAt: "2026-11-22T19:30:00.000Z" },
  });
  const { body } = await abfrage(gesetzt.a, gesetzt.id);
  assert.equal(body.status, "failed", "die Zeile gilt, nicht der Status der Kopie");
  assert.equal(body.answeredAt, "2026-11-22T18:52:00.000Z");
  assert.equal(body.endedAt, "2026-11-22T19:30:00.000Z");
  const leer = await beendeteKopie({ eigen: { answeredAt: null, endedAt: null }, zeile: { answeredAt: "2026-11-22T18:52:00.000Z", endedAt: "2026-11-22T19:30:00.000Z" } });
  const leerBody = (await abfrage(leer.a, leer.id)).body;
  assert.equal(leerBody.answeredAt, "2026-11-22T18:52:00.000Z");
  assert.equal(leerBody.endedAt, "2026-11-22T19:30:00.000Z");
});

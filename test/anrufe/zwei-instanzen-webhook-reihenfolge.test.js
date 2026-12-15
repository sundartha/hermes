import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { warteBis } from "../pg-helpers.js";
import { antwortVon, mitInstanzenAufPostgres, signierteZustellung } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const ANRUF = "call_kernweg_t4";
const STATUS_SQL = "SELECT status FROM call WHERE id = $1";
const ANGENOMMEN_LOG = `"callId":"${ANRUF}","status":"in-progress"`;

const statusZustellung = (signer, callStatus) => ({
  ...signierteZustellung(signer, { callId: ANRUF, felder: { CallStatus: callStatus, CallSid: `CA_${ANRUF}` } }),
  pfad: `/voice/status?callId=${ANRUF}`,
});

const zeigtEndstatus = async (instanz) => {
  const antwort = await abrufMitFrist(`${instanz.localUrl}/api/calls/${ANRUF}`);
  assert.equal(antwort.status, HTTP_OK);
  return (await antwort.json()).status;
};

const statusBis = (t, { sql, aenderungen }, erwartet) =>
  warteBis(t, { quellen: [aenderungen] }, async () => {
    const { status } = (await sql(STATUS_SQL, [ANRUF])).rows[0];
    return status === erwartet && status;
  });

const angenommenBis = (t, instanz) =>
  warteBis(t, { quellen: [instanz.ereignisse], kind: instanz.child, ausgabe: () => instanz.stdout }, () =>
    instanz.stdout.includes(ANGENOMMEN_LOG),
  );

async function sende(instanz, zustellung) {
  assert.equal((await antwortVon(instanz, zustellung)).status, HTTP_OK);
}

test("T4 A zuerst: Abheben auf Instanz A, danach Auflegen auf Instanz B beendet den Anruf, beide Instanzen zeigen den Endstatus", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitInstanzenAufPostgres(t, { anrufe: [ANRUF], aenderungen: true }, async ({ instanzen: [a, b], sql, signer, aenderungen }) => {
    await sende(a, statusZustellung(signer, "in-progress"));
    await angenommenBis(t, a);
    await sende(b, statusZustellung(signer, "completed"));
    assert.equal(await statusBis(t, { sql, aenderungen }, "completed"), "completed");
    assert.equal(await zeigtEndstatus(a), "completed");
    assert.equal(await zeigtEndstatus(b), "completed");
  });
});

test("T4 B zuerst: Auflegen auf Instanz B, danach Abheben auf Instanz A setzt den Anruf nicht wieder auf aktiv", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitInstanzenAufPostgres(t, { anrufe: [ANRUF], aenderungen: true }, async ({ instanzen: [a, b], sql, signer, aenderungen }) => {
    await sende(b, statusZustellung(signer, "completed"));
    await statusBis(t, { sql, aenderungen }, "completed");
    await sende(a, statusZustellung(signer, "in-progress"));
    await angenommenBis(t, a);
    assert.equal((await sql(STATUS_SQL, [ANRUF])).rows[0].status, "completed");
    assert.equal(await zeigtEndstatus(a), "completed");
    assert.equal(await zeigtEndstatus(b), "completed");
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import pg from "pg";
import { poolAufTestdatenbank } from "../abrechnung/server-mit-testdatenbank.js";
import { neueTestdatenbank } from "../testdatenbank.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";

const BRUECKE_ZEIT = "2026-11-10T10:00:00.000Z";
const EL_BEIN = "v3:el-bein-1";
const BOOTSTRAP = "owner";
const HTTP_OK = 200;
const SPEICHER_OEFFNER = [
  () => import("../../src/store/eingang.ts?bruecke-spalten-1").then(oeffneSpeicherAn),
  () => import("../../src/store/eingang.ts?bruecke-spalten-2").then(oeffneSpeicherAn),
  () => import("../../src/store/eingang.ts?bruecke-spalten-3").then(oeffneSpeicherAn),
  () => import("../../src/store/eingang.ts?bruecke-spalten-4").then(oeffneSpeicherAn),
  () => import("../../src/store/eingang.ts?bruecke-spalten-5").then(oeffneSpeicherAn),
  () => import("../../src/store/eingang.ts?bruecke-spalten-6").then(oeffneSpeicherAn),
];

let zaehler = 0;

async function speicherOeffnen(db) {
  const echterPool = pg.Pool;
  process.env.DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "hermes-bruecke-spalten-"));
  Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
  poolAufTestdatenbank(db);
  try {
    return await SPEICHER_OEFFNER[zaehler++]();
  } finally {
    pg.Pool = echterPool;
  }
}

async function neueDatenbank() {
  const db = await neueTestdatenbank();
  const store = await speicherOeffnen(db);
  return { db, store };
}

const neuerAnruf = () => ({
  direction: "outbound",
  from: "+4930111222333",
  to: "+4915112345678",
  goal: "Bruecke-Spalten-Roundtrip",
  tenantId: BOOTSTRAP,
});

test("K1+K3: bridgedAt und elCallControlId ueberleben Reopen und spaetere Schreibvorgaenge, Nachbarspalten verrutschen nicht", async () => {
  const { db, store } = await neueDatenbank();
  const call = store.createCall({ ...neuerAnruf(), callerIsOwner: true });
  await store.persistCall(call.id);
  await store.recordBridgedAt(call.id, BRUECKE_ZEIT);
  await store.recordElCallControlId(call.id, EL_BEIN);

  const erster = await speicherOeffnen(db);
  const geladen = await erster.leseCall(call.id);
  assert.equal(geladen.bridgedAt, BRUECKE_ZEIT);
  assert.equal(geladen.elCallControlId, EL_BEIN);
  assert.equal(geladen.callerIsOwner, true);

  await erster.recordFailureReason(call.id, "unreachable:probe");
  const zweiter = await speicherOeffnen(db);
  assert.equal((await zweiter.leseCall(call.id)).bridgedAt, BRUECKE_ZEIT);
  assert.equal((await zweiter.leseCall(call.id)).elCallControlId, EL_BEIN);
});

test("K2: ohne Werte sind beide Felder null", async () => {
  const { db, store } = await neueDatenbank();
  const call = store.createCall(neuerAnruf());
  await store.persistCall(call.id);
  const geladen = await (await speicherOeffnen(db)).leseCall(call.id);
  assert.equal(geladen.bridgedAt, null);
  assert.equal(geladen.elCallControlId, null);
});

test("K5: die Kundensicht der Anrufabfrage enthaelt keines der beiden Felder", async () => {
  const { store } = await neueDatenbank();
  const call = store.createCall(neuerAnruf());
  const stehend = await store.leseCall(call.id);
  stehend.bridgedAt = BRUECKE_ZEIT;
  stehend.elCallControlId = EL_BEIN;
  const { makeReadRoutes } = await import("../../src/anrufe/routen/api-read.ts");
  const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
  const app = express();
  app.use(
    makeReadRoutes({
      store,
      config: withConfigNamespaces({ llmModel: "claude-haiku-4-5", voiceEngine: "budget" }),
      audit: () => {},
      tenant: {
        requestTenant: () => BOOTSTRAP,
        requireTenant: () => BOOTSTRAP,
        tenantOwnsCall: (angerufen, mandant) => angerufen.tenantId === mandant,
      },
    }),
  );
  const server = await new Promise((fertig) => {
    const lauscher = app.listen(0, () => fertig(lauscher));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls/${call.id}`);
    assert.equal(antwort.status, HTTP_OK);
    const sicht = await antwort.json();
    assert.equal(sicht.id, call.id);
    assert.equal("bridgedAt" in sicht, false);
    assert.equal("elCallControlId" in sicht, false);
  } finally {
    await new Promise((zu) => server.close(zu));
  }
});

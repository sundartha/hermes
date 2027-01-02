import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mock, test } from "node:test";
import express from "express";

import { registerPublicRoutes } from "../../src/app.ts";

import { ueberwacheClients } from "../../src/utils/pg-pool.ts";
import { mitRoutenServer } from "../anrufe/routen-server.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makePgTestStore } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const CONFIG = { server: { deployedCommit: "b8c0ffee", webDistDir: "kein-web" } };

async function mitHealthz({ config = CONFIG, healthzOptionen }, aufruf) {
  const { store } = await makePgTestStore();
  const router = express.Router();
  registerPublicRoutes({ app: router, config, store, healthzOptionen });
  return mitRoutenServer(router, aufruf);
}

test("Reißt eine ausgeliehene Datenbankverbindung ab, bleibt Hermes am Leben, und nach dem Zurückgeben behandelt wieder der Pool ihre Fehler", () => {
  const protokoll = mock.method(console, "error", () => {});
  try {
    const pool = new EventEmitter();
    const verbindung = new EventEmitter();
    ueberwacheClients(pool, "haupt");
    pool.emit("acquire", verbindung);
    assert.doesNotThrow(() => verbindung.emit("error", new Error("abgerissen")), "ein Fehler ohne Hörer würde den Prozess beenden");
    pool.emit("release", undefined, verbindung);
    assert.throws(() => verbindung.emit("error", new Error("abgerissen")), /abgerissen/, "nach dem Zurückgeben hört Hermes nicht mehr selbst zu");
  } finally {
    protokoll.mock.restore();
  }
});

test("Healthz: ein Fehler der Zeitplan-Abfrage wird zum Serverfehler statt zum haengenden Aufruf", async () => {
  const protokoll = mock.method(console, "error", () => {});
  try {
    const healthzOptionen = { zeitplaene: () => Promise.reject(new Error("zeitplan kaputt")) };
    const status = await mitHealthz({ healthzOptionen }, async (basis) => (await abrufMitFrist(`${basis}/healthz`)).status);
    assert.equal(status, HTTP_FEHLER);
  } finally {
    protokoll.mock.restore();
  }
});

test("Healthz: ohne Zeitplaene und Warnungen kommt nur ok, Commit und Instanz", async () => {
  const config = { server: CONFIG.server, telemetry: { telemetryInstanceId: "inst-1" } };
  const antwort = await mitHealthz({ config }, async (basis) => {
    const res = await abrufMitFrist(`${basis}/healthz`);
    return { status: res.status, koerper: await res.json() };
  });
  assert.deepEqual(antwort, { status: HTTP_OK, koerper: { ok: true, commit: "b8c0ffee", instanz: "inst-1" } });
});

test("Healthz: abgewiesene Webhooks, zu lange Anrufe und ueberfaellige Zeitplaene stehen als Zahl in der Antwort", async () => {
  const protokoll = mock.method(console, "error", () => {});
  try {
    const healthzOptionen = {
      zeitplaene: () => Promise.resolve(["wartung"]),
      fruehwarnung: () => ({ webhooksAbgewiesen: 3, anrufeUeberHoechstdauer: 2 }),
    };
    const koerper = await mitHealthz({ healthzOptionen }, async (basis) => (await abrufMitFrist(`${basis}/healthz`)).json());
    assert.deepEqual(koerper, {
      ok: true,
      commit: "b8c0ffee",
      zeitplaeneUeberfaellig: 1,
      webhooksAbgewiesen: 3,
      anrufeUeberHoechstdauer: 2,
    });
  } finally {
    protokoll.mock.restore();
  }
});

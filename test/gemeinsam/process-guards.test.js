import { test } from "node:test";
import assert from "node:assert/strict";
import { onUnhandledRejection, onUncaughtException } from "../../src/process-guards.ts";
import { fehlerausgabeVon } from "../gemeinsam/fehlerausgabe.js";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { ROOT } from "../helpers.js";
import express from "express";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { registerPublicRoutes } from "../../src/app.js";
import { mitRoutenServer } from "../anrufe/routen-server.js";

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const CONFIG = { server: { deployedCommit: "pg-test", webDistDir: "kein-web" } };

async function healthz() {
  const router = express.Router();
  registerPublicRoutes({ app: router, config: CONFIG, store: {} });
  return mitRoutenServer(router, async (basis) => {
    const antwort = await abrufMitFrist(`${basis}/healthz`);
    return { status: antwort.status, koerper: await antwort.json() };
  });
}

const ABGELEHNT_UND_NIEMAND_FAENGT = `
import "./src/process-guards.ts";
import { gemeldeterSchaden } from "./src/utils/lokale-gesundheit.ts";
Promise.reject(new Error("vergessen"));
await new Promise((weiter) => setImmediate(weiter));
console.log(JSON.stringify({ schaden: gemeldeterSchaden() }));
`;

test("Eine abgelehnte Promise, die niemand fängt, macht Hermes nicht krank", { timeout: 60_000 }, async () => {
  const befehl = [process.execPath, "--input-type=module", "-e", ABGELEHNT_UND_NIEMAND_FAENGT];
  const { status, stdout, ausgabe } = await skriptLauf("Prozess mit abgelehnter Promise", befehl, { cwd: ROOT });
  assert.equal(status, 0, ausgabe);
  assert.deepEqual(JSON.parse(stdout), { schaden: null });
});

test("B8-01: eine abgefangene unhandledRejection macht /healthz nicht krank", async () => {
  fehlerausgabeVon(() => onUnhandledRejection(new Error("einzelne-rejection")));
  assert.equal((await healthz()).status, HTTP_OK);
});

test("B8-02: eine abgefangene uncaughtException macht /healthz dauerhaft krank (503, Schaden fehler)", async () => {
  fehlerausgabeVon(() => onUncaughtException(new Error("schwerer-fehler")));
  assert.equal((await healthz()).status, HTTP_SERVICE_UNAVAILABLE);
  assert.deepEqual(await healthz(), {
    status: HTTP_SERVICE_UNAVAILABLE,
    koerper: { ok: false, schaden: "fehler", commit: "pg-test" },
  });
});

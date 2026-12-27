import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { registerPublicRoutes } from "../../src/app.js";
import { mitRoutenServer } from "../anrufe/routen-server.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const POOL_STAU_MS = 300_000;
const MONOTONER_START_MS = 1000;
const WANDUHR_START_MS = Date.parse("2026-12-01T08:00:00.000Z");
const GESTAUTER_POOL = Object.freeze({ wartend: 1, offen: 1 });

test("Staut der Datenbank-Pool 300 000 ms nach der monotonen Uhr, antwortet /healthz 503; ein Sprung der Wanduhr zählt nicht", async (t) => {
  let monoton = MONOTONER_START_MS;
  let wanduhr = WANDUHR_START_MS;
  t.mock.method(performance, "now", () => monoton);
  t.mock.method(Date, "now", () => wanduhr);
  const app = express();
  registerPublicRoutes({ app, config: withConfigNamespaces({}), store: { poolZustand: () => GESTAUTER_POOL } });

  await mitRoutenServer(app, async (basis) => {
    const healthz = () => abrufMitFrist(`${basis}/healthz`);
    assert.equal((await healthz()).status, HTTP_OK, "der Stau beginnt erst");
    wanduhr += 2 * POOL_STAU_MS;
    monoton += POOL_STAU_MS - 1;
    assert.equal((await healthz()).status, HTTP_OK, "nur die Wanduhr ist gesprungen, der Stau dauert noch keine 300 000 ms");
    monoton += 1;
    const antwort = await healthz();
    assert.equal(antwort.status, HTTP_SERVICE_UNAVAILABLE, "der Pool staut seit 300 000 ms");
    assert.equal((await antwort.json()).schaden, "pool");
  });
});

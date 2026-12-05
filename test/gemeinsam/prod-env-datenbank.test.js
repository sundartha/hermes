import { test } from "node:test";
import assert from "node:assert/strict";
import { prodEnv, blueprintEnv } from "../prod-env.js";
import { pgStartUmgebung } from "./pg-start-umgebung.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";

const ADRESSE = "postgres://hilfe@127.0.0.1:5432/hermes";

test("prodEnv traegt ohne Vorgabe keine Datenbank-Adresse und ueberschreibt die der pglite-Hilfe nicht", () => {
  for (const bauen of [prodEnv, blueprintEnv]) {
    assert.equal("DATABASE_URL" in bauen(), false);
    assert.equal(pgStartUmgebung(ADRESSE, bauen()).DATABASE_URL, ADRESSE);
  }
});

test("prodEnv gibt eine ausdruecklich gesetzte Datenbank-Adresse unveraendert weiter", () => {
  assert.equal(prodEnv({ DATABASE_URL: ADRESSE }).DATABASE_URL, ADRESSE);
});

test("Hermes bootet auf pglite unter den ausgelieferten Live-Werten", async () => {
  const srv = await starteHermesAufPglite({ env: prodEnv() });
  try {
    const health = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(health.status, 200);
  } finally {
    await srv.stop();
  }
});

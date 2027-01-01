import assert from "node:assert/strict";
import { test } from "node:test";

import { ANRUFPAUSE_PATH } from "../../src/begriffe/betriebswege.ts";
import { makeInternAnrufpauseRoutes } from "../../src/betrieb/routen/intern-anrufpause.ts";
import { DEPLOY_TOKEN_MIN_LENGTH } from "../../src/betrieb/routen/intern-anrufe-laufend.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitRoutenServer } from "./routen-server.js";

const HTTP_OK = 200;
const TOKEN = "t".repeat(DEPLOY_TOKEN_MIN_LENGTH);

async function pauseLesen(store) {
  const router = makeInternAnrufpauseRoutes({ config: { auth: { deployToken: TOKEN } }, store });
  const antwort = await mitRoutenServer(router, (basis) =>
    abrufMitFrist(`${basis}${ANRUFPAUSE_PATH}`, { headers: { authorization: `Bearer ${TOKEN}` } }),
  );
  return { status: antwort.status, koerper: await antwort.json() };
}

for (const [art, geworfen] of [
  ["mit Fehlerobjekt", new Error("kaputt")],
  ["ohne Fehlerobjekt", null],
]) {
  test(`Ist der globale Stopp nicht lesbar, gilt er als an: Lesen scheitert ${art}`, async (t) => {
    t.mock.method(console, "error", () => {});
    const store = { anrufpauseGelesen: () => Promise.reject(geworfen) };
    assert.deepEqual(await pauseLesen(store), { status: HTTP_OK, koerper: { an: true } });
  });
}

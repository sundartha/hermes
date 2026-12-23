import assert from "node:assert/strict";
import { test } from "node:test";

import { ANRUFPAUSE_PATH } from "../../src/begriffe/betriebswege.ts";
import { makeInternAnrufpauseRoutes } from "../../src/routes/intern-anrufpause.js";
import { DEPLOY_TOKEN_MIN_LENGTH } from "../../src/routes/intern-anrufe-laufend.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitRoutenServer } from "../anrufe/routen-server.js";

const HTTP_OK = 200;
const TOKEN = "t".repeat(DEPLOY_TOKEN_MIN_LENGTH);
const LOGMARKE = "[anrufpause] nicht lesbar, gilt als aktiv:";

async function pauseLesen(store) {
  const zeilen = [];
  const { error } = console;
  console.error = (...teile) => zeilen.push(teile.join(" "));
  try {
    const router = makeInternAnrufpauseRoutes({ config: { auth: { deployToken: TOKEN } }, store });
    const antwort = await mitRoutenServer(router, (basis) =>
      abrufMitFrist(`${basis}${ANRUFPAUSE_PATH}`, { headers: { authorization: `Bearer ${TOKEN}` } }),
    );
    return { status: antwort.status, koerper: await antwort.json(), zeilen };
  } finally {
    console.error = error;
  }
}

const SPEICHER_OHNE_LESEWEG = [
  ["ohne jeden Leseweg", {}],
  ["nur mit dem alten Kopie-Leser", { anrufpauseAktiv: () => false }],
];

for (const [fall, store] of SPEICHER_OHNE_LESEWEG) {
  test(`Anrufpause: ein Speicher ${fall} meldet die Pause ueber GET /intern/anrufpause als aktiv`, async () => {
    const antwort = await pauseLesen(store);
    assert.equal(antwort.status, HTTP_OK);
    assert.deepEqual(antwort.koerper, { an: true });
    assert.equal(antwort.zeilen.length, 1, "die Fehlerzeile nennt, dass die Pause nicht lesbar ist");
    assert.ok(antwort.zeilen[0].startsWith(LOGMARKE), antwort.zeilen[0]);
  });
}

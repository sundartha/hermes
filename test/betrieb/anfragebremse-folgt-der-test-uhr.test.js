import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const HTTP_OK = 200;
const HTTP_TOO_MANY = 429;
const ANFRAGEN_JE_MINUTE = 2;
const FENSTER_S = 60;
const MS_JE_SEKUNDE = 1000;
const IM_FENSTER_VORGESTELLT_MS = 25_000;
const BIS_ZUM_FENSTERENDE_MS = 35_000;
const KIND_FRIST = { timeout: 60_000 };
const BESUCHER = { "CF-Connecting-IP": "203.0.113.1" };

const BREMSE_ENV = {
  RATE_LIMIT_PER_MIN: String(ANFRAGEN_JE_MINUTE),
  SERVER_INSTANCES: "1",
};

const ruftAuf = (srv) => abrufMitFrist(`${srv.localUrl}/healthz`, { headers: BESUCHER });

async function gebremst(srv) {
  const antwort = await ruftAuf(srv);
  assert.equal(antwort.status, HTTP_TOO_MANY);
  return Number(antwort.headers.get("retry-after"));
}

test("anfragebremse-folgt-der-test-uhr: bei angehaltener Uhr nennt die Bremse nach 25 s vorgestellter Zeit noch 35 s Wartezeit und laesst nach weiteren 35 s wieder durch", KIND_FRIST, async () => {
  const srv = await starteHermesAufPglite({ env: BREMSE_ENV });
  try {
    await uhrAnhalten(srv);
    for (let anfrage = 0; anfrage < ANFRAGEN_JE_MINUTE; anfrage += 1) {
      assert.equal((await ruftAuf(srv)).status, HTTP_OK, "bis zum Limit antwortet Hermes dem Besucher");
    }
    assert.equal(await gebremst(srv), FENSTER_S, "die erste gebremste Anfrage wartet das ganze Fenster von 60 s (RATE_WINDOW_MS in src/utils/middleware.ts)");

    await uhrVorstellen(srv, IM_FENSTER_VORGESTELLT_MS);
    assert.equal(
      await gebremst(srv),
      FENSTER_S - IM_FENSTER_VORGESTELLT_MS / MS_JE_SEKUNDE,
      "die Bremse rechnet mit der Zeitquelle: nach 25 s vorgestellter Test-Uhr bleiben vom Fenster genau 35 s Wartezeit",
    );

    await uhrVorstellen(srv, BIS_ZUM_FENSTERENDE_MS);
    assert.equal(
      (await ruftAuf(srv)).status,
      HTTP_OK,
      "ist das Fenster auf der Test-Uhr abgelaufen, laesst die Bremse die naechste Anfrage wieder durch",
    );
  } finally {
    await srv.stop();
  }
});

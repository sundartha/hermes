import assert from "node:assert/strict";
import { test } from "node:test";

import { nowSeconds, seedState, seedCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { CONSULT_DONE_SUMMARY_WAIT_MS, CONSULT_POLL_HOLD_MS } from "../../src/consult/delivery.ts";

const ANRUF = "call_lange_abfrage_test_uhr";
const MS_JE_S = 1000;
const HTTP_OK = 200;

const HALTEFRIST_DER_LANGEN_ABFRAGE_MS = CONSULT_POLL_HOLD_MS;
const WARTEZEIT_AUF_DIE_ZUSAMMENFASSUNG_MS = CONSULT_DONE_SUMMARY_WAIT_MS;
const LETZTE_MILLISEKUNDE = 1;
const ANRUF_LAEUFT_SEIT_MS = 5000;
const ANRUF_ENDETE_VOR_MS = 2000;

const HOECHSTENS_AUF_EINE_RUNDE_WARTEN_MS = 20_000;
const HOECHSTENS_AUF_DIE_ANTWORT_WARTEN_MS = 30_000;
const TESTFRIST_MS = 60_000;

const RUECKFRAGE_ENV = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
});

const vorMs = (ms) => new Date(nowSeconds() * MS_JE_S - ms).toISOString();

const laufenderAnruf = () =>
  seedState({
    calls: [
      seedCall({
        id: ANRUF,
        status: "active",
        direction: "outbound",
        maxDurationS: 300,
        answeredAt: vorMs(ANRUF_LAEUFT_SEIT_MS),
      }),
    ],
  });

const beendeterAnrufOhneZusammenfassung = () =>
  seedState({
    settings: { allowSummaries: true },
    calls: [
      seedCall({
        id: ANRUF,
        status: "completed",
        direction: "outbound",
        answeredAt: vorMs(ANRUF_LAEUFT_SEIT_MS),
        endedAt: vorMs(ANRUF_ENDETE_VOR_MS),
        summary: null,
        transcript: [{ role: "agent", text: "Guten Tag, hier spricht Hermes.", at: vorMs(ANRUF_LAEUFT_SEIT_MS) }],
      }),
    ],
  });

const langeAbfrage = (srv) =>
  abrufMitFrist(`${srv.localUrl}/api/calls/${ANRUF}/consult`, {}, { wartezeitMs: HOECHSTENS_AUF_DIE_ANTWORT_WARTEN_MS });

const weitereRundeAbwarten = (srv) => srv.rundeAbwarten(ANRUF, HOECHSTENS_AUF_EINE_RUNDE_WARTEN_MS);

async function nochOffen(anfrage) {
  const naechsteRunde = new Promise(setImmediate).then(() => "offen");
  return Promise.race([anfrage.then(() => "beantwortet"), naechsteRunde]);
}

async function mitServer(seed, ablauf) {
  const srv = await starteHermesAufPglite({ env: RUECKFRAGE_ENV, seed });
  try {
    return await ablauf(srv);
  } finally {
    await srv.stop();
  }
}

async function bisVorDieGrenzeVorstellen(srv, grenzeMs) {
  await uhrAnhalten(srv);
  const anfrage = langeAbfrage(srv);
  anfrage.catch(() => {});
  await weitereRundeAbwarten(srv);
  await weitereRundeAbwarten(srv);

  await uhrVorstellen(srv, grenzeMs - LETZTE_MILLISEKUNDE);
  await weitereRundeAbwarten(srv);
  return { anfrage };
}

test(
  "bei angehaltener Test-Uhr bleibt die lange Abfrage ihre Haltefrist minus 1 ms offen und endet nach der letzten Millisekunde mit event none",
  { timeout: TESTFRIST_MS },
  () =>
    mitServer(laufenderAnruf(), async (srv) => {
      const { anfrage } = await bisVorDieGrenzeVorstellen(srv, HALTEFRIST_DER_LANGEN_ABFRAGE_MS);
      assert.equal(
        await nochOffen(anfrage),
        "offen",
        "eine Millisekunde vor Ablauf der Haltefrist auf der Test-Uhr dreht die lange Abfrage weiter ihre Runden",
      );

      await uhrVorstellen(srv, LETZTE_MILLISEKUNDE);
      const antwort = await anfrage;
      assert.equal(antwort.status, HTTP_OK);
      assert.equal(
        (await antwort.json()).event,
        "none",
        "genau mit Ablauf der Haltefrist auf der Test-Uhr endet die lange Abfrage ohne Ereignis",
      );
    }),
);

test(
  "bei angehaltener Test-Uhr wartet die lange Abfrage auf einen beendeten Anruf ihre Wartezeit minus 1 ms auf die Zusammenfassung und meldet nach der letzten Millisekunde done",
  { timeout: TESTFRIST_MS },
  () =>
    mitServer(beendeterAnrufOhneZusammenfassung(), async (srv) => {
      const { anfrage } = await bisVorDieGrenzeVorstellen(srv, WARTEZEIT_AUF_DIE_ZUSAMMENFASSUNG_MS);
      assert.equal(
        await nochOffen(anfrage),
        "offen",
        "eine Millisekunde vor Ablauf der Wartezeit auf der Test-Uhr wartet die lange Abfrage weiter auf die Zusammenfassung",
      );

      await uhrVorstellen(srv, LETZTE_MILLISEKUNDE);
      const antwort = await anfrage;
      assert.equal(antwort.status, HTTP_OK);
      assert.equal(
        (await antwort.json()).event,
        "done",
        "genau mit Ablauf der Wartezeit auf der Test-Uhr meldet die lange Abfrage done",
      );
    }),
);

test(
  "bei angehaltener Test-Uhr endet die offene lange Abfrage beim Beenden des Servers mit event none, ohne dass der Test die Uhr vorstellt",
  { timeout: TESTFRIST_MS },
  async () => {
    const srv = await starteHermesAufPglite({ env: RUECKFRAGE_ENV, seed: laufenderAnruf() });
    let antwort;
    try {
      await uhrAnhalten(srv);
      const anfrage = langeAbfrage(srv);
      anfrage.catch(() => {});
      await weitereRundeAbwarten(srv);
      await weitereRundeAbwarten(srv);
      const beendet = srv.stop();
      antwort = await anfrage.catch((fehler) => fehler);
      await beendet;
    } finally {
      await srv.stop();
    }
    assert.equal(antwort.status, HTTP_OK, "beim Beenden gibt der Server die gehaltene Abfrage frei, statt sie abzubrechen");
    assert.equal(
      (await antwort.json()).event,
      "none",
      "beim Beenden endet die lange Abfrage ohne Ereignis, auch wenn die Test-Uhr steht",
    );
  },
);

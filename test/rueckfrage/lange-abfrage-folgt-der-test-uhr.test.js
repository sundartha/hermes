import assert from "node:assert/strict";
import { test } from "node:test";

import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const QUELLE_DER_FRISTEN = "src/consult/delivery.ts";
const HALTEFRIST_DER_LANGEN_ABFRAGE_MS = 22_000;
const WARTEZEIT_AUF_ZUSAMMENFASSUNG_MS = 15_000;
const ANRUF = "call_lange_abfrage";
const LESEN_DER_RUECKFRAGEN = /\bconsults\b/;
const RUNDEN_WARTE_MS = 20_000;
const GEHALTENE_ANFRAGE_MS = 60_000;
const TESTFRIST_MS = 90_000;
const RUNDEN_BIS_FRIST_BERECHNET = 2;
const RUNDEN_BIS_WARTEZEIT_BERECHNET = 3;
const LETZTE_MILLISEKUNDE = 1;
const ZWEI_RUNDEN_NACH_DEM_VORSTELLEN = 2;

const RUECKFRAGE_ENV = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
});

const laufenderAnruf = () => seedState({ calls: [seedCall({ id: ANRUF, status: "active" })] });

const beendeterAnrufOhneZusammenfassung = () =>
  seedState({
    settings: { allowSummaries: true },
    calls: [
      seedCall({
        id: ANRUF,
        status: "completed",
        summary: null,
        transcript: [
          {
            role: "agent",
            text: "Guten Tag, hier spricht Hermes.",
            at: "2026-12-08T10:00:00.000Z",
          },
        ],
      }),
    ],
  });

async function mitServer(seed, ablauf) {
  const srv = await starteHermesAufPglite({ env: RUECKFRAGE_ENV, seed });
  try {
    return await ablauf(srv);
  } finally {
    await srv.stop();
  }
}

function langeAbfrageStarten(srv) {
  const abfrage = abrufMitFrist(
    `${srv.localUrl}/api/calls/${ANRUF}/consult`,
    {},
    { wartezeitMs: GEHALTENE_ANFRAGE_MS },
  );
  abfrage.catch(() => {});
  return abfrage;
}

async function rundenAbwarten(srv, runden, { mindestens, abbruch = new AbortController().signal }) {
  const frist = AbortSignal.timeout(RUNDEN_WARTE_MS);
  for (;;) {
    const gedreht = await srv.anfragen.gezaehlt(runden);
    if (gedreht >= mindestens) return gedreht;
    if (abbruch.aborted) return gedreht;
    if (frist.aborted)
      throw new Error(
        `die lange Abfrage hat binnen ${RUNDEN_WARTE_MS} ms nicht ${mindestens} Runden gedreht (${gedreht})`,
      );
    await new Promise(setImmediate);
  }
}

async function nochOffen(abfrage) {
  const naechsteRunde = new Promise(setImmediate).then(() => "offen");
  return Promise.race([abfrage.then(() => "beantwortet"), naechsteRunde]);
}

async function bleibtNachVorstellenOffen(srv, { runden, abfrage, ms }) {
  await uhrVorstellen(srv, ms);
  const nachDemVorstellen = await srv.anfragen.gezaehlt(runden);
  await rundenAbwarten(srv, runden, {
    mindestens: nachDemVorstellen + ZWEI_RUNDEN_NACH_DEM_VORSTELLEN,
  });
  return nochOffen(abfrage);
}

async function endetNachVorstellen(srv, { runden, abfrage, ms }) {
  await uhrVorstellen(srv, ms);
  const nachDemVorstellen = await srv.anfragen.gezaehlt(runden);
  const weiterGedreht = new AbortController();
  try {
    return await Promise.race([
      abfrage.then(() => "beantwortet"),
      rundenAbwarten(srv, runden, {
        mindestens: nachDemVorstellen + ZWEI_RUNDEN_NACH_DEM_VORSTELLEN,
        abbruch: weiterGedreht.signal,
      }).then(() => "weitere Runde nach Ablauf"),
    ]);
  } finally {
    weiterGedreht.abort();
  }
}

test(
  "bei angehaltener Test-Uhr bleibt die lange Abfrage bis eine Millisekunde vor der Haltefrist offen und endet genau an ihr mit none",
  { timeout: TESTFRIST_MS },
  () =>
    mitServer(laufenderAnruf(), async (srv) => {
      await uhrAnhalten(srv);
      const runden = await srv.anfragen.zaehlen(LESEN_DER_RUECKFRAGEN, ANRUF);
      const abfrage = langeAbfrageStarten(srv);
      await rundenAbwarten(srv, runden, { mindestens: RUNDEN_BIS_FRIST_BERECHNET });

      assert.equal(
        await bleibtNachVorstellenOffen(srv, {
          runden,
          abfrage,
          ms: HALTEFRIST_DER_LANGEN_ABFRAGE_MS - LETZTE_MILLISEKUNDE,
        }),
        "offen",
        `eine Millisekunde vor Ablauf der Haltefrist (CONSULT_POLL_HOLD_MS = ${HALTEFRIST_DER_LANGEN_ABFRAGE_MS} ms, ${QUELLE_DER_FRISTEN}) auf der Test-Uhr dreht die lange Abfrage weiter`,
      );
      assert.equal(
        await endetNachVorstellen(srv, { runden, abfrage, ms: LETZTE_MILLISEKUNDE }),
        "beantwortet",
        `ist die Test-Uhr um die Haltefrist (CONSULT_POLL_HOLD_MS = ${HALTEFRIST_DER_LANGEN_ABFRAGE_MS} ms, ${QUELLE_DER_FRISTEN}) vorgestellt, endet die lange Abfrage, statt auf die echte Uhr zu warten`,
      );
      const antwort = await abfrage;
      assert.equal(antwort.status, 200);
      assert.deepEqual(await antwort.json(), { event: "none", eventId: null, questions: [] });
    }),
);

test(
  "bei angehaltener Test-Uhr meldet die lange Abfrage eines beendeten Anrufs ohne Zusammenfassung done genau nach der Wartezeit auf die Zusammenfassung",
  { timeout: TESTFRIST_MS },
  () =>
    mitServer(beendeterAnrufOhneZusammenfassung(), async (srv) => {
      await uhrAnhalten(srv);
      const runden = await srv.anfragen.zaehlen(LESEN_DER_RUECKFRAGEN, ANRUF);
      const abfrage = langeAbfrageStarten(srv);
      await rundenAbwarten(srv, runden, { mindestens: RUNDEN_BIS_WARTEZEIT_BERECHNET });

      assert.equal(
        await bleibtNachVorstellenOffen(srv, {
          runden,
          abfrage,
          ms: WARTEZEIT_AUF_ZUSAMMENFASSUNG_MS - LETZTE_MILLISEKUNDE,
        }),
        "offen",
        `eine Millisekunde vor Ablauf der Wartezeit auf die Zusammenfassung (CONSULT_DONE_SUMMARY_WAIT_MS = ${WARTEZEIT_AUF_ZUSAMMENFASSUNG_MS} ms, ${QUELLE_DER_FRISTEN}) wartet die lange Abfrage weiter`,
      );
      assert.equal(
        await endetNachVorstellen(srv, { runden, abfrage, ms: LETZTE_MILLISEKUNDE }),
        "beantwortet",
        `ist die Test-Uhr um die Wartezeit auf die Zusammenfassung (CONSULT_DONE_SUMMARY_WAIT_MS = ${WARTEZEIT_AUF_ZUSAMMENFASSUNG_MS} ms, ${QUELLE_DER_FRISTEN}) vorgestellt, meldet die lange Abfrage done, statt auf die echte Uhr zu warten`,
      );
      const antwort = await abfrage;
      assert.equal(antwort.status, 200);
      assert.deepEqual(await antwort.json(), { event: "done", eventId: null, questions: [] });
    }),
);

import assert from "node:assert/strict";
import { test } from "node:test";

import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const ANRUF = "call_lange_abfrage";
const LESEN_DER_RUECKFRAGEN = /\bconsults\b/;
const RUNDEN_WARTE_MS = 20_000;
const GEHALTENE_ANFRAGE_MS = 60_000;
const TESTFRIST_MS = 240_000;
const SUCHGRENZE_MS = 60_000;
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

async function rundenAbAbfrageAbwarten(srv, runden, mindestRunden) {
  const vorher = await srv.anfragen.gezaehlt(runden);
  const abfrage = langeAbfrageStarten(srv);
  await rundenAbwarten(srv, runden, { mindestens: vorher + mindestRunden });
  return { abfrage };
}

async function endetNach(srv, { runden, mindestRunden, ms }) {
  const { abfrage } = await rundenAbAbfrageAbwarten(srv, runden, mindestRunden);
  const ergebnis = await endetNachVorstellen(srv, { runden, abfrage, ms });
  if (ergebnis === "beantwortet") return true;
  await uhrVorstellen(srv, SUCHGRENZE_MS);
  await abfrage;
  return false;
}

async function fristAusDemVerhaltenErmitteln(srv, { runden, mindestRunden, frist }) {
  const { abfrage } = await rundenAbAbfrageAbwarten(srv, runden, mindestRunden);
  assert.equal(
    await endetNachVorstellen(srv, { runden, abfrage, ms: SUCHGRENZE_MS }),
    "beantwortet",
    `ist die Test-Uhr um ${SUCHGRENZE_MS} ms vorgestellt, endet die lange Abfrage nach Ablauf der ${frist}, statt auf die echte Uhr zu warten`,
  );
  await abfrage;
  let nochOffenBei = 0;
  let beendetBei = SUCHGRENZE_MS;
  while (beendetBei - nochOffenBei > LETZTE_MILLISEKUNDE) {
    const mitte = Math.floor((nochOffenBei + beendetBei) / 2);
    if (await endetNach(srv, { runden, mindestRunden, ms: mitte })) beendetBei = mitte;
    else nochOffenBei = mitte;
  }
  return beendetBei;
}

test(
  "bei angehaltener Test-Uhr bleibt die lange Abfrage bis eine Millisekunde vor der Haltefrist offen und endet genau an ihr mit none",
  { timeout: TESTFRIST_MS },
  () =>
    mitServer(laufenderAnruf(), async (srv) => {
      await uhrAnhalten(srv);
      const runden = await srv.anfragen.zaehlen(LESEN_DER_RUECKFRAGEN, ANRUF);
      const haltefristMs = await fristAusDemVerhaltenErmitteln(srv, {
        runden,
        mindestRunden: RUNDEN_BIS_FRIST_BERECHNET,
        frist: "Haltefrist",
      });
      const { abfrage } = await rundenAbAbfrageAbwarten(srv, runden, RUNDEN_BIS_FRIST_BERECHNET);

      assert.equal(
        await bleibtNachVorstellenOffen(srv, {
          runden,
          abfrage,
          ms: haltefristMs - LETZTE_MILLISEKUNDE,
        }),
        "offen",
        "eine Millisekunde vor Ablauf der Haltefrist auf der Test-Uhr dreht die lange Abfrage weiter",
      );
      assert.equal(
        await endetNachVorstellen(srv, { runden, abfrage, ms: LETZTE_MILLISEKUNDE }),
        "beantwortet",
        "ist die Test-Uhr um die Haltefrist vorgestellt, endet die lange Abfrage, statt auf die echte Uhr zu warten",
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
      const wartezeitMs = await fristAusDemVerhaltenErmitteln(srv, {
        runden,
        mindestRunden: RUNDEN_BIS_WARTEZEIT_BERECHNET,
        frist: "Wartezeit auf die Zusammenfassung",
      });
      const { abfrage } = await rundenAbAbfrageAbwarten(srv, runden, RUNDEN_BIS_WARTEZEIT_BERECHNET);

      assert.equal(
        await bleibtNachVorstellenOffen(srv, {
          runden,
          abfrage,
          ms: wartezeitMs - LETZTE_MILLISEKUNDE,
        }),
        "offen",
        "eine Millisekunde vor Ablauf der Wartezeit auf die Zusammenfassung wartet die lange Abfrage weiter",
      );
      assert.equal(
        await endetNachVorstellen(srv, { runden, abfrage, ms: LETZTE_MILLISEKUNDE }),
        "beantwortet",
        "ist die Test-Uhr um die Wartezeit auf die Zusammenfassung vorgestellt, meldet die lange Abfrage done, statt auf die echte Uhr zu warten",
      );
      const antwort = await abfrage;
      assert.equal(antwort.status, 200);
      assert.deepEqual(await antwort.json(), { event: "done", eventId: null, questions: [] });
    }),
);

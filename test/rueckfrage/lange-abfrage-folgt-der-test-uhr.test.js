import assert from "node:assert/strict";
import { test } from "node:test";

import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const QUELLE_DER_FRISTEN = "src/consult/delivery.ts";
const HALTEFRIST_DER_LANGEN_ABFRAGE_MS = 22_000;
const ANRUF = "call_lange_abfrage";
const LESEN_DER_RUECKFRAGEN = /\bconsults\b/;
const WIRD_AUSGEWERTET_SQL = "UPDATE call SET auswertung = 'offen' WHERE id = $1";
const ZEITGRENZE_MS = 120_000;
const RUNDEN_BIS_FRIST_BERECHNET = 2;
const LETZTE_MILLISEKUNDE = 1;
const ZWEI_RUNDEN_NACH_DEM_VORSTELLEN = 2;

const RUECKFRAGE_ENV = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
});

const laufenderAnruf = () => seedState({ calls: [seedCall({ id: ANRUF, status: "active" })] });

const beendeterAnruf = () =>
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
  const abfrage = abrufMitFrist(`${srv.localUrl}/api/calls/${ANRUF}/consult`);
  abfrage.catch(() => {});
  return abfrage;
}

async function rundenZaehlen(t, srv) {
  const kennung = await srv.anfragen.zaehlen(LESEN_DER_RUECKFRAGEN, ANRUF);
  const gezaehlt = () => srv.anfragen.gezaehlt(kennung);
  return {
    gezaehlt,
    abwarten: ({ mindestens, abbruch = t.signal }) =>
      srv.warteBis(
        { signal: AbortSignal.any([t.signal, abbruch]) },
        async () => (await gezaehlt()) >= mindestens,
      ),
  };
}

async function zwischenZweiRundenVorstellen(t, srv, ms) {
  await srv.stoeren.haengend(LESEN_DER_RUECKFRAGEN);
  try {
    await srv.warteBis({ signal: t.signal }, async () => (await srv.stoeren.gehalten()) >= 1);
    await uhrVorstellen(srv, ms);
  } finally {
    await srv.stoeren.aufheben();
  }
}

async function standNachVorstellen(t, srv, { runden, abfrage, ms }) {
  await zwischenZweiRundenVorstellen(t, srv, ms);
  const nachDemVorstellen = await runden.gezaehlt();
  const beantwortet = new AbortController();
  try {
    return await Promise.race([
      abfrage.then(() => "beantwortet"),
      runden
        .abwarten({
          mindestens: nachDemVorstellen + ZWEI_RUNDEN_NACH_DEM_VORSTELLEN,
          abbruch: beantwortet.signal,
        })
        .then(() => "offen"),
    ]);
  } finally {
    beantwortet.abort();
  }
}

test(
  "bei angehaltener Test-Uhr bleibt die lange Abfrage bis eine Millisekunde vor der Haltefrist offen und endet genau an ihr mit none",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    mitServer(laufenderAnruf(), async (srv) => {
      await uhrAnhalten(srv);
      const runden = await rundenZaehlen(t, srv);
      const abfrage = langeAbfrageStarten(srv);
      await runden.abwarten({ mindestens: RUNDEN_BIS_FRIST_BERECHNET });

      assert.equal(
        await standNachVorstellen(t, srv, {
          runden,
          abfrage,
          ms: HALTEFRIST_DER_LANGEN_ABFRAGE_MS - LETZTE_MILLISEKUNDE,
        }),
        "offen",
        `eine Millisekunde vor Ablauf der Haltefrist (CONSULT_POLL_HOLD_MS = ${HALTEFRIST_DER_LANGEN_ABFRAGE_MS} ms, ${QUELLE_DER_FRISTEN}) auf der Test-Uhr dreht die lange Abfrage weiter`,
      );
      assert.equal(
        await standNachVorstellen(t, srv, { runden, abfrage, ms: LETZTE_MILLISEKUNDE }),
        "beantwortet",
        `ist die Test-Uhr um die Haltefrist (CONSULT_POLL_HOLD_MS = ${HALTEFRIST_DER_LANGEN_ABFRAGE_MS} ms, ${QUELLE_DER_FRISTEN}) vorgestellt, endet die lange Abfrage, statt auf die echte Uhr zu warten`,
      );
      const antwort = await abfrage;
      assert.equal(antwort.status, 200);
      assert.deepEqual(await antwort.json(), { event: "none", eventId: null, questions: [] });
    }),
);

test(
  "bei angehaltener Test-Uhr wartet die lange Abfrage eines beendeten Anrufs in Auswertung bis zur selben Haltefrist und endet genau an ihr mit evaluating",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    mitServer(beendeterAnruf(), async (srv) => {
      await uhrAnhalten(srv);
      await srv.sql(WIRD_AUSGEWERTET_SQL, [ANRUF]);
      const runden = await rundenZaehlen(t, srv);
      const abfrage = langeAbfrageStarten(srv);
      await runden.abwarten({ mindestens: RUNDEN_BIS_FRIST_BERECHNET });

      assert.equal(
        await standNachVorstellen(t, srv, {
          runden,
          abfrage,
          ms: HALTEFRIST_DER_LANGEN_ABFRAGE_MS - LETZTE_MILLISEKUNDE,
        }),
        "offen",
        `eine Millisekunde vor Ablauf der Haltefrist (CONSULT_POLL_HOLD_MS = ${HALTEFRIST_DER_LANGEN_ABFRAGE_MS} ms, ${QUELLE_DER_FRISTEN}) wartet die lange Abfrage weiter auf das Ergebnis`,
      );
      assert.equal(
        await standNachVorstellen(t, srv, { runden, abfrage, ms: LETZTE_MILLISEKUNDE }),
        "beantwortet",
        `ist die Test-Uhr um die Haltefrist (CONSULT_POLL_HOLD_MS = ${HALTEFRIST_DER_LANGEN_ABFRAGE_MS} ms, ${QUELLE_DER_FRISTEN}) vorgestellt, antwortet die lange Abfrage, statt auf die echte Uhr zu warten`,
      );
      const antwort = await abfrage;
      assert.equal(antwort.status, 200);
      assert.deepEqual(await antwort.json(), { event: "evaluating", eventId: null, questions: [] });
    }),
);

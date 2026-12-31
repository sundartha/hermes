import assert from "node:assert/strict";
import { test } from "node:test";

import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { lesungenDerLangenAbfrage } from "./zusammenfassung-bei-done-anruf.js";

const ANRUF = "call_lange_abfrage";
const WIRD_AUSGEWERTET_SQL = "UPDATE call SET auswertung = 'offen' WHERE id = $1";
const ZEITGRENZE_MS = 120_000;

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
  const srv = await starteHermesAufTestdatenbank({ env: RUECKFRAGE_ENV, seed });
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

async function haeltBisZurHaltefrist(t, srv) {
  const lesungen = await lesungenDerLangenAbfrage(t, srv);
  const abfrage = langeAbfrageStarten(srv);
  await lesungen.bisFristBerechnet(abfrage);
  await uhrVorstellen(srv, 21_999);
  assert.equal(await lesungen.standNachWeiteren(abfrage), "offen", "nach 21,999 s");
  await uhrVorstellen(srv, 1);
  assert.equal(await lesungen.standNachWeiteren(abfrage), "beantwortet", "nach 22 s");
  await lesungen.beheben();
  const antwort = await abfrage;
  assert.equal(antwort.status, 200);
  return antwort.json();
}

test("Fragt bei einem laufenden Anruf niemand etwas, bleibt die lange Abfrage 21,999 s offen und endet nach 22 s mit none", { timeout: ZEITGRENZE_MS }, (t) =>
  mitServer(laufenderAnruf(), async (srv) => {
    assert.deepEqual(await haeltBisZurHaltefrist(t, srv), { event: "none", eventId: null, questions: [] });
  }),
);

test("Wird ein beendeter Anruf noch ausgewertet, wartet die lange Abfrage 21,999 s auf das Ergebnis und endet nach 22 s mit evaluating", { timeout: ZEITGRENZE_MS }, (t) =>
  mitServer(beendeterAnruf(), async (srv) => {
    await srv.sql(WIRD_AUSGEWERTET_SQL, [ANRUF]);
    assert.deepEqual(await haeltBisZurHaltefrist(t, srv), { event: "evaluating", eventId: null, questions: [] });
  }),
);

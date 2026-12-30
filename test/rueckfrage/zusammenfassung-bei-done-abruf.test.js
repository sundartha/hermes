import assert from "node:assert/strict";
import { test } from "node:test";

import { nowSeconds, seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten } from "../helpers/test-uhr.js";
import { ENV, rundenDerAbfrage } from "./zusammenfassung-bei-done-anruf.js";

const ANRUF = "call_zusammenfassung_bei_done";
const ZEITGRENZE_MS = 120_000;
const ERFOLG = 200;
const MS_JE_S = 1000;
const RUNDEN_BIS_AUF_ZUSAMMENFASSUNG_GEWARTET = 2;
const SUMMARY = "Termin am Donnerstag ist vereinbart.";
const SPRECHER = [{ role: "agent", text: "Passt Donnerstag?" }];
const FRAGEN = ["Passt Donnerstag?"];
const WIRD_AUSGEWERTET_SQL = "UPDATE call SET auswertung = 'offen' WHERE id = $1";

async function hermesMitAngehaltenerUhr({ anruf = {}, settings = {}, wirdAusgewertet = false } = {}) {
  const seed = seedState({
    settings,
    calls: [
      seedCall({
        id: ANRUF,
        direction: "outbound",
        status: "completed",
        transcript: SPRECHER,
        ...anruf,
      }),
    ],
  });
  const srv = await starteHermesAufTestdatenbank({ env: ENV, seed });
  await uhrAnhalten(srv);
  if (wirdAusgewertet) await srv.sql(WIRD_AUSGEWERTET_SQL, [ANRUF]);
  return srv;
}

async function abrufen(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${ANRUF}/consult`);
  assert.equal(antwort.status, ERFOLG);
  return antwort.json();
}

async function antwortOhneVorstellen(bestand) {
  const srv = await hermesMitAngehaltenerUhr(bestand);
  try {
    return await abrufen(srv);
  } finally {
    await srv.stop();
  }
}

const DONE_OHNE_WARTEN = [
  ["vorhandene Zusammenfassung", { anruf: { summary: SUMMARY } }],
  ["fehlgeschlagener Anruf", { anruf: { status: "failed" } }],
  ["ohne Transkript", { anruf: { transcript: [] } }],
  ["ohne erlaubte Zusammenfassung", { settings: { allowSummaries: false } }],
];

for (const [fall, bestand] of DONE_OHNE_WARTEN) {
  test(`zusammenfassung-bei-done: ${fall} meldet done, ohne dass die Uhr weiterlaeuft`, { timeout: ZEITGRENZE_MS }, async () => {
    const { event } = await antwortOhneVorstellen(bestand);
    assert.equal(event, "done");
  });
}

test("zusammenfassung-bei-done: eine offene Rueckfrage kommt, ohne dass die Uhr weiterlaeuft, auch wenn der Anruf noch ausgewertet wird", { timeout: ZEITGRENZE_MS }, async () => {
  const rueckfrage = {
    id: "c0",
    seq: 0,
    questions: FRAGEN,
    status: "open",
    askedAt: new Date(nowSeconds() * MS_JE_S).toISOString(),
    answeredAt: null,
    answeredFacts: 0,
  };
  const { event, questions } = await antwortOhneVorstellen({ anruf: { consults: [rueckfrage] }, wirdAusgewertet: true });
  assert.equal(event, "consult");
  assert.deepEqual(questions, FRAGEN);
});

test("zusammenfassung-bei-done: beim Herunterfahren endet ein auf das Ergebnis wartender Abruf mit evaluating statt done, ohne dass die Uhr weiterlaeuft", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await hermesMitAngehaltenerUhr({ wirdAusgewertet: true });
  t.after(() => srv.stop());
  const runden = await rundenDerAbfrage(srv, ANRUF);
  const abruf = abrufen(srv);
  abruf.catch(() => {});
  await runden.abwarten(t, RUNDEN_BIS_AUF_ZUSAMMENFASSUNG_GEWARTET);
  await runden.anhalten(t);
  const beendet = srv.stop();
  await srv.warteBis(t, () => srv.stdout.includes("[shutdown] Signal SIGTERM"));
  await runden.weiterlaufen();
  const { event } = await abruf;
  assert.equal(event, "evaluating");
  await beendet;
});

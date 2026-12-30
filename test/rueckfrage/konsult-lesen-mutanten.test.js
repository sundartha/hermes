import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { seedCall, seedState } from "../helpers.js";
import { uhrAnhalten } from "../helpers/test-uhr.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { ENV, rundenDerAbfrage } from "./zusammenfassung-bei-done-anruf.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const RUNDEN_OHNE_ANTWORT = 2;
const ENDE_EREIGNIS = Object.freeze({ event: "done", eventId: null, questions: [] });
const BEENDET = "call_klm_beendet";
const FEHLGESCHLAGEN = "call_klm_fehlgeschlagen";
const AKTIV = "call_klm_aktiv";
const UNBEKANNT = "call_klm_unbekannt";

let hermes;
before(
  async () => {
    hermes = await starteHermesAufTestdatenbank({
      env: ENV,
      seed: seedState({
        calls: [
          seedCall({ id: BEENDET, status: "completed" }),
          seedCall({ id: FEHLGESCHLAGEN, status: "failed" }),
          seedCall({ id: AKTIV, status: "active" }),
        ],
      }),
    });
    await uhrAnhalten(hermes);
  },
  { timeout: ZEITGRENZE_MS },
);
after(() => hermes?.stop());

const rueckfrageAbrufen = (anruf) => abrufMitFrist(`${hermes.localUrl}/api/calls/${anruf}/consult`);

async function pruefeEnde(antwort) {
  assert.equal(antwort.status, HTTP_OK);
  assert.deepEqual(await antwort.json(), ENDE_EREIGNIS);
}

for (const [name, anruf] of [
  ["beendeter", BEENDET],
  ["fehlgeschlagener", FEHLGESCHLAGEN],
]) {
  test(`Ein ${name} Anruf liefert beim Abruf der Rueckfrage das Ende`, { timeout: ZEITGRENZE_MS }, async () => {
    await pruefeEnde(await rueckfrageAbrufen(anruf));
  });
}

test("Der Abruf der Rueckfrage zu einer unbekannten Anruf-ID ist 404", { timeout: ZEITGRENZE_MS }, async () => {
  const antwort = await rueckfrageAbrufen(UNBEKANNT);
  assert.equal(antwort.status, HTTP_NOT_FOUND);
});

test("Ein aktiver Anruf ohne Rueckfrage haelt den Abruf offen, erst das Ende des Anrufs beantwortet ihn", { timeout: ZEITGRENZE_MS }, async (t) => {
  const runden = await rundenDerAbfrage(hermes, AKTIV);
  const beantwortet = new AbortController();
  const abruf = rueckfrageAbrufen(AKTIV).finally(() => beantwortet.abort());
  const gehalten = runden.abwarten({ signal: AbortSignal.any([t.signal, beantwortet.signal]) }, RUNDEN_OHNE_ANTWORT);
  const stand = await Promise.race([abruf.then(() => "beantwortet"), gehalten.then(() => "offen", () => "beantwortet")]);
  assert.equal(stand, "offen", "solange der Anruf laeuft und nichts gefragt ist, bleibt der Abruf offen");

  const abbruch = await abrufMitFrist(`${hermes.localUrl}/api/calls/${AKTIV}/cancel`, { method: "POST" });
  assert.equal(abbruch.status, HTTP_OK);
  await pruefeEnde(await abruf);
});

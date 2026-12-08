import assert from "node:assert/strict";
import { test } from "node:test";

import { seedCall, seedState, waitForLog } from "../helpers.js";
import { starteHermesAufPglite, waitForStoreStatePg } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_CONFLICT = 409;
const HTTP_NOT_FOUND = 404;
const OFFENE_PLAETZE_JE_MANDANT = 4;
const ZUSTELLFRIST_MS = 1;
const ANTWORTFRIST_MS = 1500;
const STUFENFRIST_OHNE_WIRKUNG_MS = 600_000;
const VOR_ANTWORTFRIST_MS = ANTWORTFRIST_MS - 1;
const NACH_ANTWORTFRIST_MS = ANTWORTFRIST_MS + 1;
const GEHALTENE_ANFRAGE_WARTET_MS = 20_000;
const ABLEHNUNG_SICHTBAR_MS = 10_000;
const BEENDEN_OHNE_HALTEN_MS = 20_000;

const WERKZEUG_TOKEN = "el-tool-token-7437-testgeheim";
const ANRUF = "call_7437_uhr";
const GESPRAECH = "conv_7437_uhr";
const FRAGE = "Darf ich den Termin am Donnerstag zusagen?";
const ANTWORT = "Donnerstag passt";
const HOECHSTDAUER_S = 300;

const GRUNDUMGEBUNG = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: WERKZEUG_TOKEN,
  CONSULT_WAIT_MS: "200",
});

const ZUSTELLUMGEBUNG = Object.freeze({
  ...GRUNDUMGEBUNG,
  CONSULT_OPEN_MS: String(ANTWORTFRIST_MS),
  EL_CONSULT_DELIVERY_MS: String(ZUSTELLFRIST_MS),
  EL_CONSULT_ACK_MS: "400",
  EL_CONSULT_ANSWER_MS: String(ANTWORTFRIST_MS),
});

const ANTWORTUMGEBUNG = Object.freeze({
  ...GRUNDUMGEBUNG,
  CONSULT_OPEN_MS: String(ANTWORTFRIST_MS),
  EL_CONSULT_DELIVERY_MS: String(STUFENFRIST_OHNE_WIRKUNG_MS),
  EL_CONSULT_ACK_MS: String(STUFENFRIST_OHNE_WIRKUNG_MS),
  EL_CONSULT_ANSWER_MS: String(STUFENFRIST_OHNE_WIRKUNG_MS),
});

function laufenderAnruf(id, gespraech) {
  const anruf = seedCall({
    id,
    status: "active",
    direction: "outbound",
    maxDurationS: HOECHSTDAUER_S,
    elevenlabsConversationId: gespraech,
  });
  return { ...anruf, answeredAt: anruf.startedAt };
}

const bestandMit = (anrufe) =>
  seedState({ calls: anrufe, profiles: { owner: { allowConsult: true } } });

function rueckfrageStellen(srv, gespraech, abbruch) {
  return abrufMitFrist(
    `${srv.localUrl}/webhooks/elevenlabs/consult`,
    {
      method: "POST",
      signal: abbruch?.signal,
      headers: { "Content-Type": "application/json", "x-hermes-tool-token": WERKZEUG_TOKEN },
      body: JSON.stringify({ conversation_id: gespraech, question: FRAGE }),
    },
    { wartezeitMs: GEHALTENE_ANFRAGE_WARTET_MS },
  );
}

const antwortGeben = (srv, eventId) =>
  abrufMitFrist(`${srv.localUrl}/api/calls/${ANRUF}/consult/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event_id: eventId, status: "final", answers: [ANTWORT] }),
  });

const gestellteRueckfragen = (stand) => stand.calls.flatMap((anruf) => anruf.consults ?? []);

const offeneRueckfragen = (stand) => gestellteRueckfragen(stand).filter((rueckfrage) => rueckfrage.status === "open");

async function testUhrAnhalten(srv) {
  await assert.doesNotReject(
    srv.uhr.anhalten(),
    "Hermes auf pglite liefert eine Test-Uhr: der Test haelt sie an, Fristen laufen erst beim Vorstellen ab",
  );
}

async function mitServer(umgebung, anrufe, lauf) {
  const srv = await starteHermesAufPglite({ env: umgebung, seed: bestandMit(anrufe) });
  const offen = [];
  const abbruchFuer = () => {
    const abbruch = new AbortController();
    offen.push(abbruch);
    return abbruch;
  };
  try {
    return await lauf(srv, abbruchFuer);
  } finally {
    for (const abbruch of offen) abbruch.abort();
    await srv.stop();
  }
}

async function gestellteRueckfrage(srv) {
  const stand = await waitForStoreStatePg(srv, (gelesen) => gestellteRueckfragen(gelesen).length === 1);
  return gestellteRueckfragen(stand)[0];
}

test("Bei angehaltener Test-Uhr halten vier Rueckfragen mit 1 ms Zustellfrist ihren Platz, die fuenfte bekommt kein_freier_platz, erst nach dem Vorstellen antworten die vier mit timeout not_delivered", async () => {
  const nummern = Array.from({ length: OFFENE_PLAETZE_JE_MANDANT }, (_, nr) => nr);
  const anrufe = [...nummern, OFFENE_PLAETZE_JE_MANDANT].map((nr) => laufenderAnruf(`${ANRUF}_${nr}`, `${GESPRAECH}_${nr}`));
  await mitServer(ZUSTELLUMGEBUNG, anrufe, async (srv) => {
    await testUhrAnhalten(srv);
    const gehalten = nummern.map((nr) => rueckfrageStellen(srv, `${GESPRAECH}_${nr}`));
    await waitForStoreStatePg(srv, (stand) => gestellteRueckfragen(stand).length === OFFENE_PLAETZE_JE_MANDANT);

    const fuenfte = await rueckfrageStellen(srv, `${GESPRAECH}_${OFFENE_PLAETZE_JE_MANDANT}`);
    assert.equal(fuenfte.status, HTTP_NOT_FOUND, "die fuenfte Rueckfrage findet keinen Platz, solange die Test-Uhr steht");
    assert.deepEqual(await fuenfte.json(), { error: "kein_freier_platz" });
    await waitForLog(srv, /\[el-consult\] abgelehnt grund=kein_freier_platz\n/, ABLEHNUNG_SICHTBAR_MS);
    assert.equal(offeneRueckfragen(await srv.leseSpeicher()).length, OFFENE_PLAETZE_JE_MANDANT, "die vier Rueckfragen bleiben offen, solange die Test-Uhr steht");

    await srv.uhr.vorstellen(ZUSTELLFRIST_MS);
    const antworten = await Promise.all(gehalten);
    for (const antwort of antworten) {
      assert.equal(antwort.status, HTTP_OK);
      const koerper = await antwort.json();
      assert.equal(koerper.status, "timeout");
      assert.equal(koerper.reason, "not_delivered");
    }
  });
});

test("Bei angehaltener Test-Uhr wird eine Antwort ueber consult/answer nach dem Vorstellen ueber die Antwort-Frist hinaus als verspaetet abgelehnt", async () => {
  await mitServer(ANTWORTUMGEBUNG, [laufenderAnruf(ANRUF, GESPRAECH)], async (srv, abbruchFuer) => {
    await testUhrAnhalten(srv);
    rueckfrageStellen(srv, GESPRAECH, abbruchFuer()).catch(() => null);
    const rueckfrage = await gestellteRueckfrage(srv);

    await srv.uhr.vorstellen(NACH_ANTWORTFRIST_MS);
    const antwort = await antwortGeben(srv, rueckfrage.id);
    assert.equal(antwort.status, HTTP_CONFLICT, "nach Ablauf der Antwort-Frist auf der Test-Uhr ist die Antwort verspaetet");
    assert.deepEqual(await antwort.json(), { error: "deadline_passed" });
  });
});

test("Bei angehaltener Test-Uhr wird eine Antwort ueber consult/answer vor Ablauf der Antwort-Frist angenommen und erreicht die gehaltene Rueckfrage im Gespraech", async () => {
  await mitServer(ANTWORTUMGEBUNG, [laufenderAnruf(ANRUF, GESPRAECH)], async (srv, abbruchFuer) => {
    await testUhrAnhalten(srv);
    const gehalten = rueckfrageStellen(srv, GESPRAECH, abbruchFuer());
    const rueckfrage = await gestellteRueckfrage(srv);

    await srv.uhr.vorstellen(VOR_ANTWORTFRIST_MS);
    const antwort = await antwortGeben(srv, rueckfrage.id);
    assert.equal(antwort.status, HTTP_OK, "vor Ablauf der Antwort-Frist auf der Test-Uhr wird die Antwort angenommen");
    assert.equal((await antwort.json()).accepted, true);
    const imGespraech = await (await gehalten).json();
    assert.equal(imGespraech.status, "answered");
    assert.match(imGespraech.answer, new RegExp(ANTWORT));
  });
});

test("Bei angehaltener Test-Uhr endet der Server ohne Vorstellen, eine gehaltene Rueckfrage haelt das Beenden nicht auf", { timeout: BEENDEN_OHNE_HALTEN_MS }, async () => {
  const srv = await starteHermesAufPglite({ env: ANTWORTUMGEBUNG, seed: bestandMit([laufenderAnruf(ANRUF, GESPRAECH)]) });
  const abbruch = new AbortController();
  try {
    await testUhrAnhalten(srv);
    rueckfrageStellen(srv, GESPRAECH, abbruch).catch(() => null);
    await gestellteRueckfrage(srv);
  } finally {
    await srv.stop();
    abbruch.abort();
  }
});

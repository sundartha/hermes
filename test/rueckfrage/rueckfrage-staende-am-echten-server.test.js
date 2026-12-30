import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const WERKZEUG_GEHEIMNIS = "staende-am-server-geheimnis";
const ANRUF = "call_staende_am_server";
const GESPRAECH = "conv_staende_am_server";
const ERFOLG = 200;
const KONFLIKT = 409;
const MS_JE_MINUTE = 60000;
const ZEITGRENZE_MS = 120_000;
const LAENGSTER_UHRSPRUNG_MS = 6000;

const RUECKFRAGE_ENV = Object.freeze({
  ELEVENLABS_TOOL_TOKEN: WERKZEUG_GEHEIMNIS,
  CONSULT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  EL_CONSULT_DELIVERY_MS: "2000",
  EL_CONSULT_ACK_MS: "2000",
  EL_CONSULT_ANSWER_MS: String(LAENGSTER_UHRSPRUNG_MS),
});

const GESTELLT_ZEILE = new RegExp(
  `\\[consult-raised\\] gestellt call=${ANRUF} event=\\S+ zustellung_ms=(\\d+) quittung_ms=(\\d+) antwort_ms=(\\d+)`,
);

const offeneRueckfrage = (askedAt) => ({
  id: "c0",
  seq: 0,
  questions: ["Passt Donnerstag?"],
  status: "open",
  askedAt,
  answeredAt: null,
  answeredFacts: 0,
});

const anrufMit = (overrides) =>
  seedState({
    calls: [
      seedCall({
        id: ANRUF,
        direction: "outbound",
        status: "active",
        elevenlabsConversationId: GESPRAECH,
        maxDurationS: 300,
        ...overrides,
      }),
    ],
  });

const jsonPost = (url, body, headers = {}) =>
  abrufMitFrist(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const rueckfrageStellen = (srv) =>
  abrufMitFrist(
    `${srv.localUrl}/webhooks/elevenlabs/consult`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-hermes-tool-token": WERKZEUG_GEHEIMNIS },
      body: JSON.stringify({ conversation_id: GESPRAECH, question: "Passt Donnerstag?" }),
    },
  );

const rueckfrageAbholen = (srv) => abrufMitFrist(`${srv.localUrl}/api/calls/${ANRUF}/consult`);

const antwortSenden = (srv, koerper) =>
  jsonPost(`${srv.localUrl}/api/calls/${ANRUF}/consult/answer`, { event_id: "c0", ...koerper });

const gespeicherterAnruf = async (srv) => (await srv.leseSpeicher()).calls.find((anruf) => anruf.id === ANRUF);

const gespeicherteRueckfrage = async (srv) => (await gespeicherterAnruf(srv)).consults[0];

async function gestellteFristen(t, srv) {
  await srv.warteBis(t, () => GESTELLT_ZEILE.test(srv.stdout));
  const [, zustellungMs, quittungMs, antwortMs] = srv.stdout.match(GESTELLT_ZEILE);
  return {
    zustellungMs: Number(zustellungMs),
    quittungMs: Number(quittungMs),
    antwortMs: Number(antwortMs),
  };
}

async function mitAbgeholterRueckfrage(t, ablauf, { env = RUECKFRAGE_ENV, seed = anrufMit({}) } = {}) {
  const srv = await starteHermesAufTestdatenbank({ env, seed });
  try {
    await uhrAnhalten(srv);
    const gestellt = rueckfrageStellen(srv);
    gestellt.catch(() => {});
    assert.equal((await rueckfrageAbholen(srv)).status, ERFOLG);
    const fristen = await gestellteFristen(t, srv);
    return await ablauf({ srv, gestellt, fristen });
  } finally {
    await srv.stop();
  }
}

test("eine beantwortete Rueckfrage steht als answered im Speicher und der Audit meldet accepted", { timeout: ZEITGRENZE_MS }, (t) =>
  mitAbgeholterRueckfrage(t, async ({ srv, gestellt }) => {
    const antwort = await antwortSenden(srv, { answers: ["Donnerstag passt"] });

    assert.equal(antwort.status, ERFOLG);
    await gestellt;
    await srv.warteBis(t, () => new RegExp(`\\[audit\\] consult_answered .*call=${ANRUF} .*ergebnis=accepted `).test(srv.stdout));
    assert.equal((await gespeicherteRueckfrage(srv)).status, "answered");
  }));

test("eine quittierte Rueckfrage meldet im Audit accepted", { timeout: ZEITGRENZE_MS }, (t) =>
  mitAbgeholterRueckfrage(t, async ({ srv, gestellt, fristen }) => {
    const antwort = await antwortSenden(srv, { status: "working" });

    assert.equal(antwort.status, ERFOLG);
    await uhrVorstellen(srv, fristen.antwortMs);
    await gestellt;
    await srv.warteBis(t, () => new RegExp(`\\[audit\\] consult_acked .*call=${ANRUF} .*ergebnis=accepted`).test(srv.stdout));
  }));

test("eine Antwort nach Ablauf der Frist wird mit deadline_passed abgewiesen und nicht gespeichert", { timeout: ZEITGRENZE_MS }, (t) =>
  mitAbgeholterRueckfrage(
    t,
    async ({ srv, gestellt, fristen }) => {
      const antwort = await antwortSenden(srv, { answers: ["zu spaet"] });

      assert.equal(antwort.status, KONFLIKT);
      assert.deepEqual(await antwort.json(), { error: "deadline_passed" });
      await uhrVorstellen(srv, fristen.antwortMs);
      await gestellt;
      assert.notEqual((await gespeicherteRueckfrage(srv)).status, "answered");
    },
    {
      env: { ...RUECKFRAGE_ENV, CONSULT_OPEN_MS: "0" },
      seed: anrufMit({ answeredAt: new Date(Date.now() - MS_JE_MINUTE).toISOString() }),
    },
  ));

test("beim Start werden offene Rueckfragen aus dem Gespraech verwaister Anrufe als expired gespeichert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: RUECKFRAGE_ENV,
    seed: anrufMit({ answeredAt: new Date(Date.now() - MS_JE_MINUTE).toISOString(), consults: [offeneRueckfrage(new Date().toISOString())] }),
  });
  try {
    await srv.warteBis(t, () => /verwaiste Rueckfragen geschlossen/.test(srv.stdout));
    assert.equal((await gespeicherteRueckfrage(srv)).status, "expired");
  } finally {
    await srv.stop();
  }
});

test("eine nie zugestellte Rueckfrage endet mit not_delivered, steht als timed_out im Speicher und als consult_timeout im Audit", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({ env: RUECKFRAGE_ENV, seed: anrufMit({}) });
  try {
    await uhrAnhalten(srv);
    const gestellt = rueckfrageStellen(srv);
    gestellt.catch(() => {});
    const { zustellungMs } = await gestellteFristen(t, srv);
    await uhrVorstellen(srv, zustellungMs);
    const antwort = await gestellt;

    assert.equal(antwort.status, ERFOLG);
    assert.equal((await antwort.json()).reason, "not_delivered");
    assert.equal((await gespeicherteRueckfrage(srv)).status, "timed_out");
    assert.equal((await gespeicherteRueckfrage(srv)).timeoutReason, "not_delivered");
    await srv.warteBis(t, () => new RegExp(`\\[audit\\] consult_timeout .*call=${ANRUF} `).test(srv.stdout));
  } finally {
    await srv.stop();
  }
});

test("eine zugestellte aber nie quittierte Rueckfrage endet mit not_acked und steht als timed_out im Speicher", { timeout: ZEITGRENZE_MS }, (t) =>
  mitAbgeholterRueckfrage(t, async ({ srv, gestellt, fristen }) => {
    await uhrVorstellen(srv, fristen.quittungMs);
    const antwort = await gestellt;

    assert.equal((await antwort.json()).reason, "not_acked");
    assert.equal((await gespeicherteRueckfrage(srv)).status, "timed_out");
    assert.equal((await gespeicherteRueckfrage(srv)).timeoutReason, "not_acked");
  }));

test("eine quittierte aber nie beantwortete Rueckfrage endet mit timeout und steht als timed_out im Speicher", { timeout: ZEITGRENZE_MS }, (t) =>
  mitAbgeholterRueckfrage(t, async ({ srv, gestellt, fristen }) => {
    assert.equal((await antwortSenden(srv, { status: "working" })).status, ERFOLG);

    await uhrVorstellen(srv, fristen.antwortMs);
    const antwort = await gestellt;

    assert.equal((await antwort.json()).reason, "timeout");
    assert.equal((await gespeicherteRueckfrage(srv)).status, "timed_out");
    assert.equal((await gespeicherteRueckfrage(srv)).timeoutReason, "timeout");
  }));

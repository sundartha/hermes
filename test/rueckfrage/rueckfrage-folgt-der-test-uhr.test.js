import assert from "node:assert/strict";
import { test } from "node:test";

import { nowSeconds, seedState, seedCall, waitForLog } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { ELEVENLABS_TOOL_TOKEN_TEST_UHR } from "../gemeinsam/erfundene-geheimnisse.js";

const WERKZEUG_GEHEIMNIS = ELEVENLABS_TOOL_TOKEN_TEST_UHR;
const ANRUF = "call_test_uhr";
const GESPRAECH = "conv_test_uhr";
const FRAGE = "Darf ich den Termin am Donnerstag zusagen?";
const ANTWORT = "Donnerstag ab 15 Uhr passt.";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;

const OFFENE_PLAETZE_JE_MANDANT = 4;
const ZUSTELLFRIST_MS = 1;
const ANTWORTFRIST_MS = 50_000;
const VOR_ABLAUF_MS = 25_000;
const UEBER_ABLAUF_MS = 50_000;
const GEHALTENE_ANFRAGE_MS = 30_000;
const LOG_WARTE_MS = 20_000;
const ANRUF_LAEUFT_SEIT_MS = 5000;
const MS_JE_S = 1000;
const EINE_STUNDE_MS = 3_600_000;
const TESTFRIST_MS = 60_000;

const RUECKFRAGE_ENV = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: WERKZEUG_GEHEIMNIS,
  CONSULT_WAIT_MS: "200",
});

const KURZE_ZUSTELLFRIST_ENV = Object.freeze({
  ...RUECKFRAGE_ENV,
  EL_CONSULT_DELIVERY_MS: String(ZUSTELLFRIST_MS),
});

const GLEICHE_ANTWORTFRIST_ENV = Object.freeze({
  ...RUECKFRAGE_ENV,
  CONSULT_OPEN_MS: String(ANTWORTFRIST_MS),
  EL_CONSULT_DELIVERY_MS: String(ANTWORTFRIST_MS),
  EL_CONSULT_ANSWER_MS: String(ANTWORTFRIST_MS),
});

const anrufId = (nr) => `${ANRUF}_${nr}`;
const gespraechId = (nr) => `${GESPRAECH}_${nr}`;

const laufendeAnrufe = (anzahl) =>
  seedState({
    calls: Array.from({ length: anzahl }, (_, nr) =>
      seedCall({
        id: anrufId(nr),
        status: "active",
        direction: "outbound",
        maxDurationS: 300,
        answeredAt: new Date(nowSeconds() * MS_JE_S - ANRUF_LAEUFT_SEIT_MS).toISOString(),
        elevenlabsConversationId: gespraechId(nr),
      }),
    ),
  });

const jsonPost = (url, koerper, { headers = {}, wartezeitMs = 0 } = {}) =>
  abrufMitFrist(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(koerper),
    },
    { wartezeitMs },
  );

const rueckfrageStellen = (srv, nr) =>
  jsonPost(
    `${srv.localUrl}/webhooks/elevenlabs/consult`,
    { conversation_id: gespraechId(nr), question: FRAGE },
    { headers: { "x-hermes-tool-token": WERKZEUG_GEHEIMNIS }, wartezeitMs: GEHALTENE_ANFRAGE_MS },
  );

const gestelltAbwarten = (srv, nr) =>
  waitForLog(srv, new RegExp(`\\[consult-raised\\] gestellt call=${anrufId(nr)} `), LOG_WARTE_MS);

const rueckfrageAbholen = (srv, nr) =>
  abrufMitFrist(
    `${srv.localUrl}/api/calls/${anrufId(nr)}/consult`,
    {},
    { wartezeitMs: GEHALTENE_ANFRAGE_MS },
  );

const antwortSenden = (srv, nr, koerper) =>
  jsonPost(`${srv.localUrl}/api/calls/${anrufId(nr)}/consult/answer`, {
    event_id: "c0",
    ...koerper,
  });

async function gespeicherteRueckfrage(srv, nr) {
  const { calls } = await srv.leseSpeicher();
  const anruf = calls.find((eintrag) => eintrag.id === anrufId(nr));
  return anruf.consults[0];
}

async function mitServer(env, anzahlAnrufe, ablauf) {
  const srv = await starteHermesAufPglite({ env, seed: laufendeAnrufe(anzahlAnrufe) });
  try {
    return await ablauf(srv);
  } finally {
    await srv.stop();
  }
}

async function nochOffen(anfragen) {
  const naechsteRunde = new Promise(setImmediate).then(() => "offen");
  return Promise.race([Promise.all(anfragen).then(() => "beantwortet"), naechsteRunde]);
}

test("bei angehaltener Test-Uhr halten vier Rueckfragen mit 1 ms Zustellfrist ihren Platz, die fuenfte bekommt kein_freier_platz, erst vorstellen beendet die vier mit not_delivered", () =>
  mitServer(KURZE_ZUSTELLFRIST_ENV, OFFENE_PLAETZE_JE_MANDANT + 1, async (srv) => {
    await uhrAnhalten(srv);
    const gehalten = [];
    for (let nr = 0; nr < OFFENE_PLAETZE_JE_MANDANT; nr += 1) {
      gehalten.push(rueckfrageStellen(srv, nr));
      await gestelltAbwarten(srv, nr);
    }

    const fuenfte = await rueckfrageStellen(srv, OFFENE_PLAETZE_JE_MANDANT);

    assert.equal(
      fuenfte.status,
      HTTP_NOT_FOUND,
      "die fuenfte Rueckfrage findet keinen Platz, weil die Zustellfrist der vier bei angehaltener Uhr nicht ablaeuft",
    );
    assert.deepEqual(await fuenfte.json(), { error: "kein_freier_platz" });
    assert.equal(
      await nochOffen(gehalten),
      "offen",
      "die vier Rueckfragen warten, bis der Test die Uhr vorstellt",
    );

    await uhrVorstellen(srv, ZUSTELLFRIST_MS);
    const antworten = await Promise.all(gehalten);

    for (const antwort of antworten) {
      assert.equal(antwort.status, HTTP_OK);
      const koerper = await antwort.json();
      assert.equal(koerper.status, "timeout", "nach dem Vorstellen laeuft die Zustellfrist ab");
      assert.equal(koerper.reason, "not_delivered");
    }
  }));

test("bei angehaltener Test-Uhr nimmt POST /consult/answer eine Antwort vor Ablauf der Antwort-Frist an und lehnt sie nach Ablauf ab wie das Gespraech", () =>
  mitServer(GLEICHE_ANTWORTFRIST_ENV, 2, async (srv) => {
    await uhrAnhalten(srv);
    const gestellt = [];
    for (const nr of [0, 1]) {
      gestellt.push(rueckfrageStellen(srv, nr));
      await gestelltAbwarten(srv, nr);
      assert.equal((await rueckfrageAbholen(srv, nr)).status, HTTP_OK);
      assert.equal((await antwortSenden(srv, nr, { status: "working" })).status, HTTP_OK);
    }

    await uhrVorstellen(srv, VOR_ABLAUF_MS);
    const rechtzeitig = await antwortSenden(srv, 0, { answers: [ANTWORT] });
    assert.equal(
      rechtzeitig.status,
      HTTP_OK,
      "vor Ablauf der Antwort-Frist wird die Antwort angenommen",
    );
    assert.equal((await rechtzeitig.json()).accepted, true);
    assert.equal((await (await gestellt[0]).json()).status, "answered");

    await uhrVorstellen(srv, UEBER_ABLAUF_MS);
    const verspaetet = await antwortSenden(srv, 1, { answers: [ANTWORT] });
    assert.equal(
      verspaetet.status,
      HTTP_CONFLICT,
      "nach Ablauf der Antwort-Frist auf der Test-Uhr lehnt POST /consult/answer die Antwort ab",
    );
    const imGespraech = await (await gestellt[1]).json();
    assert.equal(
      imGespraech.status,
      "timeout",
      "das Gespraech rechnet mit derselben Uhr und derselben Frist",
    );
    assert.equal(imGespraech.reason, "timeout");
    assert.notEqual((await gespeicherteRueckfrage(srv, 1)).status, "answered");
  }));

test(
  "bei angehaltener Test-Uhr und offener Rueckfrage endet der Server, ohne dass der Test die Uhr vorstellt",
  { timeout: TESTFRIST_MS },
  async () => {
    const srv = await starteHermesAufPglite({
      env: GLEICHE_ANTWORTFRIST_ENV,
      seed: laufendeAnrufe(1),
    });
    let gestellt;
    try {
      await uhrAnhalten(srv);
      gestellt = rueckfrageStellen(srv, 0).catch((fehler) => fehler);
      await gestelltAbwarten(srv, 0);
    } finally {
      await srv.stop();
    }
    await gestellt;
    assert.notEqual(
      srv.child.exitCode ?? srv.child.signalCode,
      null,
      "der Kindprozess ist beendet",
    );
  },
);

test(
  "bei angehaltener und um eine Stunde vorgestellter Test-Uhr traegt die gestellte Rueckfrage die Zeit der Test-Uhr",
  { timeout: TESTFRIST_MS },
  () =>
    mitServer(GLEICHE_ANTWORTFRIST_ENV, 1, async (srv) => {
      const vorDemAnhalten = nowSeconds() * MS_JE_S;
      await uhrAnhalten(srv);
      await uhrVorstellen(srv, EINE_STUNDE_MS);
      rueckfrageStellen(srv, 0).catch(() => {});
      await gestelltAbwarten(srv, 0);

      const { askedAt } = await gespeicherteRueckfrage(srv, 0);
      assert.ok(
        Date.parse(askedAt) >= vorDemAnhalten + EINE_STUNDE_MS,
        `die Rueckfrage traegt die Zeit der Test-Uhr (mindestens eine Stunde nach dem Anhalten), nicht die echte Uhr: ${askedAt}`,
      );
    }),
);

const ABFRAGE_ZEITSTEMPEL_SQL = "SELECT consult_polled_at_ms FROM call WHERE id = $1";

async function notierteAbfrage(srv, nr) {
  const frist = AbortSignal.timeout(LOG_WARTE_MS);
  for (;;) {
    const { rows } = await srv.sql(ABFRAGE_ZEITSTEMPEL_SQL, [anrufId(nr)]);
    const notiert = Number(rows[0].consult_polled_at_ms);
    if (notiert > 0) return notiert;
    if (frist.aborted)
      throw new Error(
        `die Abfrage von ${anrufId(nr)} wurde binnen ${LOG_WARTE_MS} ms nicht notiert`,
      );
    await new Promise(setImmediate);
  }
}

test(
  "bei angehaltener und um eine Stunde vorgestellter Test-Uhr traegt der Zeitstempel der letzten Abfrage im pg-Speicher die Zeit der Test-Uhr",
  { timeout: TESTFRIST_MS },
  () =>
    mitServer(RUECKFRAGE_ENV, 1, async (srv) => {
      const vorDemAnhalten = nowSeconds() * MS_JE_S;
      await uhrAnhalten(srv);
      await uhrVorstellen(srv, EINE_STUNDE_MS);
      const abbruch = new AbortController();
      const abfrage = abrufMitFrist(
        `${srv.localUrl}/api/calls/${anrufId(0)}/consult`,
        { signal: abbruch.signal },
        { wartezeitMs: GEHALTENE_ANFRAGE_MS },
      );
      abfrage.catch(() => {});
      try {
        const notiert = await notierteAbfrage(srv, 0);
        assert.ok(
          notiert >= vorDemAnhalten + EINE_STUNDE_MS,
          `consult_polled_at_ms traegt die Zeit der Test-Uhr (mindestens eine Stunde nach dem Anhalten), nicht die echte Uhr: ${notiert}`,
        );
      } finally {
        abbruch.abort();
      }
    }),
);

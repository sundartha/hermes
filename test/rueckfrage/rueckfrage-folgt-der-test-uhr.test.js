import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { nowSeconds, seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { ELEVENLABS_TOOL_TOKEN_TEST_UHR } from "../gemeinsam/erfundene-geheimnisse.js";

const WERKZEUG_GEHEIMNIS = ELEVENLABS_TOOL_TOKEN_TEST_UHR;
const ANRUF = "call_test_uhr";
const GESPRAECH = "conv_test_uhr";
const FRAGE = "Darf ich den Termin am Donnerstag zusagen?";
const ANTWORT = "Donnerstag ab 15 Uhr passt.";

const HTTP_OK = 200;
const HTTP_CONFLICT = 409;

const ANTWORTFRIST_MS = 50_000;
const VOR_ABLAUF_MS = 25_000;
const UEBER_ABLAUF_MS = 50_000;
const ANRUF_LAEUFT_SEIT_MS = 5000;
const MS_JE_S = 1000;
const GRENZE = { timeout: 120_000 };
const ENDET_NICHT_WAEHREND_DES_TESTS_S = 3600;

const UMGEBUNG = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: WERKZEUG_GEHEIMNIS,
  CONSULT_WAIT_MS: "200",
  CONSULT_OPEN_MS: String(ANTWORTFRIST_MS),
  EL_CONSULT_DELIVERY_MS: String(ANTWORTFRIST_MS),
  EL_CONSULT_ANSWER_MS: String(ANTWORTFRIST_MS),
});

const RECHTZEITIG = 0;
const ZU_SPAET = 1;
const VOM_AGENTEN = 2;
const VOM_ASSISTENTEN = 3;
const ANRUFE = [RECHTZEITIG, ZU_SPAET, VOM_AGENTEN, VOM_ASSISTENTEN];

const anrufId = (nr) => `${ANRUF}_${nr}`;
const gespraechId = (nr) => `${GESPRAECH}_${nr}`;

const laufendeAnrufe = () =>
  seedState({
    calls: ANRUFE.map((nr) =>
      seedCall({
        id: anrufId(nr),
        status: "active",
        direction: "outbound",
        maxDurationS: ENDET_NICHT_WAEHREND_DES_TESTS_S,
        answeredAt: new Date(nowSeconds() * MS_JE_S - ANRUF_LAEUFT_SEIT_MS).toISOString(),
        elevenlabsConversationId: gespraechId(nr),
      }),
    ),
  });

const jsonPost = (url, koerper, { headers = {} } = {}) =>
  abrufMitFrist(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(koerper),
    },
  );

const rueckfrageStellen = (srv, nr) =>
  jsonPost(
    `${srv.localUrl}/webhooks/elevenlabs/consult`,
    { conversation_id: gespraechId(nr), question: FRAGE },
    { headers: { "x-hermes-tool-token": WERKZEUG_GEHEIMNIS } },
  );

const rueckfrageAbholen = (srv, nr) =>
  abrufMitFrist(`${srv.localUrl}/api/calls/${anrufId(nr)}/consult`);

const antwortSenden = (srv, nr, koerper) =>
  jsonPost(`${srv.localUrl}/api/calls/${anrufId(nr)}/consult/answer`, {
    event_id: "c0",
    ...koerper,
  });

async function gespeicherteRueckfrage(srv, nr) {
  const { calls } = await srv.leseSpeicher();
  const anruf = calls.find((eintrag) => eintrag.id === anrufId(nr));
  return anruf.consults?.[0];
}

const gestelltAbwarten = (t, srv, nr) => srv.warteBis(t, () => gespeicherteRueckfrage(srv, nr));

const quittungGespeichertAbwarten = (t, srv, nr) =>
  srv.warteBis(t, async () => {
    const { askDeliveredAt, ackedAt } = await gespeicherteRueckfrage(srv, nr);
    return Boolean(askDeliveredAt && ackedAt);
  });

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({ env: UMGEBUNG, seed: laufendeAnrufe() });
  await uhrAnhalten(srv);
}, GRENZE);

after(() => srv?.stop());

test("Eine Antwort vor Ablauf der Frist erreicht das Gespräch, eine nach Ablauf wird abgelehnt, und das Gespräch geht ohne Antwort weiter", GRENZE, async (t) => {
  const gestellt = [];
  for (const nr of [RECHTZEITIG, ZU_SPAET]) {
    gestellt.push(rueckfrageStellen(srv, nr));
    await gestelltAbwarten(t, srv, nr);
    assert.equal((await rueckfrageAbholen(srv, nr)).status, HTTP_OK);
    assert.equal((await antwortSenden(srv, nr, { status: "working" })).status, HTTP_OK);
    await quittungGespeichertAbwarten(t, srv, nr);
  }

  await uhrVorstellen(srv, VOR_ABLAUF_MS);
  const rechtzeitig = await antwortSenden(srv, RECHTZEITIG, { answers: [ANTWORT] });
  assert.equal(rechtzeitig.status, HTTP_OK);
  assert.equal((await rechtzeitig.json()).accepted, true);
  const beantwortet = await (await gestellt[0]).json();
  assert.deepEqual([beantwortet.status, beantwortet.answer], ["answered", ANTWORT], "das Gespräch bekommt die Antwort");

  await uhrVorstellen(srv, UEBER_ABLAUF_MS);
  assert.equal((await antwortSenden(srv, ZU_SPAET, { answers: [ANTWORT] })).status, HTTP_CONFLICT);
  const abgelaufen = await (await gestellt[1]).json();
  assert.deepEqual([abgelaufen.status, abgelaufen.reason], ["timeout", "timeout"], "das Gespräch wartet nicht länger");
  assert.notEqual((await gespeicherteRueckfrage(srv, ZU_SPAET)).status, "answered");
});

const GEMEINSAME_ABFRAGE = /\bxmin\b/;

test("Warten ein Assistent und der Telefon-Agent auf zwei Anrufe, fragt die Instanz für beide in derselben Abfrage", GRENZE, async (t) => {
  const mindestens = (kennung, anzahl) => srv.warteBis(t, async () => (await srv.anfragen.gezaehlt(kennung)) >= anzahl);
  rueckfrageStellen(srv, VOM_AGENTEN).catch(() => {});
  await gestelltAbwarten(t, srv, VOM_AGENTEN);
  const anlauf = await srv.anfragen.zaehlen(GEMEINSAME_ABFRAGE, anrufId(VOM_ASSISTENTEN));
  rueckfrageAbholen(srv, VOM_ASSISTENTEN).catch(() => {});
  await mindestens(anlauf, 2);

  const fuerAgent = await srv.anfragen.zaehlen(GEMEINSAME_ABFRAGE, anrufId(VOM_AGENTEN));
  const fuerAssistent = await srv.anfragen.zaehlen(GEMEINSAME_ABFRAGE, anrufId(VOM_ASSISTENTEN));
  const alle = await srv.anfragen.zaehlen(GEMEINSAME_ABFRAGE);
  await mindestens(alle, 6);
  const abfragen = await srv.anfragen.gezaehlt(alle);
  const ohneAgent = Math.max(0, abfragen - (await srv.anfragen.gezaehlt(fuerAgent)));
  const ohneAssistent = Math.max(0, abfragen - (await srv.anfragen.gezaehlt(fuerAssistent)));
  assert.deepEqual({ ohneAgent, ohneAssistent }, { ohneAgent: 0, ohneAssistent: 0 }, "gemeinsame Abfragen, in denen einer der beiden fehlt");
});

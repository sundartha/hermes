import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { OWNER_TEST_FIRST_NAME, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteNachbau } from "../gemeinsam/nachbau.js";

const TENANT_ID = seedCall().tenantId;
const HTTP_OK = 200;
const HTTP_CONFLICT = 409;
const HTTP_SERVER_FEHLER = 500;
const ZEITGRENZE_MS = 120_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const AGENT_ID = "agent_3365_nach_tts";
const SPRACHAUSGABE = Object.freeze({ methode: "POST", pfad: "/v1/text-to-speech/{voice_id}/stream" });
const WAHL = Object.freeze({ methode: "POST", pfad: "/v2/calls" });
const TEXML_VORSATZ = "/v2/texml/";
const DEPLOY_TOKEN = "3365-nach-tts-deploy-token-mindestens-32";
const NUMMERN = ["+4915112360001", "+4915112360002"];
const ANRUF_ID_SQL = "SELECT id FROM call WHERE to_e164 = $1";

const umgebung = {};
const nachbau = await starteNachbau({ after });

before(async () => {
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: {
      ...elInboundInitSpawnEnv(AGENT_ID),
      ELEVENLABS_OUTBOUND_ENABLED: "true",
      ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
      ELEVENLABS_OUTBOUND_VORSPANN: "true",
      TELNYX_CALL_CONTROL_APP_ID: "cc_app_nach_tts",
      ELEVENLABS_API_KEY: nachbau.umgebungFuerHermes.ELEVENLABS_API_KEY,
      ELEVENLABS_API_BASE: nachbau.url,
      ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_nach_tts",
      ELEVENLABS_RESULT_POLL_MS: "60000",
      TELNYX_API_BASE: nachbau.url,
      TELNYX_API_KEY: nachbau.umgebungFuerHermes.TELNYX_API_KEY,
      TELNYX_CONNECTION_ID: "conn_nach_tts",
      TELNYX_ACCOUNT_SID: "acct_nach_tts",
      PUBLIC_URL: "https://agent.test",
      HERMES_DEPLOY_TOKEN: DEPLOY_TOKEN,
    },
    seed: seedState({ tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] }),
  });
}, GRENZE);

after(async () => {
  await umgebung.srv.stop();
}, GRENZE);

const anrufStarten = (to) =>
  abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
  });
const anrufZu = async (to) => {
  const { srv } = umgebung;
  return (await srv.leseSpeicher()).calls.find((eintrag) => eintrag.to === to);
};
const anrufIdZu = (t, to) =>
  umgebung.srv.warteBis(t, async () => {
    const { rows } = await umgebung.srv.sql(ANRUF_ID_SQL, [to]);
    return rows[0]?.id;
  });
const wahlen = async () => (await nachbau.anfragen(WAHL)).length;
const texmlAufrufe = async () => (await nachbau.anfragen()).map(({ pfad }) => pfad).filter((pfad) => pfad.startsWith(TEXML_VORSATZ));

async function startenUndWarten(t, to, waehrend) {
  const vorher = await nachbau.anfragen(SPRACHAUSGABE);
  const ausbleibende = await nachbau.bestelle({ ...SPRACHAUSGABE, ausbleibt: true });
  const fehler = await nachbau.bestelle({ ...SPRACHAUSGABE, status: HTTP_SERVER_FEHLER, inhalt: "{}" });
  try {
    const start = anrufStarten(to);
    await nachbau.warteAufAnfragen(t, SPRACHAUSGABE, vorher.length + 1);
    try {
      await waehrend(await anrufIdZu(t, to));
    } finally {
      await nachbau.nimmZurueck(ausbleibende);
    }
    return await start;
  } finally {
    await nachbau.nimmZurueck(fehler);
  }
}

const setzeAnrufpause = async (an) => {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/intern/anrufpause`, {
    method: "POST",
    headers: { Authorization: `Bearer ${DEPLOY_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ an }),
  });
  assert.equal(antwort.status, HTTP_OK);
};

test("3365-B4: cancel_call waehrend des TTS-Wartens, danach TTS-Fehler -> 409, kein TeXML, kein POST /v2/calls", GRENZE, async (t) => {
  const wahlenVorher = await wahlen();
  const antwort = await startenUndWarten(t, NUMMERN[0], async (callId) => {
    const abbruch = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
    assert.equal(abbruch.status, HTTP_OK);
    assert.equal((await abbruch.json()).status, "cancelled", "der Abbruch wirkt, solange der Anruf noch auf die Ansage wartet");
  });
  assert.equal(antwort.status, HTTP_CONFLICT);
  assert.deepEqual(await texmlAufrufe(), []);
  assert.equal(await wahlen(), wahlenVorher, "beim Anbieter kommt keine Wahl an");
  assert.equal((await anrufZu(NUMMERN[0])).status, "cancelled");
});

test("3365-B4: Anrufpause waehrend des TTS-Wartens, danach TTS-Fehler -> keine Wahl, kein TeXML, Anruf failed", GRENZE, async (t) => {
  const wahlenVorher = await wahlen();
  const antwort = await startenUndWarten(t, NUMMERN[1], async () => setzeAnrufpause(true)).finally(() => setzeAnrufpause(false));
  assert.notEqual(antwort.status, HTTP_OK);
  assert.deepEqual(await texmlAufrufe(), []);
  assert.equal(await wahlen(), wahlenVorher, "beim Anbieter kommt keine Wahl an");
  assert.equal((await anrufZu(NUMMERN[1])).status, "failed");
});

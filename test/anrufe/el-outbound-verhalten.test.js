import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { TELNYX_TEST_OWNER_NUMBER, seedState } from "../helpers.js";
import { abrufOhnePool } from "../gemeinsam/abruf-ohne-pool.mjs";
import { EL_R5_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const HTTP_OK = 200;
const AGENT_ID = "agent_r5_test";
const PHONE_ID = "phnum_r5_test";
const FR_ZIEL = "+33612345678";
const CONVERSATION_ID = "conv_r5_test";

const EINSTELLUNG_SPRACHE_SQL = "UPDATE settings SET language = $2 WHERE tenant_id = $1 RETURNING tenant_id";

async function starteMitGespeicherterSprache(optionen, sprache) {
  const gesaet = await starteHermesAufPglite(optionen);
  try {
    const { rows } = await gesaet.sql(EINSTELLUNG_SPRACHE_SQL, [BOOTSTRAP_TENANT_ID, sprache]);
    assert.equal(rows.length, 1, `Einstellung ${sprache} ist fuer ${BOOTSTRAP_TENANT_ID} gespeichert`);
    return gesaet;
  } catch (fehler) {
    await gesaet.stop();
    throw fehler;
  }
}

async function startElevenLabsAttrappe() {
  const starts = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      if (req.url.startsWith("/v1/convai/sip-trunk/outbound-call")) {
        starts.push(JSON.parse(raw || "{}"));
        return res.end(JSON.stringify({ success: true, conversation_id: CONVERSATION_ID }));
      }
      return res.end(JSON.stringify({ status: "processing" }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    starts,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const EL_ENV = {
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_AGENT_ID: AGENT_ID,
  ELEVENLABS_AGENT_PHONE_NUMBER_ID: PHONE_ID,
  ELEVENLABS_API_KEY: EL_R5_SCHLUESSEL,
  ELEVENLABS_RESULT_POLL_MS: "150",
  ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false",
  FAKE_ORIGINATE: "false",
};

async function mitElevenLabs({ sprache = "de", env = {} }, lauf) {
  const el = await startElevenLabsAttrappe();
  const srv = await starteMitGespeicherterSprache({
    env: { ...EL_ENV, ELEVENLABS_API_BASE: el.url, ...env },
    seed: seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
      profiles: { [BOOTSTRAP_TENANT_ID]: { maxCallsPerHour: null } },
    }),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  }, sprache);
  try {
    return await lauf({ srv, el });
  } finally {
    await srv.stop();
    await el.close();
  }
}

let zielZaehler = 0;
const naechstesZiel = () => `+49151123${String(40000 + zielZaehler++)}`;

async function rufe(srv, koerper) {
  const res = await abrufOhnePool(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: naechstesZiel(), opening_sentence: satzAusAuftrag(koerper.objective, koerper.language), ...koerper }),
  });
  return { status: res.status, body: await res.json() };
}

const VORSPANN_ENV = {
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "150",
  ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false",
};

async function mitVorspann({ sprache = "de", env = {} }, lauf) {
  const srv = await starteMitGespeicherterSprache({
    env: { ...VORSPANN_ENV, ...env },
    seed: seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
      profiles: { [BOOTSTRAP_TENANT_ID]: { maxCallsPerHour: null } },
    }),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  }, sprache);
  try {
    return await lauf({ srv });
  } finally {
    await srv.stop();
  }
}

async function vorspannInit(srv, koerper) {
  const antwort = await rufe(srv, koerper);
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
  return initInhaltAufPglite(srv, { callId: antwort.body.callId });
}

async function einAnruf(optionen, koerper) {
  return mitVorspann(optionen, async ({ srv }) => ({ start: await vorspannInit(srv, koerper), call: (await srv.leseSpeicher()).calls.at(-1) }));
}

const variablenVon = (start) => start.dynamic_variables;
const ueberVon = (start) => start.conversation_config_override;
const letzterAnruf = async (srv) => (await srv.leseSpeicher()).calls.at(-1);

const DE_PFLICHT = "ich bin Hermes, der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen.";

test("3395-R5: Fremdziel gleicher Sprache - Eroeffnung, Offenlegung und Anrufbeantworter-Text exakt, keine first_message", async () => {
  await mitVorspann({}, async ({ srv }) => {
    const inhalt = await vorspannInit(srv, { objective: "Termin zur Bremsenprüfung vereinbaren" });
    assert.ok(srv.vorspannAttrappe.pfade.includes("/v2/calls"));
    assert.match((await letzterAnruf(srv)).to, /^\+49151123\d{5}$/);
    const v = variablenVon(inhalt);
    assert.equal(v.opening_line, "es geht um Folgendes: Termin zur Bremsenprüfung vereinbaren.");
    assert.equal(v.eroeffnung, "");
    assert.equal(
      v.eroeffnung_gesagt,
      `Hallo, es geht um Folgendes: Termin zur Bremsenprüfung vereinbaren – ${DE_PFLICHT}`,
    );
    assert.equal(
      v.voicemail_line,
      "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel. Das Gespräch wird für meinen Auftraggeber zusammengefasst. " +
        "Ich hinterlasse diese Nachricht, weil niemand abgehoben hat. Es geht um Folgendes: Termin zur Bremsenprüfung vereinbaren. " +
        "Wie sieht es damit aus? Ich versuche es später noch einmal. Auf Wiederhören.",
    );
    assert.equal(v.callee_relation, "");
    assert.deepEqual(ueberVon(inhalt).agent, { language: "de", first_message: "Es geht um Folgendes: Termin zur Bremsenprüfung vereinbaren. Bitte sprechen Sie." });
    assert.equal(ueberVon(inhalt).tts.voice_id, "cqPdIo76zSHFDcSZpFov");
  });
});

test("3395-R5: franzoesisches Ziel bei deutschem Mandanten - Pflichtsatz und Gespraech deutsch", async () => {
  await mitVorspann({}, async ({ srv }) => {
    const inhalt = await vorspannInit(srv, { to: FR_ZIEL, objective: "Ist der Tisch frei?" });
    const gesprochen = `Hallo, ich rufe an, um ein kurzes Anliegen zu klären – ${DE_PFLICHT}`;
    assert.equal(ueberVon(inhalt).agent.language, "de");
    assert.equal(ueberVon(inhalt).agent.first_message, "Ich rufe an, um ein kurzes Anliegen zu klären. Bitte sprechen Sie.");
    assert.equal(variablenVon(inhalt).eroeffnung_gesagt, gesprochen);
    assert.equal(variablenVon(inhalt).eroeffnung, "");
    assert.equal(variablenVon(inhalt).opening_line, "ich rufe an, um ein kurzes Anliegen zu klären.");
    assert.match(variablenVon(inhalt).callee_timezone, /Europe\/Paris/);
    assert.equal(
      variablenVon(inhalt).voicemail_line,
      "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel. Das Gespräch wird für meinen Auftraggeber zusammengefasst. Ich hinterlasse diese Nachricht, weil niemand abgehoben hat. Ich rufe an, um ein kurzes Anliegen zu klären. Wie sieht es damit aus? Ich versuche es später noch einmal. Auf Wiederhören.",
    );
  });
});

test("3395-R5: Sprachwunsch und Mandantensprache bestimmen Gespraechssprache und Stimme getrennt vom Ziel", async () => {
  const mandant = await einAnruf({ sprache: "fr" }, { objective: "Réserver une table", language: "fr" });
  const wunsch = await einAnruf({ sprache: "fr" }, { objective: "Book a table", language: "en" });
  assert.equal(ueberVon(mandant.start).agent.language, "fr");
  assert.equal(ueberVon(wunsch.start).agent.language, "en");
  assert.equal(ueberVon(mandant.start).agent.first_message, "Voici l'objet de mon appel : Réserver une table. Je vous écoute.");
  assert.ok(variablenVon(mandant.start).eroeffnung_gesagt.startsWith("Bonjour"));
  assert.equal(ueberVon(mandant.start).tts.voice_id, ueberVon(wunsch.start).tts.voice_id);
  assert.equal(variablenVon(mandant.start).opening_line, "voici l'objet de mon appel : Réserver une table.");
  assert.equal(variablenVon(wunsch.start).opening_line, "here's what I'm calling about: Book a table.");
  assert.equal(mandant.call.language, "fr");
  assert.equal(wunsch.call.language, "en");
});

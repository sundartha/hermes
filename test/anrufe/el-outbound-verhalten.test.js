import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { TELNYX_TEST_OWNER_NUMBER, seedState } from "../helpers.js";
import { abrufOhnePool } from "../gemeinsam/abruf-ohne-pool.mjs";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const HTTP_OK = 200;
const DE_ZIEL = "+4915112340000";
const FR_ZIEL = "+33612345678";

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    env: {
      ELEVENLABS_OUTBOUND_ENABLED: "true",
      ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
      ELEVENLABS_OUTBOUND_VORSPANN: "true",
      ELEVENLABS_RESULT_POLL_MS: "150",
      ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false",
    },
    seed: seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
      profiles: { [BOOTSTRAP_TENANT_ID]: { maxCallsPerHour: null } },
    }),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
});

after(() => srv?.stop());

async function vorspannInit(auftrag) {
  const antwort = await abrufOhnePool(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ opening_sentence: satzAusAuftrag(auftrag.objective, auftrag.language), ...auftrag }),
  });
  const koerper = await antwort.json();
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(koerper));
  return initInhaltAufTestdatenbank(srv, { callId: koerper.callId });
}

const variablenVon = (start) => start.dynamic_variables;
const ueberVon = (start) => start.conversation_config_override;

const DE_PFLICHT = "ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen.";

test("3395-R5: Fremdziel gleicher Sprache - Eroeffnung, Offenlegung und Anrufbeantworter-Text exakt, keine first_message", async () => {
  const inhalt = await vorspannInit({ to: DE_ZIEL, objective: "Termin zur Bremsenprüfung vereinbaren", language: "de" });
  assert.ok(srv.vorspannAttrappe.waehlaufrufe.some(({ to }) => to === DE_ZIEL), "Telnyx waehlt das Ziel");
  const v = variablenVon(inhalt);
  assert.equal(v.opening_line, "es geht um Folgendes: Termin zur Bremsenprüfung vereinbaren.");
  assert.equal(v.eroeffnung, "");
  assert.equal(
    v.eroeffnung_gesagt,
    `Hallo, hier ist Hermes. Es geht um Folgendes: Termin zur Bremsenprüfung vereinbaren – ${DE_PFLICHT}`,
  );
  assert.equal(
    v.voicemail_line,
    "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel. Das Gespräch wird für meinen Auftraggeber zusammengefasst. " +
      "Ich hinterlasse diese Nachricht, weil niemand abgehoben hat. Es geht um Folgendes: Termin zur Bremsenprüfung vereinbaren. " +
      "Ich versuche es später noch einmal. Auf Wiederhören.",
  );
  assert.equal(v.callee_relation, "");
  assert.deepEqual(ueberVon(inhalt).agent, { language: "de", first_message: "" });
  assert.equal(ueberVon(inhalt).tts.voice_id, "cqPdIo76zSHFDcSZpFov");
});

test("3395-R5: ein Anruf auf Deutsch nach Frankreich - Pflichtsatz und Gespraech deutsch, Zeitzone des Angerufenen franzoesisch", async () => {
  const inhalt = await vorspannInit({ to: FR_ZIEL, objective: "Ist der Tisch frei?", language: "de" });
  const gesprochen = `Hallo, hier ist Hermes. Ich rufe an, um ein kurzes Anliegen zu klären – ${DE_PFLICHT}`;
  assert.equal(ueberVon(inhalt).agent.language, "de");
  assert.equal(ueberVon(inhalt).agent.first_message, "", "nach dem Vorspann ist die erste Nachricht des Agenten leer");
  assert.equal(variablenVon(inhalt).eroeffnung_gesagt, gesprochen);
  assert.equal(variablenVon(inhalt).eroeffnung, "");
  assert.equal(variablenVon(inhalt).opening_line, "ich rufe an, um ein kurzes Anliegen zu klären.");
  assert.match(variablenVon(inhalt).callee_timezone, /Europe\/Paris/);
  assert.equal(
    variablenVon(inhalt).voicemail_line,
    "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel. Das Gespräch wird für meinen Auftraggeber zusammengefasst. Ich hinterlasse diese Nachricht, weil niemand abgehoben hat. Ich rufe an, um ein kurzes Anliegen zu klären. Ich versuche es später noch einmal. Auf Wiederhören.",
  );
});

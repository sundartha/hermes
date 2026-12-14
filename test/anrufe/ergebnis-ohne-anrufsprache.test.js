import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { makeJsonMessage, text } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const TENANT = "t_7892_ohne_sprache";
const ANRUF = "call_7892_ohne_sprache";
const ANGENOMMEN_UM = "2026-01-01T00:00:00.000Z";
const BEENDET_UM = "2026-01-01T00:05:00.000Z";
const LEERE_SPRACHANGABE = "";

const MAILBOX_SATZ_DEUTSCH = "Nicht erledigt: Erreicht wurde nur eine Mailbox, keine Person.";
const MAILBOX_SATZ_ENGLISCH = "Not done: only a voicemail box was reached, no person.";

const AUF_BAND = [
  { role: "agent", text: "Guten Tag, ich rufe wegen eines Termins an.", at: ANGENOMMEN_UM },
  { role: "caller", text: "Sie sind mit der Mailbox verbunden.", at: ANGENOMMEN_UM },
];

let modell;
let srv;
let anruf;

before(async (t) => {
  modell = await starteAnbieterServer(({ res }) => {
    const antwort = JSON.stringify({ summary: "Kurz.", actionItems: [], mailbox_only: true });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(makeJsonMessage("msg_7892")([text(antwort)])));
  });
  srv = await starteHermesAufPglite({
    env: {
      WORLD_DEFAULT_LANGUAGE_ENABLED: "false",
      ANTHROPIC_BASE_URL: modell.url,
      ANTHROPIC_API_KEY: "test-7892-key",
    },
    seed: seedState({
      tenants: [{ id: TENANT, status: "active", ownerName: "Jonas Beispiel" }],
      settings: { allowSummaries: true },
      calls: [
        seedCall({
          id: ANRUF,
          tenantId: TENANT,
          goal: "Termin vereinbaren.",
          direction: "outbound",
          language: LEERE_SPRACHANGABE,
          from: "+4915187654321",
          to: "+4915112345678",
          status: "completed",
          answeredAt: ANGENOMMEN_UM,
          endedAt: BEENDET_UM,
          transcript: AUF_BAND,
        }),
      ],
    }),
  });
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${ANRUF}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "completed" }),
  });
  assert.equal(antwort.status, HTTP_OK);
  anruf = await srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    const gespeichert = stand.calls.find((c) => c.id === ANRUF);
    return gespeichert?.summary ? gespeichert : null;
  });
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await srv?.stop();
  await modell?.close();
});

test("Anruf ohne Sprachangabe bei Standardsprache Deutsch: die Zusammenfassung endet mit dem deutschen Mailbox-Satz", () => {
  assert.equal(anruf.language, LEERE_SPRACHANGABE, "der Anruf ist mit leerer Sprachangabe gespeichert");
  assert.ok(
    anruf.summary.endsWith(MAILBOX_SATZ_DEUTSCH),
    `die Zusammenfassung endet mit dem deutschen Mailbox-Satz der Standardsprache: ${anruf.summary}`,
  );
  assert.ok(
    !anruf.summary.includes(MAILBOX_SATZ_ENGLISCH),
    `die Zusammenfassung enthaelt den englischen Mailbox-Satz nicht: ${anruf.summary}`,
  );
});

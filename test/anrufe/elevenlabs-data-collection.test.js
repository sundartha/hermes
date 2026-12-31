import assert from "node:assert/strict";
import { test } from "node:test";

import { beendeAnruf, erzeugeTexte } from "../../src/anrufe/eingang.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { neueAbrechnungsverfolgung } from "../helpers/abrechnungsverfolgung.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import {
  createCall,
  makeDefaultState,
  recordCalleeConfirmedTimezone,
  recordProviderCollectedFields,
} from "../../src/store/state-ops.js";
import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { withFetch } from "../helpers.js";
import { CONVERSATION_DONE_WITH_DATA_COLLECTION } from "../fixtures/elevenlabs-conversations.js";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const { makeElevenLabsOutbound } = elevenlabsOutbound();

const ACCOUNT = { apiKey: "test-key", apiBase: "https://el.test" };
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;

const { speicher } = await oeffneFassadeAufTestdatenbank();

function freshCall(state) {
  return createCall(state, {
    direction: "outbound",
    from: "+491700000000",
    to: "+491701111111",
    tenantId: BOOTSTRAP_TENANT_ID,
  });
}

test("recordProviderCollectedFields: schreibt alle vier Angaben additiv, ohne summary/objectiveAchieved anzufassen", () => {
  const state = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const call = freshCall(state);
  call.summary = "Bestehende Zusammenfassung.";
  call.objectiveAchieved = true;

  const { changed } = recordProviderCollectedFields(state, call.id, {
    appointmentDate: "March 3",
    appointmentTime: "2:30 PM",
    amount: "60",
    currency: "USD",
  });

  assert.equal(changed, true);
  assert.equal(call.appointmentDate, "March 3");
  assert.equal(call.appointmentTime, "2:30 PM");
  assert.equal(call.amount, "60");
  assert.equal(call.currency, "USD");
  assert.equal(call.summary, "Bestehende Zusammenfassung.", "der Freitext bleibt unveraendert (additiv, kein Ersatz)");
  assert.equal(call.objectiveAchieved, true, "objectiveAchieved bleibt unveraendert");
});

test("recordProviderCollectedFields: fehlende Angaben (undefined) landen als null, kein Platzhaltertext", () => {
  const state = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const call = freshCall(state);

  recordProviderCollectedFields(state, call.id, {
    appointmentDate: "March 3",
    appointmentTime: undefined,
    amount: undefined,
    currency: undefined,
  });

  assert.equal(call.appointmentDate, "March 3");
  assert.equal(call.appointmentTime, null);
  assert.equal(call.amount, null);
  assert.equal(call.currency, null);
});

test("recordCalleeConfirmedTimezone: Wert, Herkunft und Zeitstempel werden gemeinsam gesetzt", () => {
  const state = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const call = freshCall(state);
  assert.equal(call.calleeConfirmedTimezone, null, "Vorbedingung: frischer Call ohne bestaetigte Zone");

  const confirmedAt = "2026-08-16T10:00:00.000Z";
  const { changed } = recordCalleeConfirmedTimezone(state, call.id, {
    timezone: "Eastern time",
    origin: "elevenlabs_data_collection",
    confirmedAt,
  });

  assert.equal(changed, true);
  assert.equal(call.calleeConfirmedTimezone, "Eastern time");
  assert.equal(call.calleeConfirmedTimezoneOrigin, "elevenlabs_data_collection");
  assert.equal(call.calleeConfirmedTimezoneAt, confirmedAt);
});

test("recordCalleeConfirmedTimezone: UEBERSCHREIBBAR (Eigentuemer-Auflage) - ein spaeterer bestaetigter Wert ersetzt einen frueheren, kein set-once", () => {
  const state = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const call = freshCall(state);

  recordCalleeConfirmedTimezone(state, call.id, {
    timezone: "Eastern time",
    origin: "elevenlabs_data_collection",
    confirmedAt: "2026-08-16T10:00:00.000Z",
  });
  recordCalleeConfirmedTimezone(state, call.id, {
    timezone: "Pacific time",
    origin: "elevenlabs_data_collection",
    confirmedAt: "2026-08-16T10:05:00.000Z",
  });

  assert.equal(call.calleeConfirmedTimezone, "Pacific time", "der zweite, spaetere Wert gewinnt");
  assert.equal(call.calleeConfirmedTimezoneAt, "2026-08-16T10:05:00.000Z");
});

async function gelesenNachGespraech(gespraech) {
  const { id } = speicher.createCall({
    direction: "outbound",
    from: "+491700000000",
    to: "+491701111111",
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  await speicher.persistCall(id);
  await speicher.recordElevenlabsConversationId(id, gespraech.conversation_id);
  const el = makeElevenLabsOutbound({
    texte: erzeugeTexte(),
    store: speicher,
    config: withConfigNamespaces({ elevenLabsOutbound: ACCOUNT }),
    beendeAnruf,
    ergebnisSchreiben: async () => {},
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    billThunk: () => () => {},
    finishCall: () => {},
  });
  await withFetch(
    async (_url, init) =>
      init.method === "GET" ? { ok: true, status: HTTP_OK, json: async () => gespraech } : { ok: true, status: HTTP_OK },
    async () => {
      await el.abfrageDurchLauf(id);
      await offeneArbeitAbwarten();
    },
  );
  return speicher.leseCall(id);
}

const angabenAus = ({ appointmentDate, appointmentTime, amount, currency, calleeConfirmedTimezone, calleeConfirmedTimezoneOrigin }) => ({
  appointmentDate,
  appointmentTime,
  amount,
  currency,
  calleeConfirmedTimezone,
  calleeConfirmedTimezoneOrigin,
});

test("Nach dem Gespräch stehen Datum, Uhrzeit, Betrag, Währung und die bestätigte Zeitzone einzeln am Anruf, die Kurzfassung von ElevenLabs nicht", { timeout: ZEITGRENZE_MS }, async () => {
  const anruf = await gelesenNachGespraech(CONVERSATION_DONE_WITH_DATA_COLLECTION);

  assert.deepEqual(angabenAus(anruf), {
    appointmentDate: "March 3",
    appointmentTime: "2:30 PM",
    amount: "60",
    currency: "USD",
    calleeConfirmedTimezone: "Eastern time",
    calleeConfirmedTimezoneOrigin: "elevenlabs_data_collection",
  });
  assert.ok(Number.isFinite(Date.parse(anruf.calleeConfirmedTimezoneAt)), `der Zeitpunkt der Bestätigung fehlt: ${anruf.calleeConfirmedTimezoneAt}`);
  assert.deepEqual(
    anruf.transcript.map(({ role, text }) => ({ role, text })),
    [{ role: "agent", text: "So March 3rd, 2:30 PM, sixty dollars. Thank you, goodbye." }],
  );
  assert.equal(anruf.summary ?? null, null, "die Kurzfassung von ElevenLabs wird nicht zur Zusammenfassung des Anrufs");
});

const OHNE_ANGABEN = Object.freeze({
  appointmentDate: null,
  appointmentTime: null,
  amount: null,
  currency: null,
  calleeConfirmedTimezone: null,
  calleeConfirmedTimezoneOrigin: null,
});
const erhoben = (werte) => ({
  data_collection_results: Object.fromEntries(
    Object.entries(werte).map(([id, value]) => [id, { data_collection_id: id, value, rationale: "x" }]),
  ),
});

for (const { fall, kennung, analysis, erwartet } of [
  { fall: "Wertet ElevenLabs das Gespräch nicht aus, bleiben alle Angaben leer", kennung: "conv_nicht_ausgewertet", analysis: null, erwartet: OHNE_ANGABEN },
  {
    fall: "Erhebt ElevenLabs keine Angaben, bleiben sie alle leer",
    kennung: "conv_ohne_angaben",
    analysis: { call_successful: "failure", transcript_summary: "Reached the wrong person." },
    erwartet: OHNE_ANGABEN,
  },
  {
    fall: "Nennt das Gespräch nur Datum und Uhrzeit, stehen genau diese am Anruf",
    kennung: "conv_nur_termin",
    analysis: erhoben({ appointment_date: "March 3", appointment_time: "2:30 PM" }),
    erwartet: { ...OHNE_ANGABEN, appointmentDate: "March 3", appointmentTime: "2:30 PM" },
  },
  {
    fall: "Schickt ElevenLabs leere Texte, zählen sie als fehlend",
    kennung: "conv_leere_texte",
    analysis: erhoben({ appointment_date: "", appointment_time: "", amount: "", currency: "", confirmed_timezone: "" }),
    erwartet: OHNE_ANGABEN,
  },
]) {
  test(fall, { timeout: ZEITGRENZE_MS }, async () => {
    const anruf = await gelesenNachGespraech({
      conversation_id: kennung,
      status: "done",
      transcript: [{ role: "agent", message: "Thank you, goodbye." }],
      analysis,
      metadata: { call_duration_secs: 12, error: null },
    });
    assert.deepEqual(angabenAus(anruf), erwartet);
    assert.equal(anruf.status, "completed");
  });
}

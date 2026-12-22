import assert from "node:assert/strict";
import { test } from "node:test";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { seedCall, seedState } from "../helpers.js";
import { CONV_ID, isoVor, starteAnbieterAttrappe } from "../_iel-inbound-harness.js";

const HTTP_OK = 200;
const RETENTION_DAYS = 30;
const MARKER = "KANARIENVOGEL-4284-Gespraechsinhalt";

const ZEITGRENZE_MS = 120_000;
const POLL_TAKT_MS = 100;
const FRISTEN_TAKT_MS = 40;
const MAX_DAUER_S = 3600;
const FRISCH_S = 5;
const GESPRAECH_S = 30;
const ID = "call_4284_abschluss";
const SERVER_ZEILEN = [
  { role: "agent", text: "Guten Tag, hier spricht ein KI-Assistent." },
  { role: "caller", text: `${MARKER} Ja, bitte?` },
  { role: "agent", text: "Danke, einen schönen Tag." },
];
const anbieterZeilen = (zeilenListe) =>
  zeilenListe.map(({ role, text }) => ({ role: role === "caller" ? "user" : role, message: text }));

const gespraech = (status, zeilenListe, zusammenfassung = "Termin vereinbart.") => ({
  conversation_id: CONV_ID,
  status,
  transcript: anbieterZeilen(zeilenListe),
  analysis: status === "done" ? { call_successful: "success", transcript_summary: zusammenfassung } : null,
  metadata: { call_duration_secs: GESPRAECH_S, phone_call: { direction: "outbound", call_id: "sip_4284" } },
});

const anrufIn = (stand) => stand.calls.find((call) => call.id === ID);
const hatBenachrichtigung = (stand) => stand.notifications.some((eintrag) => eintrag.callId === ID);
const istGeleert = (stand) => anrufIn(stand).transcript.length === 0;
const speicherBis = (t, srv, bedingung) =>
  srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    return bedingung(stand) && stand;
  });

async function mitServerAufPglite({ settings = {}, anruf = {}, env = {}, zeilenImStore = SERVER_ZEILEN, zustand = {} }, lauf) {
  const el = await starteAnbieterAttrappe();
  const answeredAt = isoVor(FRISCH_S);
  const call = seedCall({
    id: ID,
    provider: "telnyx",
    twilioSid: `v3:${ID}`,
    maxDurationS: MAX_DAUER_S,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt,
    startedAt: answeredAt,
    elevenlabsConversationId: CONV_ID,
    elBoundAt: answeredAt,
    fristAbfrageAt: answeredAt,
    transcript: zeilenImStore.map((zeile) => ({ ...zeile, at: answeredAt })),
    ...anruf,
  });
  try {
    const srv = await starteHermesAufPglite({
      env: {
        ELEVENLABS_API_BASE: el.url,
        ELEVENLABS_API_KEY: "test-key",
        ELEVENLABS_RESULT_POLL_MS: String(POLL_TAKT_MS),
        FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS),
        RETENTION_DAYS: String(RETENTION_DAYS),
        ...env,
      },
      seed: seedState({ settings, calls: [call], ...zustand }),
    });
    try {
      await lauf({ srv, el });
    } finally {
      await srv.stop();
    }
  } finally {
    await el.close();
  }
}

const GELOESCHT_MIT_ZUSAMMENFASSUNG = [
  ["Zusammenfassung abgeschaltet", { settings: { allowSummaries: false } }],
  ["nur ein Redebeitrag", { zeilenImStore: SERVER_ZEILEN.slice(1, 2), anbieter: SERVER_ZEILEN.slice(1, 2) }],
  ["RETENTION_DAYS 0", { env: { RETENTION_DAYS: "0" } }],
];

for (const [name, fall] of GELOESCHT_MIT_ZUSAMMENFASSUNG) {
  test(`Kriterium 2: ${name} löscht das Transkript beim Abschluss`, { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitServerAufPglite(fall, async ({ srv, el }) => {
      el.setzeAntwort(gespraech("done", fall.anbieter ?? SERVER_ZEILEN));
      const stand = await speicherBis(t, srv, hatBenachrichtigung);
      assert.equal(anrufIn(stand).status, "completed");
      assert.deepEqual(anrufIn(stand).transcript, []);
    });
  });
}

test("Kriterium 2: gescheiterte Zusammenfassung löscht das Transkript beim Abschluss", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServerAufPglite({ env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:9" } }, async ({ srv, el }) => {
    el.setzeAntwort(gespraech("done", SERVER_ZEILEN, null));
    const stand = await speicherBis(t, srv, istGeleert);
    assert.equal(anrufIn(stand).status, "completed");
    assert.equal(anrufIn(stand).summary, null);
  });
});

const GESCHEITERT_GELOESCHT = [
  ["nur ein Redebeitrag", { zeilenImStore: SERVER_ZEILEN.slice(1, 2), anbieter: SERVER_ZEILEN.slice(1, 2) }],
];

for (const [name, fall] of GESCHEITERT_GELOESCHT) {
  test(`Kriterium 2: gescheiterte Zusammenfassung bei ${name} löscht das Transkript beim Abschluss`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const env = { ANTHROPIC_BASE_URL: "http://127.0.0.1:9" };
    await mitServerAufPglite({ ...fall, env }, async ({ srv, el }) => {
      el.setzeAntwort(gespraech("done", fall.anbieter ?? SERVER_ZEILEN, null));
      const stand = await speicherBis(t, srv, istGeleert);
      assert.equal(anrufIn(stand).status, "completed");
      assert.equal(anrufIn(stand).summary, null);
    });
  });
}

test("Kriterium 2: Status failed löscht das Transkript beim Abschluss", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServerAufPglite({}, async ({ srv, el }) => {
    el.setzeAntwort(gespraech("failed", SERVER_ZEILEN));
    const stand = await speicherBis(t, srv, istGeleert);
    assert.equal(anrufIn(stand).status, "failed");
  });
});

test("Kriterium 2: Status cancelled löscht das Transkript beim Abschluss", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServerAufPglite({}, async ({ srv, el }) => {
    el.setzeAntwort(null);
    const antwort = await request("POST", `${srv.localUrl}/api/calls/${ID}/cancel`);
    assert.equal(antwort.status, HTTP_OK);
    const stand = await speicherBis(t, srv, istGeleert);
    assert.equal(anrufIn(stand).status, "cancelled");
  });
});

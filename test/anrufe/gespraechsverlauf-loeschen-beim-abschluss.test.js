import assert from "node:assert/strict";
import { test } from "node:test";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { seedCall, seedState } from "../helpers.js";
import { CONV_ID, isoVor, starteAnbieterAttrappe } from "../_iel-inbound-harness.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";
import { transkriptGeschlossen } from "./transkript-protokoll.js";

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

const ZUSAMMENFASSUNG = "Termin am Dienstag vereinbart (Hermes).";
const MODELL_UNERREICHBAR = { ANTHROPIC_BASE_URL: "http://127.0.0.1:9" };

const anrufZeile = async (srv) =>
  (await srv.sql(
    `SELECT status, summary, transcript_closed_at,
       (SELECT count(*)::int FROM transcript_segment s WHERE s.call_id = c.id) AS zeilen
     FROM call c WHERE c.id = $1`,
    [ID],
  )).rows[0];

const GELOESCHT_BEIM_ABSCHLUSS = [
  ["Zusammenfassung abgeschaltet", { settings: { allowSummaries: false } }],
  ["nur ein Redebeitrag", { zeilenImStore: SERVER_ZEILEN.slice(1, 2), anbieter: SERVER_ZEILEN.slice(1, 2) }],
  ["RETENTION_DAYS 0", { env: { RETENTION_DAYS: "0" } }],
];

for (const [name, fall] of GELOESCHT_BEIM_ABSCHLUSS) {
  test(`Kriterium 2: ${name} löscht das Transkript beim Abschluss`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const modell = await starteGelingendesZusammenfassungsModell(ZUSAMMENFASSUNG);
    try {
      await mitServerAufPglite({ ...fall, env: { ...fall.env, ANTHROPIC_BASE_URL: modell.url } }, async ({ srv, el }) => {
        el.setzeAntwort(gespraech("done", fall.anbieter ?? SERVER_ZEILEN));
        await srv.warteBis(t, () => transkriptGeschlossen(srv.sql, ID));
        const stand = await srv.leseSpeicher();
        assert.equal(anrufIn(stand).status, "completed");
        assert.deepEqual(anrufIn(stand).transcript, []);
      });
    } finally {
      await modell.close();
    }
  });
}

const GESCHEITERT_BLEIBT = [
  ["drei Redebeiträgen", {}],
  ["nur einem Redebeitrag", { zeilenImStore: SERVER_ZEILEN.slice(1, 2), anbieter: SERVER_ZEILEN.slice(1, 2) }],
];

for (const [name, fall] of GESCHEITERT_BLEIBT) {
  test(`Kriterium 2: Scheitert die Zusammenfassung bei ${name}, bleibt das Transkript für den nächsten Versuch`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const zeilen = fall.anbieter ?? SERVER_ZEILEN;
    await mitServerAufPglite({ ...fall, env: MODELL_UNERREICHBAR }, async ({ srv, el }) => {
      el.setzeAntwort(gespraech("done", zeilen, null));
      await srv.warteBis(t, () => srv.stdout.includes("[summary]"));
      await srv.abschlussAbwarten();
      const zeile = await anrufZeile(srv);
      assert.equal(zeile.status, "completed");
      assert.equal(zeile.summary, null);
      assert.equal(zeile.zeilen, zeilen.length, "ohne gespeicherte Zusammenfassung bleibt das Transkript in Hermes");
      assert.equal(zeile.transcript_closed_at, null, "ohne gespeicherte Zusammenfassung ist das Transkript nicht geschlossen");
      assert.equal(hatBenachrichtigung(await srv.leseSpeicher()), false, "ohne Zusammenfassung gibt es keine Meldung");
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

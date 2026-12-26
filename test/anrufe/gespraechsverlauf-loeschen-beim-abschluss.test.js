import assert from "node:assert/strict";
import { test } from "node:test";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { seedCall, seedState } from "../helpers.js";
import { CONV_ID, isoVor, starteAnbieterAttrappe } from "../_iel-inbound-harness.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";

const HTTP_OK = 200;
const RETENTION_DAYS = 30;
const MARKER = "KANARIENVOGEL-4284-Gespraechsinhalt";
const EIGENE_ZUSAMMENFASSUNG = "Eigene Zusammenfassung von Hermes 4284.";
const MODELL_UNERREICHBAR = { ANTHROPIC_BASE_URL: "http://127.0.0.1:9" };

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

const meldungen = (stand) => stand.notifications.filter((eintrag) => eintrag.callId === ID);
const ZEILEN_UND_SCHLUSS_SQL = `SELECT transcript_closed_at,
  (SELECT count(*)::int FROM transcript_segment s WHERE s.call_id = c.id) AS zeilen FROM call c WHERE c.id = $1`;
const zeilenUndSchluss = async (srv) => (await srv.sql(ZEILEN_UND_SCHLUSS_SQL, [ID])).rows[0];

const GELOESCHT_MIT_ZUSAMMENFASSUNG = [
  ["nur ein Redebeitrag", { zeilenImStore: SERVER_ZEILEN.slice(1, 2), anbieter: SERVER_ZEILEN.slice(1, 2) }],
  ["RETENTION_DAYS 0", { env: { RETENTION_DAYS: "0" } }],
];

for (const [name, fall] of GELOESCHT_MIT_ZUSAMMENFASSUNG) {
  test(`Kriterium 2: ${name} löscht das Transkript beim Abschluss mit der eigenen Zusammenfassung`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const modell = await starteGelingendesZusammenfassungsModell(EIGENE_ZUSAMMENFASSUNG);
    try {
      await mitServerAufPglite({ ...fall, env: { ...fall.env, ANTHROPIC_BASE_URL: modell.url } }, async ({ srv, el }) => {
        el.setzeAntwort(gespraech("done", fall.anbieter ?? SERVER_ZEILEN));
        const stand = await speicherBis(t, srv, hatBenachrichtigung);
        assert.equal(anrufIn(stand).status, "completed");
        assert.deepEqual(anrufIn(stand).transcript, []);
        assert.equal(anrufIn(stand).summary, EIGENE_ZUSAMMENFASSUNG, "fertig ist die eigene Zusammenfassung, nicht die Kurzfassung von ElevenLabs");
        assert.ok(meldungen(stand).every((eintrag) => !String(eintrag.body).includes("Termin vereinbart.")), "keine Meldung trägt die Kurzfassung von ElevenLabs");
      });
    } finally {
      await modell.close();
    }
  });
}

test("Kriterium 2: Zusammenfassung abgeschaltet löscht das Transkript beim Abschluss, ohne die Kurzfassung von ElevenLabs zu melden", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServerAufPglite({ settings: { allowSummaries: false } }, async ({ srv, el }) => {
    el.setzeAntwort(gespraech("done", SERVER_ZEILEN));
    await srv.warteBis(t, async () => (await zeilenUndSchluss(srv)).transcript_closed_at !== null);
    const stand = await srv.leseSpeicher();
    assert.equal(anrufIn(stand).status, "completed");
    assert.deepEqual(anrufIn(stand).transcript, []);
    assert.deepEqual(meldungen(stand), [], "ohne Zusammenfassung gibt es keine Meldung, auch nicht mit der Kurzfassung von ElevenLabs");
  });
});

const GESCHEITERT_BLEIBT = [
  ["drei Redebeiträgen", { zeilenImStore: SERVER_ZEILEN, anbieter: SERVER_ZEILEN }],
  ["nur einem Redebeitrag", { zeilenImStore: SERVER_ZEILEN.slice(1, 2), anbieter: SERVER_ZEILEN.slice(1, 2) }],
];

for (const [name, fall] of GESCHEITERT_BLEIBT) {
  test(`#8555 K4.1: scheitert die Zusammenfassung bei ${name}, bleibt das Transkript für den nächsten Versuch`, { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitServerAufPglite({ ...fall, env: MODELL_UNERREICHBAR }, async ({ srv, el }) => {
      el.setzeAntwort(gespraech("done", fall.anbieter, null));
      await srv.warteBis(t, () => srv.stdout.includes("[summary]"));
      const stand = await srv.leseSpeicher();
      assert.equal(anrufIn(stand).status, "completed");
      assert.equal(anrufIn(stand).summary, null);
      const db = await zeilenUndSchluss(srv);
      assert.equal(db.zeilen, fall.zeilenImStore.length, "das Transkript bleibt, bis eine Zusammenfassung gespeichert ist");
      assert.equal(db.transcript_closed_at, null, "das Transkript ist nicht geschlossen");
      assert.deepEqual(meldungen(stand), [], "ohne gespeicherte Zusammenfassung gibt es keine Meldung");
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

test("Kriterium 2: Status cancelled löscht das Transkript, sobald ElevenLabs das Gespräch abgeschlossen hat, nicht schon beim Abbruch", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServerAufPglite({}, async ({ srv, el }) => {
    el.setzeAntwort(null);
    const antwort = await request("POST", `${srv.localUrl}/api/calls/${ID}/cancel`);
    assert.equal(antwort.status, HTTP_OK);
    const gemeldet = await speicherBis(t, srv, hatBenachrichtigung);
    assert.equal(anrufIn(gemeldet).transcript.length, SERVER_ZEILEN.length, "bis zum Ergebnis bleibt das Transkript für die Auswertung");
    el.setzeAntwort(gespraech("failed", SERVER_ZEILEN));
    const stand = await speicherBis(t, srv, istGeleert);
    assert.equal(anrufIn(stand).status, "cancelled");
  });
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { mcpPost, readToolResult, seedCall, seedState, toolCall } from "../helpers.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { CONV_ID, isoVor, starteAnbieterAttrappe } from "../_iel-inbound-harness.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";

const ZEITGRENZE_MS = 60_000;
const ANRUF = "call_abfrage_test_uhr";
const MCP_TOKEN = "t-abfrage-test-uhr";
const ABGEHOBEN_VOR_S = 5;
const MAX_DAUER_S = 3600;
const VORSPRUNG_VOR_DER_DATENBANK_MS = 600_000;
const DATENBANK_UHR_SQL = "SELECT floor(extract(epoch FROM now()) * 1000)::float8 AS ms";
const NAECHSTE_ABFRAGE_SQL = `SELECT (extract(epoch FROM faellig_um) * 1000)::float8 AS ms
  FROM anruf_frist WHERE call_id = $1 AND art = 'abfrage'`;

const ZEILEN = [
  { role: "agent", message: "Guten Tag, hier spricht ein KI-Assistent." },
  { role: "user", message: "Ja, bitte?" },
  { role: "agent", message: "Ich möchte einen Termin vereinbaren." },
];
const NEUE_ZEILE = { role: "agent", text: ZEILEN[2].message };

const laufendesGespraech = (zeilen) => ({
  conversation_id: CONV_ID,
  status: "in-progress",
  transcript: zeilen,
  analysis: null,
  metadata: { call_duration_secs: 0, phone_call: { direction: "outbound", call_id: "sip_abfrage_test_uhr" } },
});

const laufenderAnruf = () =>
  seedCall({
    id: ANRUF,
    provider: "telnyx",
    twilioSid: `v3:${ANRUF}`,
    maxDurationS: MAX_DAUER_S,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt: isoVor(ABGEHOBEN_VOR_S),
    startedAt: isoVor(ABGEHOBEN_VOR_S),
    elevenlabsConversationId: CONV_ID,
    transcript: [],
  });

async function letzteZeilen(srv) {
  const antwort = await mcpPost(`${srv.localUrl}/mcp`, MCP_TOKEN, toolCall("get_call_status", { call_id: ANRUF, language: "de" }));
  const ergebnis = await readToolResult(antwort);
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  return ergebnis.structuredContent.last_transcript_lines;
}

async function zeilenSobald(t, { srv, el, anzahl, sonst }) {
  let zeilen;
  return warteAuf(
    () => `${sonst}; ElevenLabs wurde ${el.gets().length}-mal gefragt, get_call_status zeigt ${JSON.stringify(zeilen)}`,
    (signal) =>
      srv.warteBis(
        { signal },
        async () => {
          zeilen = await letzteZeilen(srv);
          return zeilen.length >= anzahl && zeilen;
        },
        [el.ereignisse],
      ),
    t.signal,
  );
}

async function naechsteAbfrageMs(srv) {
  const { rows } = await srv.sql(NAECHSTE_ABFRAGE_SQL, [ANRUF]);
  return rows[0].ms;
}

async function nachErsterAbfrage(t, { abstandMs, taktMs }, weiter) {
  const el = await starteAnbieterAttrappe();
  t.after(() => el.close());
  el.setzeAntwort(laufendesGespraech(ZEILEN.slice(0, 2)));
  const srv = await starteHermesAufTestdatenbank({
    env: {
      MCP_AUTH: "token",
      MCP_AUTH_TOKEN: MCP_TOKEN,
      ELEVENLABS_API_BASE: el.url,
      ELEVENLABS_API_KEY: "test-key",
      ELEVENLABS_RESULT_POLL_MS: String(abstandMs),
      FRISTEN_TAKT_MS: String(taktMs),
    },
    seed: seedState({ calls: [laufenderAnruf()] }),
  });
  t.after(() => srv.stop());

  const { rows } = await srv.sql(DATENBANK_UHR_SQL);
  const jetztMs = rows[0].ms + VORSPRUNG_VOR_DER_DATENBANK_MS;
  await uhrAnhalten(srv);
  await srv.uhr.stellen(new Date(jetztMs).toISOString());
  await setzeFrist(srv.sql, { callId: ANRUF, art: "abfrage", inZeit: "-1 second" });
  await zeilenSobald(t, { srv, el, anzahl: 2, sonst: "Vorbedingung: die erste Abfrage bringt die ersten zwei Zeilen" });
  await srv.warteBis(t, async () => (await naechsteAbfrageMs(srv)) === jetztMs + abstandMs);

  el.setzeAntwort(laufendesGespraech(ZEILEN));
  await weiter({ srv, el });
}

test(
  "Läuft das Gespräch noch, fragt Hermes ElevenLabs nach dem Abfrageabstand wieder, gemessen an der Uhr von Hermes, und die neue Zeile erscheint in get_call_status",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    nachErsterAbfrage(t, { abstandMs: 60_000, taktMs: 50 }, async ({ srv, el }) => {
      await uhrVorstellen(srv, 61_000);
      const zeilen = await zeilenSobald(t, {
        srv,
        el,
        anzahl: 3,
        sonst: "die Uhr von Hermes steht 61 s weiter, der Abfrageabstand ist 60 s, also muss die nächste Abfrage kommen",
      });
      assert.deepEqual(zeilen.at(-1), NEUE_ZEILE);
    }),
);

test(
  "Ist die nächste Abfrage fällig, fragt Hermes beim nächsten Takt, auch wenn seit der vorigen Abfrage weniger als ein Takt vergangen ist",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    nachErsterAbfrage(t, { abstandMs: 1_000, taktMs: 2_000 }, async ({ srv, el }) => {
      await uhrVorstellen(srv, 1_500);
      const zeilen = await zeilenSobald(t, {
        srv,
        el,
        anzahl: 3,
        sonst: "die Uhr von Hermes steht 1,5 s weiter, der Abfrageabstand ist 1 s, also darf der nächste Takt (2 s) nicht ausfallen",
      });
      assert.deepEqual(zeilen.at(-1), NEUE_ZEILE);
    }),
);

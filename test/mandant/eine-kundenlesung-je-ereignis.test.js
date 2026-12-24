import { test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { DOMESTIC_TEST_NUMBER, EL_INBOUND_ACCESS_BOOT_ENV, seedCall, seedState } from "../helpers.js";
import { makeJsonMessage, text } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { initInhaltFuer, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { elInboundInitSpawnEnv, initBindungsKoerper, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";

const TENANT = BOOTSTRAP_TENANT_ID;
const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const AGENT_ID = "agent_eine_lesung";
const KUNDE_LESEN = /FROM tenant t\s/;
const WARTENDER_ANRUF = "call_eine_lesung_ein";
const BINDUNG = "8".padStart(32, "0");

const STAMMDATEN = [
  {
    text: "UPDATE tenant SET owner_name = $2, first_name = $3, timezone = $4 WHERE id = $1",
    werte: [TENANT, "Jonas Beispiel", "Jonas", "America/New_York"],
  },
];

async function mitHermes({ env, seed }, lauf) {
  const srv = await starteHermesAufPglite({ env, seed, vorStart: STAMMDATEN });
  try {
    await srv.leseSpeicher();
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

async function kundenlesungenWaehrend(srv, ereignis) {
  const kennung = await srv.anfragen.zaehlen(KUNDE_LESEN, TENANT);
  await ereignis();
  return srv.anfragen.gezaehlt(kennung);
}

test("ein eingehender Init-Webhook liest den Kunden genau einmal aus der Datenbank", { timeout: ZEITGRENZE_MS }, async () => {
  await mitHermes(
    { env: elInboundInitSpawnEnv(AGENT_ID), seed: spawnSeedWartenderElCall({ callId: WARTENDER_ANRUF, bindungsToken: BINDUNG, answeredVorS: 1 }) },
    async (srv) => {
      const lesungen = await kundenlesungenWaehrend(srv, async () => {
        const antwort = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
          body: JSON.stringify(initBindungsKoerper({ bindung: BINDUNG, agentId: AGENT_ID, conversationId: "conv_eine_lesung" })),
        });
        const text = await antwort.text();
        assert.equal(antwort.status, HTTP_OK, `der eingehende Anruf muss angenommen werden: ${text}`);
        assert.ok(text.includes("Jonas"), `Gegenprobe: die Antwort traegt den gelesenen Namen: ${text}`);
      });

      assert.equal(lesungen, 1, "je Lesung laeuft eine eigene Frist; mehrere Lesungen nacheinander verzoegern den Init und koennen sich widersprechen");
    },
  );
});

test("ein ausgehender Init-Webhook liest den Kunden genau einmal aus der Datenbank", { timeout: ZEITGRENZE_MS }, async () => {
  await mitHermes(
    {
      env: { ALLOWED_COUNTRY_CODES: "+49", ELEVENLABS_OUTBOUND_ENABLED: "true", ...vorspannMandantenUmgebung([TENANT]) },
      seed: seedState({ tenants: [{ id: TENANT, status: "active", ownerName: "Jonas Beispiel", firstName: "Jonas" }] }),
    },
    async (srv) => {
      const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: "+4915112340096", objective: "Termin vereinbaren", opening_sentence: "Es geht um einen Termin." }),
      });
      const body = await antwort.json();
      assert.equal(antwort.status, HTTP_OK, JSON.stringify(body));

      const lesungen = await kundenlesungenWaehrend(srv, async () => {
        const { dynamic_variables: variablen } = await initInhaltFuer(srv, { callId: body.callId });
        assert.ok(String(variablen.owner_name).includes("Jonas"), `Gegenprobe: der Agent kennt den gelesenen Namen: ${variablen.owner_name}`);
      });

      assert.equal(lesungen, 1, "je Lesung laeuft eine eigene Frist; mehrere Lesungen nacheinander verzoegern den Init und koennen sich widersprechen");
    },
  );
});

const ANGENOMMEN = "2026-01-01T00:00:00.000Z";
const BEENDET = "2026-01-01T00:05:00.000Z";
const BEENDETER_ANRUF = "anrufende_eine_lesung";
const AUFBEWAHRUNG = Object.freeze({ RETENTION_DAYS: "3650" });

const beendeterEingang = (summary) =>
  seedCall({
    id: BEENDETER_ANRUF,
    direction: "inbound",
    from: "+4915112345678",
    to: DOMESTIC_TEST_NUMBER.e164,
    status: "completed",
    answeredAt: ANGENOMMEN,
    endedAt: BEENDET,
    summary,
    transcript: [
      { role: "caller", text: "Guten Tag, ich moechte gerne einen Termin vereinbaren.", at: ANGENOMMEN },
      { role: "caller", text: "Am Donnerstag um zehn Uhr waere mir recht.", at: ANGENOMMEN },
    ],
  });

const beendeterAnrufImSpeicher = async (srv) => (await srv.leseSpeicher()).calls.find((call) => call.id === BEENDETER_ANRUF);

async function kundenlesungenBeimAnrufEnde(srv) {
  await srv.sql("UPDATE settings SET allow_summaries = true WHERE tenant_id = $1", [TENANT]);
  const lesungen = await kundenlesungenWaehrend(srv, async () => {
    const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${BEENDETER_ANRUF}`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: "completed" }),
    });
    assert.equal(antwort.status, HTTP_OK);
    const signal = () => ({ signal: AbortSignal.timeout(ZEITGRENZE_MS) });
    await srv.warteBis(signal(), async () => (await srv.leseSpeicher()).notifications.some((n) => n.callId === BEENDETER_ANRUF));
    await srv.warteBis(signal(), async () => (await beendeterAnrufImSpeicher(srv))?.inboxEntryAt);
  });
  const nachher = await beendeterAnrufImSpeicher(srv);
  assert.ok(nachher.summary, "Gegenprobe: die Zusammenfassung ist gespeichert");
  assert.deepEqual(nachher.transcript, [], "Gegenprobe: mit gespeicherter Zusammenfassung ist das Transkript geloescht");
  return lesungen;
}

const WEITERE_LESUNG = "jede weitere Lesung kann anders ausfallen (etwa im Rueckfall) und der Zusammenfassung oder dem Posteingang widersprechen";

test("das Ende eines Anrufs mit fertiger Zusammenfassung liest den Kunden genau einmal, damit Aufbewahrung des Transkripts und Posteingang derselben Entscheidung folgen", { timeout: ZEITGRENZE_MS }, async () => {
  await mitHermes({ env: AUFBEWAHRUNG, seed: seedState({ calls: [beendeterEingang("Termin am Donnerstag.")] }) }, async (srv) => {
    assert.equal(await kundenlesungenBeimAnrufEnde(srv), 1, WEITERE_LESUNG);
  });
});

test("das Ende eines Anrufs, dessen Zusammenfassung erst das Sprachmodell schreibt, liest den Kunden genau einmal fuer Zusammenfassung, Aufbewahrung und Posteingang", { timeout: ZEITGRENZE_MS }, async () => {
  const modell = await starteAnbieterServer(({ res }) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(makeJsonMessage("msg_eine_lesung")([text(JSON.stringify({ summary: "Termin am Donnerstag.", actionItems: [] }))])));
  });
  try {
    await mitHermes(
      { env: { ...AUFBEWAHRUNG, ANTHROPIC_BASE_URL: modell.url, ANTHROPIC_API_KEY: "test-eine-lesung-key" }, seed: seedState({ calls: [beendeterEingang(null)] }) },
      async (srv) => {
        assert.equal(await kundenlesungenBeimAnrufEnde(srv), 1, WEITERE_LESUNG);
        assert.ok((await beendeterAnrufImSpeicher(srv)).summary, "Gegenprobe: das Sprachmodell hat die Zusammenfassung geschrieben");
      },
    );
  } finally {
    await modell.close();
  }
});

const AUSGEHENDER_ANRUF = "anrufende_eine_lesung_aus";
const AUSGEHENDES_GESPRAECH = "conv_eine_lesung_aus";

const ausgehendesGespraech = () => ({
  conversation_id: AUSGEHENDES_GESPRAECH,
  status: "done",
  transcript: [
    { role: "agent", message: "Guten Tag, ich rufe wegen eines Termins an." },
    { role: "user", message: "Donnerstag um zehn Uhr passt mir gut." },
  ],
  analysis: { call_successful: "success", transcript_summary: "Termin vereinbart." },
  metadata: { call_duration_secs: 30, phone_call: { direction: "outbound", call_id: "otb_eine_lesung" } },
});

test("das Ende eines ausgehenden ElevenLabs-Anrufs liest den Kunden genau einmal fuer Auftragsurteil, Zusammenfassung und Aufbewahrung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const modell = await starteAnbieterServer(({ res }) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(makeJsonMessage("msg_eine_lesung_aus")([text(JSON.stringify({ summary: "Termin am Donnerstag.", actionItems: [], objective_achieved: true }))])));
  });
  const elevenLabs = await starteAnbieterServer(({ res }) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(ausgehendesGespraech()));
  });
  try {
    await mitHermes(
      {
        env: {
          ...AUFBEWAHRUNG,
          ANTHROPIC_BASE_URL: modell.url,
          ANTHROPIC_API_KEY: "test-eine-lesung-key",
          ELEVENLABS_API_BASE: elevenLabs.url,
          ELEVENLABS_API_KEY: "test-eine-lesung-el-key",
          ELEVENLABS_RESULT_POLL_MS: "100",
          FRISTEN_TAKT_MS: "40",
        },
        seed: seedState({
          calls: [
            seedCall({
              id: AUSGEHENDER_ANRUF,
              costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
              goal: "Termin vereinbaren",
              elevenlabsConversationId: AUSGEHENDES_GESPRAECH,
            }),
          ],
        }),
      },
      async (srv) => {
        await srv.sql("UPDATE settings SET allow_summaries = true WHERE tenant_id = $1", [TENANT]);
        const anrufImSpeicher = async () => (await srv.leseSpeicher()).calls.find((call) => call.id === AUSGEHENDER_ANRUF);
        const lesungen = await kundenlesungenWaehrend(srv, async () => {
          await srv.sql("UPDATE call SET answered_at = now(), frist_abfrage_at = now() WHERE id = $1", [AUSGEHENDER_ANRUF]);
          await srv.warteBis(t, async () => {
            const stand = await srv.leseSpeicher();
            const anruf = stand.calls.find((call) => call.id === AUSGEHENDER_ANRUF);
            return anruf?.billedAt && stand.notifications.some((n) => n.callId === AUSGEHENDER_ANRUF);
          });
        });
        const nachher = await anrufImSpeicher();
        assert.equal(nachher.status, "completed", `Gegenprobe: der Anruf ist abgeschlossen (${nachher.failureReason})`);
        assert.equal(nachher.summary, "Termin am Donnerstag.", "Gegenprobe: das Sprachmodell hat die Zusammenfassung fuer das Auftragsurteil geschrieben");
        assert.deepEqual(nachher.transcript, [], "Gegenprobe: mit gespeicherter Zusammenfassung ist das Transkript geloescht");
        assert.equal(lesungen, 1, "liest das Auftragsurteil den Kunden getrennt vom Abschluss, kann die zweite Lesung im Rueckfall der geschriebenen Zusammenfassung widersprechen");
      },
    );
  } finally {
    await modell.close();
    await elevenLabs.close();
  }
});

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { DOMESTIC_TEST_NUMBER, EL_INBOUND_ACCESS_BOOT_ENV, seedCall, seedState, seedLaufenderAnruf } from "../helpers.js";
import { makeJsonMessage, text } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { initInhaltFuer, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { elInboundInitSpawnEnv, initBindungsKoerper, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const TENANT = BOOTSTRAP_TENANT_ID;
const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const AGENT_ID = "agent_eine_lesung";
const ZEITZONE = "America/New_York";
const JEDE_WEITERE_LESUNG_SCHEITERT = Object.freeze({ tabelle: "settings", bei: "lesen", wenn: `gelesen.tenant_id = '${TENANT}'`, abMal: 2 });
const WARTENDER_ANRUF = "call_eine_lesung_ein";
const BINDUNG = "8".padStart(32, "0");

const STAMMDATEN = [
  {
    text: "UPDATE tenant SET owner_name = $2, first_name = $3, timezone = $4 WHERE id = $1",
    werte: [TENANT, "Jonas Beispiel", "Jonas", ZEITZONE],
  },
];

async function starteHermes({ env, seed }) {
  const srv = await starteHermesAufTestdatenbank({ env, seed, vorStart: STAMMDATEN });
  await srv.leseSpeicher();
  return srv;
}

const kundeIm = ({ dynamic_variables: variablen }) => ({ name: variablen.owner_name, zeitzone: variablen.owner_timezone });

function kenntDenKunden(inhalt) {
  const { name, zeitzone } = kundeIm(inhalt);
  assert.ok(String(name).includes("Jonas"), `der Agent kennt den Namen des Kunden, bekam: ${name}`);
  assert.equal(zeitzone, ZEITZONE, "der Agent rechnet in der Zeitzone des Kunden");
}

test("Eingehender Init-Webhook: Auch wenn jede weitere Lesung des Kunden scheitert, kennt der Agent Namen und Zeitzone", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermes({ env: elInboundInitSpawnEnv(AGENT_ID), seed: spawnSeedWartenderElCall({ callId: WARTENDER_ANRUF, bindungsToken: BINDUNG, answeredVorS: 1 }) });
  t.after(() => srv.stop());
  const stoerung = await stoereDatenbank(t, srv.sql, JEDE_WEITERE_LESUNG_SCHEITERT);

  const antwort = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify(initBindungsKoerper({ bindung: BINDUNG, agentId: AGENT_ID, conversationId: "conv_eine_lesung" })),
  });
  const inhalt = await antwort.text();
  await stoerung.zurueckziehen();

  assert.equal(antwort.status, HTTP_OK, `der eingehende Anruf muss angenommen werden: ${inhalt}`);
  kenntDenKunden(JSON.parse(inhalt));
});

test("Ausgehender Init-Webhook: Auch wenn jede weitere Lesung des Kunden scheitert, kennt der Agent Namen und Zeitzone", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermes({
    env: { ALLOWED_COUNTRY_CODES: "+49", ELEVENLABS_OUTBOUND_ENABLED: "true", ...vorspannMandantenUmgebung([TENANT]) },
    seed: seedState({ tenants: [{ id: TENANT, status: "active", ownerName: "Jonas Beispiel", firstName: "Jonas" }] }),
  });
  t.after(() => srv.stop());
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: "+4915112340096", objective: "Termin vereinbaren", opening_sentence: "Es geht um einen Termin." }),
  });
  const body = await antwort.json();
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(body));
  const stoerung = await stoereDatenbank(t, srv.sql, JEDE_WEITERE_LESUNG_SCHEITERT);

  const inhalt = await initInhaltFuer(srv, { callId: body.callId });
  await stoerung.zurueckziehen();

  kenntDenKunden(inhalt);
});

const ANGENOMMEN = "2026-01-01T00:00:00.000Z";
const AUFBEWAHRUNG = Object.freeze({ RETENTION_DAYS: "3650" });
const ZUSAMMENFASSUNG = "Termin am Donnerstag.";
const ANRUF_FERTIG_SQL = "SELECT billed_at IS NOT NULL AND transcript_closed_at IS NOT NULL AS fertig FROM call WHERE id = $1";
const ERGEBNIS_SQL = `SELECT status, summary, inbox_entry_at IS NOT NULL AS im_posteingang,
    (SELECT count(*)::int FROM transcript_segment WHERE call_id = call.id) AS transkriptzeilen
  FROM call WHERE id = $1`;

async function starteModell(antwort) {
  return starteAnbieterServer(({ res }) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(makeJsonMessage("msg_eine_lesung")([text(JSON.stringify(antwort))])));
  });
}

const zusammenfassungenErlauben = (srv) => srv.sql("UPDATE settings SET allow_summaries = true WHERE tenant_id = $1", [TENANT]);

async function bisFertig(t, srv, callId) {
  await srv.warteBis(t, async () => {
    const { rows: [{ fertig }] } = await srv.sql(ANRUF_FERTIG_SQL, [callId]);
    return fertig;
  });
  await srv.hintergrund.abwarten();
}

const ergebnisVon = async (srv, callId) => ({ ...(await srv.sql(ERGEBNIS_SQL, [callId])).rows[0] });

describe("Ende eines eingehenden Anrufs", () => {
  const ENDE_MIT_ZUSAMMENFASSUNG = [
    { fall: "mit vorlaeufiger Kurzfassung von ElevenLabs, die nicht als fertig gilt,", id: "anrufende_vorlaeufig", vorlaeufig: "Kurzfassung: Termin am Donnerstag." },
    { fall: "ohne gespeicherte Zusammenfassung", id: "anrufende_ohne", vorlaeufig: null },
  ];
  let srv, modell, gespraeche;

  const laufenderEingang = ({ id, vorlaeufig }) =>
    mitGespraech(seedLaufenderAnruf({
      id,
      direction: "inbound",
      from: "+4915112345678",
      to: DOMESTIC_TEST_NUMBER.e164,
      summary: vorlaeufig,
      transcript: [
        { role: "caller", text: "Guten Tag, ich moechte gerne einen Termin vereinbaren.", at: ANGENOMMEN },
        { role: "caller", text: "Am Donnerstag um zehn Uhr waere mir recht.", at: ANGENOMMEN },
      ],
    }));

  before(async () => {
    modell = await starteModell({ summary: ZUSAMMENFASSUNG, actionItems: [] });
    const calls = ENDE_MIT_ZUSAMMENFASSUNG.map(laufenderEingang);
    gespraeche = await starteFertigeGespraeche(calls);
    srv = await starteHermes({
      env: { ...AUFBEWAHRUNG, ...gespraeche.env, ANTHROPIC_BASE_URL: modell.url, ANTHROPIC_API_KEY: "test-eine-lesung-key" },
      seed: seedState({ calls }),
    });
    await zusammenfassungenErlauben(srv);
  });
  after(async () => {
    await srv?.stop();
    await modell?.close();
    await gespraeche?.close();
  });

  for (const { fall, id } of ENDE_MIT_ZUSAMMENFASSUNG) {
    test(`Endet ein Anruf ${fall} und scheitert jede weitere Lesung des Kunden, passen Zusammenfassung, geloeschtes Transkript und Posteingang trotzdem zusammen`, { timeout: ZEITGRENZE_MS }, async (t) => {
      const stoerung = await stoereDatenbank(t, srv.sql, JEDE_WEITERE_LESUNG_SCHEITERT);

      const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${id}`, { method: "POST", body: new URLSearchParams({ CallStatus: "completed" }) });
      assert.equal(antwort.status, HTTP_OK);
      await bisFertig(t, srv, id);
      await stoerung.zurueckziehen();

      assert.deepEqual(await ergebnisVon(srv, id), { status: "completed", summary: ZUSAMMENFASSUNG, im_posteingang: true, transkriptzeilen: 0 });
    });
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

test("Endet ein ausgehender ElevenLabs-Anruf und scheitert jede weitere Lesung des Kunden, passen Auftragsurteil, Zusammenfassung und geloeschtes Transkript trotzdem zusammen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const modell = await starteModell({ summary: ZUSAMMENFASSUNG, actionItems: [], objective_achieved: true });
  t.after(() => modell.close());
  const elevenLabs = await starteAnbieterServer(({ res }) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(ausgehendesGespraech()));
  });
  t.after(() => elevenLabs.close());
  const srv = await starteHermes({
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
  });
  t.after(() => srv.stop());
  await zusammenfassungenErlauben(srv);
  const stoerung = await stoereDatenbank(t, srv.sql, JEDE_WEITERE_LESUNG_SCHEITERT);

  await srv.sql("UPDATE call SET answered_at = now() WHERE id = $1", [AUSGEHENDER_ANRUF]);
  await setzeFrist(srv.sql, { callId: AUSGEHENDER_ANRUF, art: "abfrage", inZeit: "0 seconds" });
  await bisFertig(t, srv, AUSGEHENDER_ANRUF);
  await stoerung.zurueckziehen();

  const { status, summary, transkriptzeilen } = await ergebnisVon(srv, AUSGEHENDER_ANRUF);
  assert.deepEqual({ status, summary, transkriptzeilen }, { status: "completed", summary: ZUSAMMENFASSUNG, transkriptzeilen: 0 });
  const { rows: meldungen } = await srv.sql("SELECT 1 FROM notification WHERE call_id = $1", [AUSGEHENDER_ANRUF]);
  assert.equal(meldungen.length, 1, "der Kunde bekommt eine Benachrichtigung ueber das Ergebnis");
});

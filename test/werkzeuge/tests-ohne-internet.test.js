import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import {
  startServer,
  startServerExpectExit,
  placeCall,
  anthropicAttrappe,
  OWNER_TEST_FIRST_NAME,
  OWNER_TEST_LAST_NAME,
  OWNER_TEST_REGISTRIERUNG,
  TELNYX_TEST_OWNER_NUMBER,
} from "../helpers.js";
import { echteDatenbank, mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { beobachterUmgebung, pruefeNurLokal } from "../gemeinsam/netz-beobachtung.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const EL_ERGEBNISABRUF = "/v1/convai/conversations/conv_ohne_internet";

const EL_ANRUFWEG = Object.freeze({
  FAKE_ORIGINATE_ELEVENLABS: "true",
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_AGENT_ID: "agent_x",
  ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phone_x",
  ELEVENLABS_API_KEY: "key_x",
  FRISTEN_TAKT_MS: "40",
});

const VORAB_BRIEFING_AN = Object.freeze({
  PRECALL_BRIEFING_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
});

const LAUFENDER_EL_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164,
  to_e164, goal, language, started_at, answered_at, max_duration_s, provider,
  elevenlabs_conversation_id)
  VALUES ('call_ohne_internet', $1, 'tok_ohne_internet', 'outbound', 'active',
  (SELECT e164 FROM number WHERE tenant_id = $1), '+4915112345678', 'Testziel', 'de',
  now()::text, now()::text, 600, 'telnyx', 'conv_ohne_internet')`;
const INHABER_SQL = "UPDATE tenant SET owner_name = $2, first_name = $3 WHERE id = $1";
const REGISTRIERUNG_SQL = "UPDATE number SET provider_agent_phone_number_id = $2 WHERE tenant_id = $1";
const AUSGABE_TOKENS_SQL = "SELECT output_tokens FROM usage WHERE tenant_id = $1";

async function datenbankMitLaufendemElAnruf(t) {
  const db = await echteDatenbank(t);
  if (!db) return null;
  const inhaberNummer = { BOOTSTRAP_E164: TELNYX_TEST_OWNER_NUMBER.e164, BOOTSTRAP_PROVIDER: TELNYX_TEST_OWNER_NUMBER.provider };
  await (await startServer({ env: pgStartUmgebung(db.adresse, inhaberNummer) })).stop();
  await mitVerbindung(db.adresse, async (verbindung) => {
    const inhaber = `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`;
    await verbindung.query(INHABER_SQL, [BOOTSTRAP_TENANT_ID, inhaber, OWNER_TEST_FIRST_NAME]);
    await verbindung.query(REGISTRIERUNG_SQL, [BOOTSTRAP_TENANT_ID, OWNER_TEST_REGISTRIERUNG]);
    await verbindung.query(LAUFENDER_EL_ANRUF_SQL, [BOOTSTRAP_TENANT_ID]);
    await setzeFrist((text, werte) => verbindung.query(text, werte), { callId: "call_ohne_internet", art: "abfrage", inZeit: "0 seconds" });
  });
  return db;
}

async function gebuchteAusgabeTokens(db) {
  const { rows } = await mitVerbindung(db.adresse, (verbindung) =>
    verbindung.query(AUSGABE_TOKENS_SQL, [BOOTSTRAP_TENANT_ID]),
  );
  return Number(rows[0]?.output_tokens ?? 0);
}

function protokollWache(t, ordner) {
  const ereignisse = new EventEmitter();
  const wache = fs.watch(ordner, () => ereignisse.emit("aenderung", "protokoll"));
  t.after(() => wache.close());
  return ereignisse;
}

function abrufVersucht(eintraege) {
  return eintraege.some((eintrag) => eintrag.art === "abruf" && eintrag.ziel.endsWith(EL_ERGEBNISABRUF));
}

test("Testserver aus startServer spricht beim Anruf ueber ElevenLabs nur Ziele auf diesem Rechner an", { timeout: ZEITGRENZE_MS }, async (t) => {
  const db = await datenbankMitLaufendemElAnruf(t);
  if (!db) return;
  const beobachter = beobachterUmgebung();
  const wache = protokollWache(t, beobachter.ordner);
  const anfragenVorher = anthropicAttrappe.anfragen();
  const srv = await startServer({
    env: pgStartUmgebung(db.adresse, { ...EL_ANRUFWEG, ...VORAB_BRIEFING_AN, ...beobachter.env }),
  });
  try {
    const res = await placeCall(srv);
    assert.equal(res.status, HTTP_OK);
    await warteBis(t, { quellen: [wache], kind: srv.child, ausgabe: () => srv.stdout }, () => abrufVersucht(beobachter.eintraege()));
  } finally {
    await srv.stop();
  }
  const eintraege = beobachter.eintraege();
  await t.test("auch der Ergebnisabruf bei ElevenLabs geht nur an diesen Rechner", () => {
    assert.ok(abrufVersucht(eintraege), "Ergebnisabruf bei ElevenLabs nicht versucht");
    pruefeNurLokal(eintraege);
  });
  await t.test("das Sprachmodell wird beim Nachbau angefragt", () => {
    assert.ok(anthropicAttrappe.anfragen() > anfragenVorher, "der Nachbau von Anthropic bekam keine Anfrage");
  });
  await t.test("eine vom Anbieter abgelehnte Anfrage bucht dem Kunden keine Ausgabe-Tokens", async () => {
    assert.equal(await gebuchteAusgabeTokens(db), 0);
  });
});

test("Testserver aus startServerExpectExit liest keine .env und spricht nur Ziele auf diesem Rechner an", async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const beobachter = beobachterUmgebung();
  const { code } = await startServerExpectExit({
    env: pgStartUmgebung(db.adresse, { LLM_PROVIDER: "unbekannt", ...beobachter.env }),
  });
  assert.notEqual(code, 0);
  pruefeNurLokal(beobachter.eintraege());
});

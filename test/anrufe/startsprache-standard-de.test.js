import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { TELNYX_TEST_OWNER_NUMBER, TELNYX_TEST_PEER_NUMBER, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { stdioSnapshot } from "../mcp-draht-pfade.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { initInhaltFuer } from "../gemeinsam/vorspann-fahrzeug.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const HTTP_OK = 200;
const OBJECTIVE = "Termin vereinbaren (5986-H3)";

const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "150",
});

const GESPEICHERTE_SPRACHE = "fr";
const EINSTELLUNG_SPRACHE_SQL = "UPDATE settings SET language = $2 WHERE tenant_id = $1 RETURNING tenant_id";

const seedMandant = () => seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }] });

async function starteMitGespeichertemFr() {
  const srv = await starteHermesAufPglite({
    env: { ...VORSPANN_ENV },
    seed: seedMandant(),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  try {
    const { rows } = await srv.sql(EINSTELLUNG_SPRACHE_SQL, [BOOTSTRAP_TENANT_ID, GESPEICHERTE_SPRACHE]);
    if (rows.length !== 1) throw new Error(`Testaufbau: Einstellungen von ${BOOTSTRAP_TENANT_ID} fehlen, Sprache fr nicht gesetzt`);
    return await srv.neustart();
  } catch (fehler) {
    await srv.stop();
    throw fehler;
  }
}

async function mitServer(run) {
  const srv = await starteMitGespeichertemFr();
  try {
    return await run(srv);
  } finally {
    await srv.stop();
  }
}

const anrufen = (srv, extra) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: TELNYX_TEST_PEER_NUMBER, objective: OBJECTIVE, opening_sentence: satzAusAuftrag(OBJECTIVE, extra?.language), ...extra }),
  });

async function startsprache(srv, extra) {
  const res = await anrufen(srv, extra);
  const antwort = await res.text();
  assert.equal(res.status, HTTP_OK, antwort);
  const inhalt = await initInhaltFuer(srv, { callId: JSON.parse(antwort).callId });
  return inhalt.conversation_config_override.agent.language;
}

test("5986-H3: Anruf ohne language startet auf en, auch wenn die Einstellung fr gespeichert hat", async () => {
  await mitServer(async (srv) => {
    assert.equal(await startsprache(srv, {}), "en", "ohne language startet der Anruf auf Englisch");
  });
});

test("5986-H3: Anruf mit language fr startet auf fr", async () => {
  await mitServer(async (srv) => {
    assert.equal(await startsprache(srv, { language: "fr" }), "fr");
  });
});

test("5986-H3: Anruf mit language en startet auf en", async () => {
  await mitServer(async (srv) => {
    assert.equal(await startsprache(srv, { language: "en" }), "en");
  });
});

test("5986-H3: place_call beschreibt language als Pflicht ohne Standard de, mit Sprachwechsel im Gespraech", async () => {
  const { tools } = await stdioSnapshot({});
  const { properties, required } = tools.find((werkzeug) => werkzeug.name === "place_call").inputSchema;
  const beschreibung = properties.language.description;
  assert.ok(required.includes("language"), `language muss Pflicht sein: ${JSON.stringify(required)}`);
  assert.doesNotMatch(beschreibung, /default de/);
  assert.match(beschreibung, /may switch during the call/);
});

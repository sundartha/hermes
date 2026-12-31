import { test } from "node:test";
import assert from "node:assert/strict";

import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  postTelnyxIncoming,
  seedCall,
  seedWithTelnyxNumber,
} from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const PUBLIC_URL = "https://agent.test";
const EL_STILLE_PFAD = "/brand/hermes-stille.wav";
const LAUT_URL = `${PUBLIC_URL}/brand/hermes-begruessungslaut.wav`;
const HTTP_OK = 200;
const EL_AN_ENV = Object.freeze({
  ELEVENLABS_INBOUND_ENABLED: "true",
  ELEVENLABS_INBOUND_TENANT_IDS: seedCall().tenantId,
  ...EL_INBOUND_ACCESS_BOOT_ENV,
});
const LAUT_AUS = Object.freeze({ ELEVENLABS_INBOUND_BEGRUESSUNGSLAUT_ENABLED: "false" });

async function mitServer({ env, seed }, run) {
  const srv = await starteHermesAufTestdatenbank({ env, seed });
  try {
    return await run(srv);
  } finally {
    await srv.stop();
  }
}

async function eingehendeUebergabeXml(env) {
  return mitServer({ env, seed: seedWithTelnyxNumber() }, async (srv) => {
    const antwort = await postTelnyxIncoming(srv, { callSid: "CA3266a4" });
    assert.equal(antwort.status, HTTP_OK);
    return antwort.text();
  });
}

const dialOeffnungVon = (xml) => xml.match(/<Dial[^>]*>/)?.[0] ?? "";

test("Kommt ein Anruf herein, hört der Anrufer beim Verbinden den Begrüßungslaut und keine Stille", async () => {
  const xml = await eingehendeUebergabeXml(EL_AN_ENV);
  assert.ok(dialOeffnungVon(xml).includes(` audioUrl="${LAUT_URL}"`), xml);
  assert.ok(!xml.includes(EL_STILLE_PFAD), xml);
});

test("Ist der Begrüßungslaut ausgeschaltet, wird der Anrufer ohne eigenen Ton verbunden", async () => {
  const xml = await eingehendeUebergabeXml({ ...EL_AN_ENV, ...LAUT_AUS });
  assert.ok(xml.includes("<Dial"), xml);
  assert.ok(!xml.includes("audioUrl"), xml);
});

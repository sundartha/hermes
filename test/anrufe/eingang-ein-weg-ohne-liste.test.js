import assert from "node:assert/strict";
import { before, test } from "node:test";

import { inboundPfadEntscheidung } from "../../src/begriffe/inbound-path-decision.ts";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  TELNYX_TEST_TENANT_NUMBER,
  postTelnyxIncoming,
  seedWithTelnyxNumber,
} from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { MEHRERE_MANDANTEN_ENV, nummerAnKundenOhneRestminuten } from "../helpers/kunde-ohne-restminuten.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const ZUGANG_MIN = 32;
const NUMMER_OHNE_RESTMINUTEN = "+4930999000222";
const UNBEKANNTE_NUMMER = "+4930999000111";

const ZUGANG_LUECKEN = [
  { name: "SIP-Benutzer leer", abweichung: { sipUser: "" } },
  { name: "SIP-Passwort zu kurz", abweichung: { sipPassword: "p".repeat(ZUGANG_MIN - 1) } },
  { name: "Init-Webhook-Token zu kurz", abweichung: { initWebhookToken: "t".repeat(ZUGANG_MIN - 1) } },
];

const VOLLER_ZUGANG = Object.freeze({
  sipUser: "u",
  sipPassword: "p".repeat(ZUGANG_MIN),
  initWebhookToken: "t".repeat(ZUGANG_MIN),
});

const weiche = (inbound) =>
  inboundPfadEntscheidung({ config: { voice: { elevenLabsInbound: inbound } }, tenantId: "t_ohne_liste" });

test("Weiche: vollstaendiger Zugang ohne Liste -> elevenlabs", () => {
  assert.equal(weiche(VOLLER_ZUGANG), "elevenlabs");
});

for (const luecke of ZUGANG_LUECKEN) {
  test(`Weiche: ${luecke.name} -> abgewiesen`, () => {
    assert.equal(weiche({ ...VOLLER_ZUGANG, ...luecke.abweichung }), "abgewiesen");
  });
}

let srv;

before(async (t) => {
  const seed = seedWithTelnyxNumber();
  const [nummer] = seed.numbers;
  seed.numbers.push({ ...nummer, id: "num_ohne_restminuten", e164: NUMMER_OHNE_RESTMINUTEN, providerNumberId: null });
  srv = await starteHermesAufTestdatenbank({
    env: { ...EL_INBOUND_ACCESS_BOOT_ENV, ...MEHRERE_MANDANTEN_ENV },
    seed: nummerAnKundenOhneRestminuten(seed, NUMMER_OHNE_RESTMINUTEN),
  });
  t.after(() => srv.stop());
}, { timeout: ZEITGRENZE_MS });

async function antwortAufAnrufAn(to) {
  const res = await postTelnyxIncoming(srv, { to, callSid: `CA${to}` });
  assert.equal(res.status, HTTP_OK);
  return res.text();
}

test("Eingehender Anruf bei einem Kunden mit Minuten: Hermes uebergibt ihn per SIP an ElevenLabs", { timeout: ZEITGRENZE_MS }, async () => {
  const texml = await antwortAufAnrufAn(TELNYX_TEST_TENANT_NUMBER);
  assert.match(texml, /<Dial[^>]*><Sip /);
  assert.doesNotMatch(texml, /<Hangup\/>|<Gather/);
});

test("Eingehender Anruf an einen Kunden ohne Restminuten: Absage statt Uebergabe", { timeout: ZEITGRENZE_MS }, async () => {
  const texml = await antwortAufAnrufAn(NUMMER_OHNE_RESTMINUTEN);
  assert.match(texml, /<Hangup\/>/);
  assert.doesNotMatch(texml, /<Dial/);
});

test("Eingehender Anruf an unbekannte Nummer bleibt nicht erreichbar", { timeout: ZEITGRENZE_MS }, async () => {
  const texml = await antwortAufAnrufAn(UNBEKANNTE_NUMMER);
  assert.match(texml, /<Hangup\/>/);
  assert.doesNotMatch(texml, /<Dial/);
});

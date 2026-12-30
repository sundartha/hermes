import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { ausApi, signaturkopf as elevenLabsSignatur, startGescheitert } from "../anrufe/elevenlabs-meldung-senden.js";
import { gespraechVon } from "../anrufe/leitung-nachfrage-attrappe.js";
import { nowSeconds, seedCall, seedState } from "../helpers.js";
import { signaturkopf as stripeSignatur } from "../helpers/stripe-meldung-senden.js";
import { uhrAnhalten } from "../helpers/test-uhr.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import {
  ELEVENLABS_MELDUNGEN_FALSCHES_GEHEIMNIS,
  ELEVENLABS_MELDUNGEN_GEHEIMNIS,
  ELEVENLABS_TOOL_TOKEN_TEST_UHR,
  ERSATZ_ZUGANG_TESTWERT,
  STRIPE_FALSCHES_GEHEIMNIS,
  STRIPE_ROUTEN_GEHEIMNIS,
  WEB_SITZUNGS_GEHEIMNIS,
} from "./erfundene-geheimnisse.js";
import { starteNachbau } from "./nachbau.js";
import { PLUS, PRO, STARTER, kennungenVon, starterBestand } from "./stripe-bestand.js";
import { stripeKundeVerarbeitet } from "./stripe-kunden-warteschlange.js";

const GRENZE_JE_ADRESSE = "3";
const START = { timeout: 120_000 };
const STRIPE = "/webhooks/stripe";
const CONSULT = "/webhooks/elevenlabs/consult";
const LOOKUP = "/webhooks/elevenlabs/lookup";
const MELDUNGEN = "/webhooks/elevenlabs/meldungen";
const NACHSCHLAGEN = "call_nachschlagen";
const BESETZTE_ANRUFE = ["call_besetzt_1", "call_besetzt_2", "call_besetzt_3", "call_besetzt_4", "call_besetzt_5"];
const KAEUFER = ["kaeufer_1", "kaeufer_2", "kaeufer_3", "kaeufer_4", "kaeufer_5"];
const MANDANTEN_SQL = "SELECT stripe_customer_id AS kunde, status, stripe_plan_slug AS tarif FROM tenant WHERE stripe_customer_id = ANY($1) ORDER BY 1";
const GESPERRT_ANLEGEN_SQL = "INSERT INTO tenant (id, status, owner_name, first_name, stripe_customer_id) VALUES ($1, 'suspended', 'Kunde Test', 'Kunde', $2)";

const waehlend = (id) =>
  seedCall({ id, provider: "telnyx", costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI, elevenlabsConversationId: gespraechVon(id), maxDurationS: 300 });

const nachbau = await starteNachbau({ after });

let srv;

before(async () => {
  srv = await starteHermesAufPglite({
    env: {
      ...nachbau.umgebungFuerHermes,
      ...elInboundInitSpawnEnv("agent_meldungen"),
      RATE_LIMIT_PER_MIN: GRENZE_JE_ADRESSE,
      SERVER_INSTANCES: "1",
      SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
      PAYMENT_ENABLED: "true",
      STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
      STRIPE_STARTER_PRICE_ID: STARTER.id,
      STRIPE_PLUS_PRICE_ID: PLUS.id,
      STRIPE_BUSINESS_PRICE_ID: PRO.id,
      NUMBER_SETUP_FEE_CENTS: "500",
      EXA_API_KEY: ERSATZ_ZUGANG_TESTWERT,
      ELEVENLABS_TOOL_TOKEN: ELEVENLABS_TOOL_TOKEN_TEST_UHR,
      ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS,
    },
    seed: seedState({ calls: [NACHSCHLAGEN, ...BESETZTE_ANRUFE].map(waehlend) }),
  });
  await srv.hintergrund.abwarten();
  await uhrAnhalten(srv);
}, START);
after(() => srv?.stop());

async function sende(pfad, { adresse, rumpf = "{}", kopf = {} }) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": adresse, ...kopf },
    body: rumpf,
  });
  const text = await antwort.text();
  return { status: antwort.status, text };
}

async function sendeFuenfmal(pfad, anfrage) {
  const antworten = [];
  for (let nummer = 1; nummer <= 5; nummer += 1) antworten.push(await sende(pfad, anfrage));
  return antworten;
}

async function rufeViermalAuf(pfad, adresse) {
  const status = [];
  for (let nummer = 1; nummer <= 4; nummer += 1) {
    const antwort = await abrufMitFrist(`${srv.localUrl}${pfad}`, { headers: { "CF-Connecting-IP": adresse } });
    await antwort.text();
    status.push(antwort.status);
  }
  return status;
}

async function legeGesperrtenKundenMitBezahltemAboAn(name) {
  await nachbau.legeStripeBestandAn(starterBestand(name));
  await srv.sql(GESPERRT_ANLEGEN_SQL, [`t_${name}`, kennungenVon(name).kunde]);
}

const mandantenZu = async (namen) => (await srv.sql(MANDANTEN_SQL, [namen.map((name) => kennungenVon(name).kunde)])).rows;

function sendeBezahltMeldung(name, { adresse, geheimnis = STRIPE_ROUTEN_GEHEIMNIS }) {
  const { kunde, abo } = kennungenVon(name);
  const rumpf = JSON.stringify({ id: `evt_${name}`, type: "invoice.paid", data: { object: { object: "invoice", customer: kunde, subscription: abo } } });
  return sende(STRIPE, { adresse, rumpf, kopf: { "stripe-signature": stripeSignatur(rumpf, { geheimnis, jetztMs: nowSeconds() * 1000 }) } });
}

test("Meldet Stripe von einer Adresse 5 bezahlte Käufe in einer Minute, sind alle 5 Kunden mit Tarif starter freigeschaltet", START, async (t) => {
  for (const name of KAEUFER) await legeGesperrtenKundenMitBezahltemAboAn(name);
  assert.deepEqual((await mandantenZu(KAEUFER)).map(({ status }) => status), ["suspended", "suspended", "suspended", "suspended", "suspended"], "Vorbedingung: alle Kunden sind gesperrt");

  const antworten = [];
  for (const name of KAEUFER) antworten.push((await sendeBezahltMeldung(name, { adresse: "203.0.113.1" })).status);

  assert.deepEqual(antworten, [200, 200, 200, 200, 200]);
  for (const name of KAEUFER) await srv.warteBis(t, () => stripeKundeVerarbeitet(srv.sql, kennungenVon(name).kunde));
  assert.deepEqual(await mandantenZu(KAEUFER), [
    { kunde: "cus_kaeufer_1", status: "active", tarif: "starter" },
    { kunde: "cus_kaeufer_2", status: "active", tarif: "starter" },
    { kunde: "cus_kaeufer_3", status: "active", tarif: "starter" },
    { kunde: "cus_kaeufer_4", status: "active", tarif: "starter" },
    { kunde: "cus_kaeufer_5", status: "active", tarif: "starter" },
  ]);
});

test("Schlägt der Agent in einer Minute 5-mal von einer Adresse nach, bekommt er jedes Mal den Treffer", async () => {
  const antworten = await sendeFuenfmal(LOOKUP, {
    adresse: "203.0.113.2",
    rumpf: JSON.stringify({ conversation_id: gespraechVon(NACHSCHLAGEN), query: "Öffnungszeiten Bürgeramt" }),
    kopf: { "x-hermes-tool-token": ELEVENLABS_TOOL_TOKEN_TEST_UHR },
  });

  assert.deepEqual(antworten.map(({ status }) => status), [200, 200, 200, 200, 200]);
  assert.deepEqual(antworten.map(({ text }) => text.includes("Montag bis Freitag von 8 bis 16 Uhr geöffnet.")), [true, true, true, true, true]);
});

test("Fragt der Agent in einer Minute 5-mal von einer Adresse zu einem unbekannten Gespräch zurück, bekommt er jedes Mal 404 statt einer Drosselung", async () => {
  const antworten = await sendeFuenfmal(CONSULT, {
    adresse: "203.0.113.3",
    rumpf: JSON.stringify({ conversation_id: "conv_gibt_es_nicht", question: "Passt Dienstag um 10 Uhr?" }),
    kopf: { "x-hermes-tool-token": ELEVENLABS_TOOL_TOKEN_TEST_UHR },
  });

  assert.deepEqual(antworten.map(({ status }) => status), [404, 404, 404, 404, 404]);
});

test("Meldet ElevenLabs von einer Adresse 5 besetzte Anrufe in einer Minute, sind alle 5 mit dem Grund „besetzt“ beendet", async () => {
  const antworten = [];
  for (const callId of BESETZTE_ANRUFE) {
    const rumpf = JSON.stringify(startGescheitert(callId));
    antworten.push((await sende(MELDUNGEN, { adresse: "203.0.113.4", rumpf, kopf: { "elevenlabs-signature": elevenLabsSignatur(rumpf) } })).status);
  }
  await srv.hintergrund.abwarten();

  assert.deepEqual(antworten, [200, 200, 200, 200, 200]);
  const { calls } = await ausApi(srv, "/api/state");
  const beendet = calls.filter(({ status }) => status === "failed").map(({ id, failureReason }) => ({ id, grund: failureReason }));
  assert.deepEqual(beendet.sort((a, b) => a.id.localeCompare(b.id)), [
    { id: "call_besetzt_1", grund: "busy" },
    { id: "call_besetzt_2", grund: "busy" },
    { id: "call_besetzt_3", grund: "busy" },
    { id: "call_besetzt_4", grund: "busy" },
    { id: "call_besetzt_5", grund: "busy" },
  ]);
});

test("Schickt jemand 5 falsch signierte Stripe-Meldungen, wird jede abgelehnt, Hermes fragt nicht bei Stripe nach, und der Kunde bleibt gesperrt", async () => {
  await legeGesperrtenKundenMitBezahltemAboAn("gefaelscht");

  const antworten = [];
  for (let nummer = 1; nummer <= 5; nummer += 1) antworten.push(await sendeBezahltMeldung("gefaelscht", { adresse: "203.0.113.5", geheimnis: STRIPE_FALSCHES_GEHEIMNIS }));

  assert.deepEqual(antworten.map(({ status }) => status), [400, 400, 400, 400, 400]);
  assert.deepEqual(antworten.map(({ text }) => JSON.parse(text).error), ["invalid_signature", "invalid_signature", "invalid_signature", "invalid_signature", "invalid_signature"]);
  const aboAbfragen = await nachbau.anfragen({ methode: "GET", pfad: "/v1/subscriptions" });
  assert.deepEqual(aboAbfragen.filter(({ abfrage }) => abfrage.includes("cus_gefaelscht")), []);
  assert.deepEqual(await mandantenZu(["gefaelscht"]), [{ kunde: "cus_gefaelscht", status: "suspended", tarif: null }]);
});

for (const { fall, pfad, adresse, kopf } of [
  { fall: "Rückfragen mit falschem Schlüssel", pfad: CONSULT, adresse: "203.0.113.11", kopf: { "x-hermes-tool-token": "falscher-schluessel" } },
  { fall: "Rückfragen ohne Schlüssel", pfad: CONSULT, adresse: "203.0.113.12", kopf: {} },
  { fall: "Suchen mit falschem Schlüssel", pfad: LOOKUP, adresse: "203.0.113.13", kopf: { "x-hermes-tool-token": "falscher-schluessel" } },
  { fall: "Suchen ohne Schlüssel", pfad: LOOKUP, adresse: "203.0.113.14", kopf: {} },
  { fall: "ElevenLabs-Meldungen mit falscher Signatur", pfad: MELDUNGEN, adresse: "203.0.113.15", kopf: { "elevenlabs-signature": elevenLabsSignatur("{}", { geheimnis: ELEVENLABS_MELDUNGEN_FALSCHES_GEHEIMNIS }) } },
  { fall: "ElevenLabs-Meldungen ohne Signatur", pfad: MELDUNGEN, adresse: "203.0.113.16", kopf: {} },
])
  test(`Schickt jemand 5 ${fall}, wird jede mit 403 abgelehnt`, async () => {
    const antworten = await sendeFuenfmal(pfad, { adresse, kopf });

    assert.deepEqual(antworten.map(({ status }) => status), [403, 403, 403, 403, 403]);
  });

test("Webhook-Aufrufe verbrauchen die Grenze einer Adresse nicht: danach bekommt sie auf /healthz 3 Antworten, die vierte ist 429", async () => {
  const adresse = "203.0.113.21";
  const webhooks = [];
  for (const pfad of [STRIPE, CONSULT, LOOKUP, MELDUNGEN]) webhooks.push((await sende(pfad, { adresse })).status);

  assert.deepEqual(webhooks, [400, 403, 403, 403]);
  assert.deepEqual(await rufeViermalAuf("/healthz", adresse), [200, 200, 200, 429]);
});

test("Ein Pfad, der nur ähnlich wie /webhooks/ beginnt, zählt weiter in der Grenze: der vierte Aufruf von /webhooksfoo bekommt 429", async () => {
  assert.deepEqual(await rufeViermalAuf("/webhooksfoo", "203.0.113.22"), [404, 404, 404, 429]);
});

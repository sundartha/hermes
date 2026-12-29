import assert from "node:assert/strict";
import { test } from "node:test";

import { starteAnruf } from "../anrufe/el-bein-attrappe.js";
import { EIGENE_NUMMER, NEUER_WEG, starteHermes } from "../anrufe/elevenlabs-waehlt-hermes.js";
import { EIGENE_VERBINDUNG, kostenmeldung, leitungsmeldung, NACH_GESPRAECH_AUFGELEGT, stelleMeldungZu } from "../anrufe/telnyx-leitung-melden.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "../anrufe/zwei-instanzen-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";

const ZEITGRENZE = { timeout: 120_000 };
const ZIEL = "+4915112997411";
const OHNE_VERBINDUNG = undefined;
const KOSTEN_SQL = "SELECT call_id, bein, kosten_mikro_usd::float8 AS mikro_usd FROM anruf_telnyx_kosten ORDER BY bein";

async function starteAnrufAnsZiel({ srv }) {
  const { status, koerper } = await starteAnruf(srv, ZIEL);
  assert.equal(status, 200, JSON.stringify(koerper));
  return koerper.callId;
}

async function telnyxMeldet({ srv, signer }, typ, ursache) {
  const meldung = leitungsmeldung(signer, { typ, leitung: "leitung_1", von: EIGENE_NUMMER, an: ZIEL, ursache });
  assert.equal(await stelleMeldungZu(srv, meldung), 200, typ);
}

async function beendetesGespraech(hermes) {
  const callId = await starteAnrufAnsZiel(hermes);
  await telnyxMeldet(hermes, "call.answered");
  await telnyxMeldet(hermes, "call.hangup", NACH_GESPRAECH_AUFGELEGT);
  return callId;
}

const kosten = ({ signer }, verbindung = OHNE_VERBINDUNG) => kostenmeldung(signer, { leitung: "leitung_1", betrag: "0.0421", verbindung });
const alleKosten = async ({ srv }) => (await srv.sql(KOSTEN_SQL)).rows;
const betragAm = (callId) => [{ call_id: callId, bein: "leitung_1", mikro_usd: 42_100 }];

for (const { fall, verbindung } of [
  { fall: "mit der eigenen Verbindung", verbindung: EIGENE_VERBINDUNG },
  { fall: "ohne Angabe der Verbindung", verbindung: OHNE_VERBINDUNG },
])
  test(`Meldet Telnyx nach dem Ende eines Gesprächs die Kosten ${fall}, steht der Betrag am Anruf, und eine zweite Meldung ändert ihn nicht`, ZEITGRENZE, async (t) => {
    const hermes = await starteHermes(t, { env: NEUER_WEG });
    const callId = await beendetesGespraech(hermes);

    const antworten = [await stelleMeldungZu(hermes.srv, kosten(hermes, verbindung)), await stelleMeldungZu(hermes.srv, kosten(hermes, verbindung))];

    assert.deepEqual(antworten, [200, 200]);
    assert.deepEqual(await alleKosten(hermes), betragAm(callId));
  });

test("Hat der Kunde abgebrochen, bevor Telnyx den Anruf gemeldet hat, stehen die Kosten trotzdem am abgebrochenen Anruf", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: NEUER_WEG });
  const callId = await starteAnrufAnsZiel(hermes);
  await abrufMitFrist(`${hermes.srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
  await telnyxMeldet(hermes, "call.initiated");

  assert.equal(await stelleMeldungZu(hermes.srv, kosten(hermes)), 200);

  assert.deepEqual(await alleKosten(hermes), betragAm(callId));
});

for (const { fall, verbindung } of [
  { fall: "mit der eigenen Verbindung", verbindung: EIGENE_VERBINDUNG },
  { fall: "ohne Angabe der Verbindung", verbindung: OHNE_VERBINDUNG },
])
  test(`Kommen die Kosten ${fall}, bevor Hermes die Leitung kennt, bekommt Telnyx 503, niemand legt auf, und die Wiederholung derselben Meldung speichert den Betrag`, ZEITGRENZE, async (t) => {
    const hermes = await starteHermes(t, { env: { ...NEUER_WEG, WEBHOOK_ZUSTELLUNG_SECRET } });
    const callId = await starteAnrufAnsZiel(hermes);
    const meldung = kosten(hermes, verbindung);

    assert.equal(await stelleMeldungZu(hermes.srv, meldung), 503, "vor der ersten Leitungsmeldung");
    assert.deepEqual(hermes.anbieter.aufgelegteLeitungen(), []);
    await telnyxMeldet(hermes, "call.initiated");
    assert.equal(await stelleMeldungZu(hermes.srv, meldung), 200, "Wiederholung derselben Meldung");

    assert.deepEqual(await alleKosten(hermes), betragAm(callId));
  });

for (const { fall, env, verbindung } of [
  { fall: "Nennt eine Kostenmeldung zu einer unbekannten Leitung eine fremde Verbindung", env: NEUER_WEG, verbindung: "fremde_verbindung" },
  { fall: "Kennt ein Server keine eigene Verbindung", env: {}, verbindung: OHNE_VERBINDUNG },
])
  test(`${fall}, bestätigt Hermes die Kosten, speichert nichts und legt nicht auf`, ZEITGRENZE, async (t) => {
    const hermes = await starteHermes(t, { env });

    assert.equal(await stelleMeldungZu(hermes.srv, kosten(hermes, verbindung)), 200);

    assert.deepEqual(await alleKosten(hermes), []);
    assert.deepEqual(hermes.anbieter.aufgelegteLeitungen(), []);
  });

test("Kann Hermes die Leitung zu einer Kostenmeldung nicht lesen, bekommt Telnyx 503, und die Wiederholung derselben Meldung speichert den Betrag", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, WEBHOOK_ZUSTELLUNG_SECRET } });
  const callId = await beendetesGespraech(hermes);
  const meldung = kosten(hermes);
  const stoerung = await stoereDatenbank(t, hermes.srv.sql, { tabelle: "anrufstart_marker", bei: "lesen" });

  const waehrendDerStoerung = await stelleMeldungZu(hermes.srv, meldung);
  await stoerung.zurueckziehen();

  assert.equal(waehrendDerStoerung, 503);
  assert.equal(await stelleMeldungZu(hermes.srv, meldung), 200, "Wiederholung derselben Meldung");
  assert.deepEqual(await alleKosten(hermes), betragAm(callId));
});

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { starteAnruf } from "../anrufe/el-bein-attrappe.js";
import { EIGENE_NUMMER, JE_AUFTRAG_EINE_EIGENE, NEUER_WEG, neuerAnfang, neuesZiel, starteHermes } from "../anrufe/elevenlabs-waehlt-hermes.js";
import { EIGENE_VERBINDUNG, kostenmeldung, leitungsmeldung, NACH_GESPRAECH_AUFGELEGT, stelleMeldungZu } from "../anrufe/telnyx-leitung-melden.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "../anrufe/zwei-instanzen-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";

const ZEITGRENZE = { timeout: 120_000 };
const OHNE_VERBINDUNG = undefined;
const KOSTEN_SQL = "SELECT call_id, bein, kosten_mikro_usd::float8 AS mikro_usd FROM anruf_telnyx_kosten WHERE bein = $1 OR call_id = $2 ORDER BY bein";

const gemeinsam = await starteHermes(dateiKontext(), { env: { ...NEUER_WEG, WEBHOOK_ZUSTELLUNG_SECRET }, gespraechskennung: JE_AUFTRAG_EINE_EIGENE });

beforeEach(() => neuerAnfang(gemeinsam.srv));

async function beauftragt(leitung) {
  const ziel = neuesZiel();
  const { status, koerper } = await starteAnruf(gemeinsam.srv, ziel);
  assert.equal(status, 200, JSON.stringify(koerper));
  return { callId: koerper.callId, leitung, ziel };
}

async function telnyxMeldet({ leitung, ziel }, typ, ursache) {
  const meldung = leitungsmeldung(gemeinsam.signer, { typ, leitung, von: EIGENE_NUMMER, an: ziel, ursache });
  assert.equal(await stelleMeldungZu(gemeinsam.srv, meldung), 200, typ);
}

async function beendetesGespraech(leitung) {
  const anruf = await beauftragt(leitung);
  await telnyxMeldet(anruf, "call.answered");
  await telnyxMeldet(anruf, "call.hangup", NACH_GESPRAECH_AUFGELEGT);
  return anruf;
}

const kosten = ({ signer }, leitung, verbindung = OHNE_VERBINDUNG) => kostenmeldung(signer, { leitung, betrag: "0.0421", verbindung });
const kostenZu = async ({ srv }, { leitung, callId = null }) => (await srv.sql(KOSTEN_SQL, [leitung, callId])).rows;
const betragAm = ({ callId, leitung }) => [{ call_id: callId, bein: leitung, mikro_usd: 42_100 }];
const aufgelegt = ({ anbieter }, leitung) => anbieter.aufgelegteLeitungen().filter((kennung) => kennung === leitung);

for (const { fall, leitung, verbindung } of [
  { fall: "mit der eigenen Verbindung", leitung: "leitung_ende_eigene", verbindung: EIGENE_VERBINDUNG },
  { fall: "ohne Angabe der Verbindung", leitung: "leitung_ende_ohne", verbindung: OHNE_VERBINDUNG },
])
  test(`Meldet Telnyx nach dem Ende eines Gesprächs die Kosten ${fall}, steht der Betrag am Anruf, und eine zweite Meldung ändert ihn nicht`, ZEITGRENZE, async () => {
    const anruf = await beendetesGespraech(leitung);

    const antworten = [await stelleMeldungZu(gemeinsam.srv, kosten(gemeinsam, leitung, verbindung)), await stelleMeldungZu(gemeinsam.srv, kosten(gemeinsam, leitung, verbindung))];

    assert.deepEqual(antworten, [200, 200]);
    assert.deepEqual(await kostenZu(gemeinsam, anruf), betragAm(anruf));
  });

test("Hat der Kunde abgebrochen, bevor Telnyx den Anruf gemeldet hat, stehen die Kosten trotzdem am abgebrochenen Anruf", ZEITGRENZE, async () => {
  const anruf = await beauftragt("leitung_abgebrochen");
  await abrufMitFrist(`${gemeinsam.srv.localUrl}/api/calls/${anruf.callId}/cancel`, { method: "POST" });
  await telnyxMeldet(anruf, "call.initiated");

  assert.equal(await stelleMeldungZu(gemeinsam.srv, kosten(gemeinsam, anruf.leitung)), 200);

  assert.deepEqual(await kostenZu(gemeinsam, anruf), betragAm(anruf));
});

for (const { fall, leitung, verbindung } of [
  { fall: "mit der eigenen Verbindung", leitung: "leitung_frueh_eigene", verbindung: EIGENE_VERBINDUNG },
  { fall: "ohne Angabe der Verbindung", leitung: "leitung_frueh_ohne", verbindung: OHNE_VERBINDUNG },
])
  test(`Kommen die Kosten ${fall}, bevor Hermes die Leitung kennt, bekommt Telnyx 503, niemand legt auf, und die Wiederholung derselben Meldung speichert den Betrag`, ZEITGRENZE, async () => {
    const anruf = await beauftragt(leitung);
    const meldung = kosten(gemeinsam, leitung, verbindung);

    assert.equal(await stelleMeldungZu(gemeinsam.srv, meldung), 503, "vor der ersten Leitungsmeldung");
    assert.deepEqual(aufgelegt(gemeinsam, leitung), []);
    await telnyxMeldet(anruf, "call.initiated");
    assert.equal(await stelleMeldungZu(gemeinsam.srv, meldung), 200, "Wiederholung derselben Meldung");

    assert.deepEqual(await kostenZu(gemeinsam, anruf), betragAm(anruf));
  });

for (const { fall, leitung, hermesFuer, verbindung } of [
  { fall: "Nennt eine Kostenmeldung zu einer unbekannten Leitung eine fremde Verbindung", leitung: "leitung_fremd", hermesFuer: async () => gemeinsam, verbindung: "fremde_verbindung" },
  { fall: "Kennt ein Server keine eigene Verbindung", leitung: "leitung_unbekannt", hermesFuer: (t) => starteHermes(t, { env: {} }), verbindung: OHNE_VERBINDUNG },
])
  test(`${fall}, bestätigt Hermes die Kosten, speichert nichts und legt nicht auf`, ZEITGRENZE, async (t) => {
    const hermes = await hermesFuer(t);

    assert.equal(await stelleMeldungZu(hermes.srv, kosten(hermes, leitung, verbindung)), 200);

    assert.deepEqual(await kostenZu(hermes, { leitung }), []);
    assert.deepEqual(aufgelegt(hermes, leitung), []);
  });

test("Kann Hermes die Leitung zu einer Kostenmeldung nicht lesen, bekommt Telnyx 503, und die Wiederholung derselben Meldung speichert den Betrag", ZEITGRENZE, async (t) => {
  const anruf = await beendetesGespraech("leitung_nicht_lesbar");
  const meldung = kosten(gemeinsam, anruf.leitung);
  const stoerung = await stoereDatenbank(t, gemeinsam.srv.sql, { tabelle: "anrufstart_marker", bei: "lesen" });

  const waehrendDerStoerung = await stelleMeldungZu(gemeinsam.srv, meldung);
  await stoerung.zurueckziehen();

  assert.equal(waehrendDerStoerung, 503);
  assert.equal(await stelleMeldungZu(gemeinsam.srv, meldung), 200, "Wiederholung derselben Meldung");
  assert.deepEqual(await kostenZu(gemeinsam, anruf), betragAm(anruf));
});

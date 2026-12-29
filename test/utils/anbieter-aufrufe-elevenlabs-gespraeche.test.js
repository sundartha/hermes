import assert from "node:assert/strict";
import { after, test } from "node:test";

import {
  createConvaiSecret, createPhoneNumber, deletePhoneNumber, endConversation, fetchAgent, fetchConvaiSettings, fetchConversation, fetchPhoneNumber,
  listConvaiSecrets, listConversations, listPhoneNumbers, patchPhoneNumber, startSipTrunkCall, updateConvaiSecret,
} from "../../src/elevenlabs/convai.ts";
import { anfrage } from "../../src/utils/eingang.ts";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { messungenVon, mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import { ELEVENLABS_FEHLERSTATUS_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { messuhrAnhalten, messuhrVorstellen } from "../gemeinsam/simulierte-messuhr.js";

const GRENZE = { timeout: 60_000 };
const FRIST_MS = 8_000;
const GESPRAECH = "conv_geheim_10113";
const NUMMER = "phnum_geheim_10113";
const AGENT = "agent_geheim_10113";
const GEHEIMNIS = "secret_geheim_10113";
const RUFNUMMER = "+4915100000001";
const KENNUNGEN = [GESPRAECH, NUMMER, AGENT, GEHEIMNIS, RUFNUMMER];

messuhrAnhalten();
steuereTestUhr({ art: "anhalten" });

function vergehen(ms) {
  messuhrVorstellen(ms);
  steuereTestUhr({ art: "vorstellen", ms });
}

let antworte;
let anfrageDa;
const elevenLabs = await starteAttrappe((req, res) => {
  req.resume();
  req.on("end", () => {
    antworte(res);
    anfrageDa.resolve(res);
  });
});
after(() => elevenLabs.close());

const konto = { apiBase: elevenLabs.url, apiKey: ELEVENLABS_FEHLERSTATUS_SCHLUESSEL };

const sende = (status, koerper) => (res) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(koerper);
};
const beginneAntwort = (res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.write('{"success":true,');
};

async function rufeAuf(rufe, { antwort, nachAnfrage = () => {}, waehrendDesLesens = () => {} }) {
  antworte = antwort;
  anfrageDa = Promise.withResolvers();
  const fetchImpl = async (...angaben) => {
    const res = await anfrage(...angaben);
    setImmediate(waehrendDesLesens, await anfrageDa.promise);
    return res;
  };
  const lauf = rufe({ fetchImpl, account: konto, timeoutMs: FRIST_MS }).then(
    (ergebnis) => ({ ergebnis }),
    (fehler) => ({ fehler: fehler.name, status: fehler.providerStatus }),
  );
  nachAnfrage(await anfrageDa.promise);
  return lauf;
}

const gemessen = (rufe, fall) =>
  mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    const ausgang = await rufeAuf(rufe, fall);
    await telemetrie.spuele();
    return { ausgang, exporte };
  });

const beauftrage = (verbindung) => startSipTrunkCall({ ...verbindung, body: { to_number: RUFNUMMER } });
const beende = (verbindung) => endConversation({ ...verbindung, conversationId: GESPRAECH });

const VORGANG_JE_AUFRUF = [
  ["anruf-beauftragen", beauftrage],
  ["nummer-abfragen", (verbindung) => fetchPhoneNumber({ ...verbindung, phoneNumberId: NUMMER })],
  ["gespraech-abfragen", (verbindung) => fetchConversation({ ...verbindung, conversationId: GESPRAECH })],
  ["gespraech-beenden", beende],
  ["gespraeche-auflisten", (verbindung) => listConversations({ ...verbindung, query: { agent_id: AGENT } })],
  ["nummern-auflisten", listPhoneNumbers],
  ["nummer-registrieren", (verbindung) => createPhoneNumber({ ...verbindung, body: { phone_number: RUFNUMMER } })],
  ["nummer-aendern", (verbindung) => patchPhoneNumber({ ...verbindung, phoneNumberId: NUMMER, body: { agent_id: AGENT } })],
  ["nummer-loeschen", (verbindung) => deletePhoneNumber({ ...verbindung, phoneNumberId: NUMMER })],
  ["agent-abfragen", (verbindung) => fetchAgent({ ...verbindung, agentId: AGENT })],
  ["einstellungen-abfragen", fetchConvaiSettings],
  ["geheimnisse-auflisten", (verbindung) => listConvaiSecrets({ ...verbindung, search: GEHEIMNIS, pageSize: 10 })],
  ["geheimnis-anlegen", (verbindung) => createConvaiSecret({ ...verbindung, name: GEHEIMNIS, value: "wert" })],
  ["geheimnis-aendern", (verbindung) => updateConvaiSecret({ ...verbindung, secretId: GEHEIMNIS, name: GEHEIMNIS, value: "wert" })],
];

for (const [vorgang, rufe] of VORGANG_JE_AUFRUF)
  test(`Scheitert bei ElevenLabs „${vorgang}“, sieht der Betreiber genau einen Fehler unter diesem Namen und keine Kennung`, GRENZE, async () => {
    const { exporte } = await gemessen(rufe, { antwort: sende(500, JSON.stringify({ detail: `${KENNUNGEN.join(" ")} code 429` })) });

    assert.deepEqual(zaehlerPunkte(exporte), [{ anbieter: "elevenlabs", vorgang, ergebnis: "fehler", wert: 1 }]);
    const roh = JSON.stringify(exporte);
    assert.deepEqual(KENNUNGEN.filter((kennung) => roh.includes(kennung)), [], "Kennungen, die im Export stehen");
  });

const AUSGAENGE_DES_AUFTRAGS = [
  {
    fall: "Beginnt die Zusage nach 200 ms und ist nach weiteren 300 ms vollständig",
    antwort: () => {},
    nachAnfrage: (res) => {
      vergehen(200);
      beginneAntwort(res);
    },
    waehrendDesLesens: (res) => {
      vergehen(300);
      res.end(`"conversation_id":"${GESPRAECH}"}`);
    },
    ausgang: { ergebnis: { success: true, conversation_id: GESPRAECH } },
    ergebnis: "ok",
    dauerMs: 500,
  },
  { fall: "Lehnt ElevenLabs mit 422 ab", antwort: sende(422, "{}"), ausgang: { fehler: "Error", status: 422 }, ergebnis: "fehler", dauerMs: 0 },
  { fall: "Drosselt ElevenLabs mit 429", antwort: sende(429, "{}"), ausgang: { fehler: "Error", status: 429 }, ergebnis: "429", dauerMs: 0 },
  { fall: "Bricht die Verbindung ab", antwort: (res) => res.destroy(), ausgang: { fehler: "TypeError", status: undefined }, ergebnis: "fehler", dauerMs: 0 },
  { fall: "Ist die Antwort kein JSON", antwort: sende(200, "<html>"), ausgang: { fehler: "SyntaxError", status: undefined }, ergebnis: "fehler", dauerMs: 0 },
  {
    fall: "Antwortet ElevenLabs bis zur Frist von 8 Sekunden nicht",
    antwort: () => {},
    nachAnfrage: () => vergehen(FRIST_MS),
    ausgang: { fehler: "TimeoutError", status: undefined },
    ergebnis: "zeitueberschreitung",
    dauerMs: 8_000,
  },
  {
    fall: "Bleibt die Antwort mittendrin bis zur Frist von 8 Sekunden stehen",
    antwort: beginneAntwort,
    waehrendDesLesens: () => vergehen(FRIST_MS),
    ausgang: { fehler: "TimeoutError", status: undefined },
    ergebnis: "zeitueberschreitung",
    dauerMs: 8_000,
  },
];

for (const { fall, ausgang, ergebnis, dauerMs, ...verlauf } of AUSGAENGE_DES_AUFTRAGS)
  test(`${fall}, zählt der Anrufauftrag einmal als ${ergebnis} mit ${dauerMs} ms, und der Aufrufer bekommt dasselbe wie ohne Messung`, GRENZE, async () => {
    const gesehen = await gemessen(beauftrage, verlauf);

    assert.deepEqual(gesehen.ausgang, ausgang, "was der Aufrufer bekommt");
    assert.deepEqual(messungenVon(gesehen.exporte, { anbieter: "elevenlabs", vorgang: "anruf-beauftragen" }), { aufrufe: { [ergebnis]: 1 }, dauern: 1, dauerMs });
  });

const AUSGAENGE_DES_BEENDENS = [
  { fall: "Nimmt ElevenLabs das Beenden an", antwort: sende(200, "{}"), ausgang: { accepted: true, status: 200 }, ergebnis: "ok", dauerMs: 0 },
  { fall: "Drosselt ElevenLabs das Beenden mit 429", antwort: sende(429, "{}"), ausgang: { accepted: false, status: 429 }, ergebnis: "429", dauerMs: 0 },
  {
    fall: "Antwortet ElevenLabs auf das Beenden bis zur Frist von 8 Sekunden nicht",
    antwort: () => {},
    nachAnfrage: () => vergehen(FRIST_MS),
    ausgang: { accepted: false, status: null },
    ergebnis: "zeitueberschreitung",
    dauerMs: 8_000,
  },
];

for (const { fall, ausgang, ergebnis, dauerMs, ...verlauf } of AUSGAENGE_DES_BEENDENS)
  test(`${fall}, zählt es einmal als ${ergebnis} mit ${dauerMs} ms, und der Aufrufer erfährt es ohne Fehler`, GRENZE, async () => {
    const gesehen = await gemessen(beende, verlauf);

    assert.deepEqual(gesehen.ausgang, { ergebnis: ausgang }, "was der Aufrufer bekommt");
    assert.deepEqual(messungenVon(gesehen.exporte, { anbieter: "elevenlabs", vorgang: "gespraech-beenden" }), { aufrufe: { [ergebnis]: 1 }, dauern: 1, dauerMs });
  });

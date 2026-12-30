import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { seedWithTelnyxNumber, TELNYX_TEST_PEER_NUMBER, TELNYX_TEST_SIGNATURE_HEADERS, TELNYX_TEST_TENANT_NUMBER } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const HTTP_OK = 200;
const ZWEI_STUNDEN_S = 7200;
const NUMMERNSUCHE = /FROM number\b/;

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({ seed: seedWithTelnyxNumber() });
});

after(() => srv?.stop());

async function sende(pfad, felder) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${pfad}`, { method: "POST", headers: TELNYX_TEST_SIGNATURE_HEADERS, body: new URLSearchParams(felder) });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `${pfad} -> ${antwort.status}: ${text}`);
  return text;
}

const klingelt = (felder) => sende("/voice/incoming", [["To", TELNYX_TEST_TENANT_NUMBER], ...felder]);

const meldeStatus = (id, status) => sende(`/voice/status?callId=${id}`, { CallStatus: status });

const laufendeAnrufe = async () => (await srv.leseSpeicher()).calls.filter((anruf) => anruf.status === "active");

async function eingehend(felder) {
  await klingelt(felder);
  const laufend = await laufendeAnrufe();
  for (const { id } of laufend) await meldeStatus(id, "completed");
  assert.equal(laufend.length, 1, "genau dieser eine Anruf läuft");
  assert.deepEqual(await laufendeAnrufe(), [], "der Anruf ist für den nächsten Fall beendet");
  return laufend[0];
}

test("Eingehender Anruf: Absender und Anbieterkennung stehen unverändert im Anruf", async () => {
  const anruf = await eingehend([["From", TELNYX_TEST_PEER_NUMBER], ["CallSid", "CA3403ok"]]);
  assert.equal(anruf.direction, "inbound");
  assert.equal(anruf.from, TELNYX_TEST_PEER_NUMBER);
  assert.equal(anruf.twilioSid, "CA3403ok");
});

const OHNE_BRAUCHBAREN_ABSENDER = [
  { fall: "leerer Absender", absender: [["From", ""]], kennung: "CA3403leer" },
  { fall: "fehlender Absender", absender: [], kennung: "CA3403fehlt" },
  { fall: "doppelter Absender", absender: [["From", "+491"], ["From", "+492"]], kennung: "CA3403doppelt" },
];

for (const { fall, absender, kennung } of OHNE_BRAUCHBAREN_ABSENDER) {
  test(`Eingehender Anruf, ${fall}: der Anruf wird angenommen, sein Absender ist unbekannt`, async () => {
    const anruf = await eingehend([...absender, ["CallSid", kennung]]);
    assert.equal(anruf.from, "unbekannt");
    assert.equal(anruf.twilioSid, kennung);
  });
}

test("Eingehender Anruf mit doppelter Anbieterkennung: der Anruf wird angenommen, keine der beiden Kennungen wird gespeichert", async () => {
  const anruf = await eingehend([["From", TELNYX_TEST_PEER_NUMBER], ["CallSid", "CA1"], ["CallSid", "CA2"]]);
  assert.equal(anruf.from, TELNYX_TEST_PEER_NUMBER);
  assert.equal(anruf.twilioSid ?? null, null);
});

test("Eingehender Anruf beim Betreiber: er darf zwei Stunden dauern, eine Minutengrenze gilt für den Betreiber nicht", async () => {
  const anruf = await eingehend([["From", TELNYX_TEST_PEER_NUMBER], ["CallSid", "CA3403dauer"]]);
  assert.equal(anruf.maxDurationS, ZWEI_STUNDEN_S);
});

test("Meldet der Anbieter einen laufenden Anruf als verbunden, läuft er weiter, erst das gemeldete Ende beendet ihn", async () => {
  await klingelt([["From", TELNYX_TEST_PEER_NUMBER], ["CallSid", "CA3403verbunden"]]);
  const [{ id }] = await laufendeAnrufe();
  await meldeStatus(id, "in-progress");
  const nachVerbunden = await laufendeAnrufe();
  await meldeStatus(id, "failed");
  const beendet = (await srv.leseSpeicher()).calls.find((anruf) => anruf.id === id);
  assert.deepEqual(nachVerbunden.map((anruf) => anruf.id), [id]);
  assert.equal(beendet.status, "failed", "das Ende kommt aus der Endmeldung, nicht aus der Meldung davor");
});

test("Eingehender Anruf, während die Nummernsuche in der Datenbank scheitert: der Anrufer hört eine Ansage, dann wird aufgelegt", async () => {
  await srv.stoeren.mitFehler(NUMMERNSUCHE);
  let ansage;
  try {
    ansage = await klingelt([["From", TELNYX_TEST_PEER_NUMBER], ["CallSid", "CA3403fehler"]]);
  } finally {
    await srv.stoeren.aufheben();
  }
  assert.match(ansage, /<Say[^>]*>[^<]+<\/Say>\s*<Hangup\s*\/>/);
  assert.deepEqual(await laufendeAnrufe(), [], "ohne gefundene Nummer entsteht kein Anruf");
});

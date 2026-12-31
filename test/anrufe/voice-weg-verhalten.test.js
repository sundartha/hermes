import { test } from "node:test";
import assert from "node:assert/strict";

import { elBeinAnchors, elRueckfallAnchors, statusAnchors, vorspannAnchors } from "../../src/anrufe/eingang.ts";

const zustellung = ({ zeit, inhalt, query = {}, status }) => ({
  headers: { "telnyx-timestamp": zeit },
  rawBody: inhalt,
  query,
  body: status ? { CallStatus: status } : {},
});

const ERSTE = { zeit: "1700000000", inhalt: "Marke=1" };
const ZWEITE = { zeit: "1700000005", inhalt: "Marke=2" };

const rueckfall = (sendung, callId, quelle) => zustellung({ ...sendung, query: { callId, quelle } });
const bein = (sendung, callId, status) => zustellung({ ...sendung, query: { callId }, status });
const ohneKennung = (sendung) => zustellung({ ...sendung, status: "ringing" });

const sendung = (angaben, callId) => zustellung({ ...angaben, query: { callId } });
const OHNE_ZEITSTEMPEL = { zeit: undefined, inhalt: ERSTE.inhalt };

const nurDieselbeSendung = {
  wiederholt: { "gleicher Anruf, dieselbe Sendung": [sendung(ERSTE, "c_a"), sendung(ERSTE, "c_a")] },
  neu: {
    "anderer Inhalt": [sendung(ERSTE, "c_a"), sendung({ ...ERSTE, inhalt: ZWEITE.inhalt }, "c_a")],
    "andere Sendezeit": [sendung(ERSTE, "c_a"), sendung({ ...ERSTE, zeit: ZWEITE.zeit }, "c_a")],
    "anderer Anruf": [sendung(ERSTE, "c_a"), sendung(ERSTE, "c_b")],
    "ohne Zeitstempel": [sendung(OHNE_ZEITSTEMPEL, "c_a"), sendung(OHNE_ZEITSTEMPEL, "c_a")],
  },
};

const FAELLE = [
  {
    weg: "Rückfall",
    schluessel: elRueckfallAnchors,
    wiederholt: { "gleicher Anruf, gleiche Quelle": [rueckfall(ERSTE, "c_a", "dial_ende"), rueckfall(ZWEITE, "c_a", "dial_ende")] },
    neu: {
      "andere Quelle": [rueckfall(ERSTE, "c_a", "dial_ende"), rueckfall(ZWEITE, "c_a", "frist")],
      "anderer Anruf": [rueckfall(ERSTE, "c_a", "dial_ende"), rueckfall(ZWEITE, "c_b", "dial_ende")],
    },
  },
  {
    weg: "SIP-Bein",
    schluessel: elBeinAnchors,
    wiederholt: { "gleicher Anruf, gleicher Status": [bein(ERSTE, "c_a", "ringing"), bein(ZWEITE, "c_a", "ringing")] },
    neu: {
      "anderer Status": [bein(ERSTE, "c_a", "ringing"), bein(ZWEITE, "c_a", "answered")],
      "anderer Anruf": [bein(ERSTE, "c_a", "ringing"), bein(ZWEITE, "c_b", "ringing")],
    },
  },
  { weg: "Status", schluessel: statusAnchors, ...nurDieselbeSendung },
  { weg: "Vorspann", schluessel: vorspannAnchors, ...nurDieselbeSendung },
].map((fall) => ({
  ...fall,
  wiederholt: { ...fall.wiederholt, "ohne Anruf-Kennung, dieselbe Sendung": [ohneKennung(ERSTE), ohneKennung(ERSTE)] },
  neu: {
    ...fall.neu,
    "ohne Anruf-Kennung, anderer Inhalt": [ohneKennung(ERSTE), ohneKennung({ ...ERSTE, inhalt: ZWEITE.inhalt })],
    "ohne Anruf-Kennung, andere Sendezeit": [ohneKennung(ERSTE), ohneKennung({ ...ERSTE, zeit: ZWEITE.zeit })],
  },
}));

const giltAlsWiederholung = (schluessel, [erste, zweite]) => {
  const bekannt = new Set(schluessel(erste));
  return schluessel(zweite).some((wert) => bekannt.has(wert));
};

for (const { weg, schluessel, wiederholt, neu } of FAELLE) {
  for (const [fall, paar] of Object.entries(wiederholt)) {
    test(`${weg}-Webhook, ${fall}: die zweite Zustellung gilt als Wiederholung`, () => {
      assert.equal(giltAlsWiederholung(schluessel, paar), true);
    });
  }
  for (const [fall, paar] of Object.entries(neu)) {
    test(`${weg}-Webhook, ${fall}: die zweite Zustellung ist neu und wird verarbeitet`, () => {
      assert.equal(giltAlsWiederholung(schluessel, paar), false);
    });
  }
}

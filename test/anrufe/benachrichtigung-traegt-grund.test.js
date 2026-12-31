import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { makeJsonMessage, text } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { seedCall, seedState, seedLaufenderAnruf } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const ZIEL = "+4915112347882";
const ANRUFER = "+4915187657882";
const ANGENOMMEN_UM = "2026-01-01T00:00:00.000Z";

const MAILBOX_SUMME = "Mailbox erreicht.";
const EINGEHEND_SUMME = "Rueckruf erbeten.";

const MAILBOX = "call_7882_mailbox";
const NICHT_ANGENOMMEN = "call_7882_keine_antwort";
const BESETZT = "call_7882_besetzt";
const EINGEHEND = "call_7882_eingehend";
const EINGEHEND_VERPASST = "call_7882_eingehend_verpasst";

const marke = (callId) => `Auftrag ${callId}.`;
const AGENT = { role: "agent", text: "Guten Tag, ich rufe wegen eines Termins an.", at: ANGENOMMEN_UM };
const ANSAGE = { role: "caller", text: "Sie sind mit der Mailbox verbunden.", at: ANGENOMMEN_UM };

const MODELL_ANTWORT = {
  [MAILBOX]: { summary: MAILBOX_SUMME, actionItems: [], reached: "mailbox" },
  [EINGEHEND]: { summary: EINGEHEND_SUMME, actionItems: [] },
};

const ANRUFE = [
  {
    anruf: mitGespraech(seedLaufenderAnruf({
      id: MAILBOX,
      goal: marke(MAILBOX),
      direction: "outbound",
      from: ANRUFER,
      to: ZIEL,
      transcript: [AGENT, ANSAGE],
    })),
    status: "completed",
  },
  {
    anruf: seedCall({ id: NICHT_ANGENOMMEN, goal: marke(NICHT_ANGENOMMEN), direction: "outbound", from: ANRUFER, to: ZIEL }),
    status: "no-answer",
  },
  {
    anruf: seedCall({ id: BESETZT, goal: marke(BESETZT), direction: "outbound", from: ANRUFER, to: ZIEL }),
    status: "busy",
  },
  {
    anruf: mitGespraech(seedLaufenderAnruf({
      id: EINGEHEND,
      goal: marke(EINGEHEND),
      direction: "inbound",
      from: ANRUFER,
      to: ZIEL,
      transcript: [AGENT, { ...ANSAGE, text: "Bitte rufen Sie zurueck." }],
    })),
    status: "completed",
  },
  {
    anruf: seedCall({ id: EINGEHEND_VERPASST, goal: marke(EINGEHEND_VERPASST), direction: "inbound", from: ANRUFER, to: ZIEL }),
    status: "no-answer",
  },
];

const modellAntwort = makeJsonMessage("msg_7882");

let modell;
let gespraeche;
let srv;
let gelesen;

const alleGemeldet = (stand) => ANRUFE.every(({ anruf }) => stand.notifications.some((meldung) => meldung.callId === anruf.id));

async function meldungenAusZustand(instanz) {
  const antwort = await abrufMitFrist(`${instanz.localUrl}/api/state`);
  assert.equal(antwort.status, HTTP_OK);
  const { notifications } = await antwort.json();
  return notifications;
}

const meldungZu = (meldungen, callId) => meldungen.find((meldung) => meldung.callId === callId);

before(async (t) => {
  modell = await starteAnbieterServer(({ body, res }) => {
    const callId = Object.keys(MODELL_ANTWORT).find((kennung) => body.includes(marke(kennung)));
    const antwort = JSON.stringify(MODELL_ANTWORT[callId] ?? { summary: "Kurz.", actionItems: [] });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(modellAntwort([text(antwort)])));
  });
  gespraeche = await starteFertigeGespraeche(ANRUFE.map(({ anruf }) => anruf));
  const erster = await starteHermesAufTestdatenbank({
    env: { ...gespraeche.env, ANTHROPIC_BASE_URL: modell.url, ANTHROPIC_API_KEY: "test-7882-key" },
    seed: seedState({ settings: { allowSummaries: true }, calls: ANRUFE.map(({ anruf }) => anruf) }),
  });
  srv = erster;
  for (const { anruf, status } of ANRUFE) {
    const antwort = await abrufMitFrist(`${erster.localUrl}/voice/status?callId=${anruf.id}`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: status }),
    });
    assert.equal(antwort.status, HTTP_OK);
  }
  await erster.warteBis(t, async () => {
    const stand = await erster.leseSpeicher();
    return alleGemeldet(stand) ? stand : null;
  });
  const vorher = await meldungenAusZustand(erster);
  srv = await erster.neustart();
  gelesen = { vorher, nachher: await meldungenAusZustand(srv) };
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await srv?.stop();
  await modell?.close();
  await gespraeche?.close();
});

const vorNeustart = (callId) => meldungZu(gelesen.vorher, callId);

test("Erreicht ein Anruf nur die Mailbox, bekommt der Kunde die Zusammenfassung ohne Fehlergrund", () => {
  const { body, reason } = vorNeustart(MAILBOX);
  assert.deepEqual({ body, reason }, { body: `Anruf bei ${ZIEL}: ${MAILBOX_SUMME}`, reason: null });
});

test("Nimmt niemand ab, nennt die Benachrichtigung die Nummer und den Grund no-answer", () => {
  const { body, reason } = vorNeustart(NICHT_ANGENOMMEN);
  assert.ok(body.startsWith(ZIEL), body);
  assert.ok(!body.includes("Nicht erledigt"), `nur der Statustext: ${body}`);
  assert.equal(reason, "no-answer");
});

test("Ist die Gegenseite besetzt, nennt die Benachrichtigung den Grund busy", () => {
  assert.equal(vorNeustart(BESETZT).reason, "busy");
});

test("Nach einem eingehenden Anruf bekommt der Kunde die Zusammenfassung mit der Nummer des Anrufers, ohne Fehlergrund", () => {
  const { body, reason } = vorNeustart(EINGEHEND);
  assert.deepEqual({ body, reason }, { body: `Anruf von ${ANRUFER}: ${EINGEHEND_SUMME}`, reason: null });
});

test("Nimmt Hermes einen eingehenden Anruf nicht an, nennt die Benachrichtigung die Nummer des Anrufers und den Grund no-answer", () => {
  const { body, reason } = vorNeustart(EINGEHEND_VERPASST);
  assert.ok(body.startsWith(ANRUFER), body);
  assert.equal(reason, "no-answer");
});

test("Nach einem Neustart von Hermes stehen alle Benachrichtigungen mit demselben Text und Grund wieder da", () => {
  const textUndGrund = (meldungen) => ANRUFE.map(({ anruf }) => meldungZu(meldungen, anruf.id)).map(({ body, reason }) => ({ body, reason }));
  assert.deepEqual(textUndGrund(gelesen.nachher), textUndGrund(gelesen.vorher));
  assert.deepEqual(textUndGrund(gelesen.nachher).map(({ reason }) => reason), [null, "no-answer", "busy", null, "no-answer"]);
});

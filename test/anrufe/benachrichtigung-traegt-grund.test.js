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

async function beideWege(instanz) {
  return { zustand: await meldungenAusZustand(instanz), speicher: (await instanz.leseSpeicher()).notifications };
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
  const vorher = await beideWege(erster);
  srv = await erster.neustart();
  gelesen = { vorher, nachher: await beideWege(srv) };
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await srv?.stop();
  await modell?.close();
  await gespraeche?.close();
});

function pruefeGruende(meldungen, weg) {
  const mailbox = meldungZu(meldungen, MAILBOX);
  assert.equal(mailbox.body, `Anruf bei ${ZIEL}: ${MAILBOX_SUMME}`, `${weg}: die Benachrichtigung traegt keinen angehaengten Satz`);
  assert.equal(mailbox.reason, null, `${weg}: eine erreichte Mailbox ist kein Fehlergrund`);
  const nichtAngenommen = meldungZu(meldungen, NICHT_ANGENOMMEN);
  assert.ok(nichtAngenommen.body.startsWith(ZIEL), `${weg}: ${nichtAngenommen.body}`);
  assert.ok(!nichtAngenommen.body.includes("Nicht erledigt"), `${weg}: nur der Statustext: ${nichtAngenommen.body}`);
  assert.equal(nichtAngenommen.reason, "no-answer", `${weg}: die Benachrichtigung eines nicht angenommenen Anrufs traegt das Kennwort no-answer`);
  assert.equal(meldungZu(meldungen, BESETZT).reason, "busy", `${weg}: war die Gegenseite besetzt, nennt die Benachrichtigung genau das`);
  const eingehend = meldungZu(meldungen, EINGEHEND);
  assert.equal(eingehend.body, `Anruf von ${ANRUFER}: ${EINGEHEND_SUMME}`);
  assert.equal(eingehend.reason, null, `${weg}: die Benachrichtigung eines eingehenden Anrufs traegt reason null`);
  const eingehendVerpasst = meldungZu(meldungen, EINGEHEND_VERPASST);
  assert.ok(eingehendVerpasst.body.startsWith(ANRUFER), `${weg}: ${eingehendVerpasst.body}`);
  assert.equal(eingehendVerpasst.reason, "no-answer", `${weg}: auch ein nicht angenommener eingehender Anruf nennt seinen Fehlergrund`);
}

test("Kriterium 12: /api/state liefert je Benachrichtigung den Fehlergrund des Anrufs", () => {
  pruefeGruende(gelesen.vorher.zustand, "/api/state");
});

test("Kriterium 12: die Benachrichtigungen im Zustand des Speichers tragen den Fehlergrund des Anrufs", () => {
  pruefeGruende(gelesen.vorher.speicher, "Speicher");
});

test("Kriterium 12: nach dem Neuladen aus Postgres steht der Fehlergrund des Anrufs weiter in /api/state", () => {
  pruefeGruende(gelesen.nachher.zustand, "/api/state nach Neustart");
});

test("Kriterium 12: nach dem Neuladen aus Postgres steht der Fehlergrund des Anrufs weiter im Zustand des Speichers", () => {
  pruefeGruende(gelesen.nachher.speicher, "Speicher nach Neustart");
});

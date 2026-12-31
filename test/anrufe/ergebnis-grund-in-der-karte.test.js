import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";

import { makeJsonMessage, text, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { ausgelieferteWidgets } from "../gemeinsam/hilfe-7235-widgets.js";
import { fachNachDemErgebnis } from "../helpers/anrufkarte-ergebniszeile.js";
import { sprachcodeDerAnweisung } from "../helpers/sprachcode-der-anweisung.js";
import { uebersetzungNachSchema } from "../helpers/uebersetzung-nach-schema.js";
import { mcpPost, readToolResult, seedCall, seedState, toolCall, seedLaufenderAnruf } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const TENANT = seedCall().tenantId;
const ZIEL = "+4915112345678";
const ANGENOMMEN_UM = "2026-01-01T00:00:00.000Z";
const BEENDET_UM = "2026-01-01T00:05:00.000Z";
const PLATZHALTER = /\{[^}]+\}/g;

const ZUSAMMENFASSUNG = "Mailbox erreicht.";

const NUR_MAILBOX_EN = "Only a voicemail box";
const MAILBOX_ANRUF = "call_7882_h2_mailbox";
const ABGEBROCHENER_ANRUF = "call_7882_h2_inhaltspruefung";

const AUF_BAND = [
  { role: "agent", text: "Guten Tag, ich rufe wegen eines Termins an.", at: ANGENOMMEN_UM },
  { role: "caller", text: "Sie sind mit der Mailbox verbunden.", at: ANGENOMMEN_UM },
];

const VON_DER_INHALTSPRUEFUNG_BEENDET = seedCall({
  id: ABGEBROCHENER_ANRUF,
  direction: "outbound",
  language: "de",
  to: ZIEL,
  status: "completed",
  failureReason: "content-guardrail",
  answeredAt: ANGENOMMEN_UM,
  endedAt: BEENDET_UM,
  summary: ZUSAMMENFASSUNG,
  result: { reached: "person", counterpartyAnswer: null, nextSteps: [] },
  transcript: [],
});

const kurzHash = (schluessel) => createHash("sha256").update(schluessel).digest("hex").slice(0, 8);

function uebersetzung(schluessel, sprache) {
  const platzhalter = (schluessel.match(PLATZHALTER) ?? []).join(" ");
  return [`«${sprache}:${kurzHash(schluessel)}»`, platzhalter].filter(Boolean).join(" ");
}

function angefragteSchluessel(anfrage) {
  const inhalt = (anfrage.messages ?? [])
    .map(({ content }) => (typeof content === "string" ? content : (content ?? []).map((teil) => teil?.text ?? "").join("")))
    .join("\n");
  try {
    const wert = JSON.parse(inhalt.slice(inhalt.indexOf("["), inhalt.lastIndexOf("]") + 1));
    return Array.isArray(wert) ? wert.filter((eintrag) => typeof eintrag === "string") : [];
  } catch {
    return [];
  }
}

const ergebnisAnfragen = [];

function antworteWieModell({ body, res }) {
  const anfrage = JSON.parse(body);
  res.setHeader("content-type", "application/json");
  const werkzeug = anfrage.tool_choice?.name ?? anfrage.tools?.[0]?.name;
  if (werkzeug) {
    const sprache = sprachcodeDerAnweisung(anfrage.system);
    const schluessel = angefragteSchluessel(anfrage);
    if (schluessel.includes(NUR_MAILBOX_EN)) ergebnisAnfragen.push(sprache);
    const texte = uebersetzungNachSchema(anfrage, schluessel, (eintrag) => uebersetzung(eintrag, sprache));
    return res.end(JSON.stringify(makeJsonMessage("msg_7882_h2_texte")([toolUse(werkzeug, { texte })])));
  }
  const antwort = JSON.stringify({ summary: ZUSAMMENFASSUNG, actionItems: [], reached: "mailbox" });
  return res.end(JSON.stringify(makeJsonMessage("msg_7882_h2_auswertung")([text(antwort)])));
}

let modell;
let gespraeche;
let srv;
let stand;
const WIDGETS = await ausgelieferteWidgets();

before(async (t) => {
  modell = await starteAnbieterServer((anfrage) => antworteWieModell(anfrage));
  const mailbox = mitGespraech(seedLaufenderAnruf({
    id: MAILBOX_ANRUF,
    goal: "Termin vereinbaren.",
    direction: "outbound",
    language: "de",
    to: ZIEL,
    transcript: AUF_BAND,
  }));
  gespraeche = await starteFertigeGespraeche([mailbox]);
  srv = await starteHermesAufTestdatenbank({
    env: { ...gespraeche.env, ANTHROPIC_BASE_URL: modell.url, ANTHROPIC_API_KEY: "test-7882-h2-key", MCP_UI_ENABLED: "true" },
    seed: seedState({
      tenants: [{ id: TENANT, status: "active", ownerName: "Jonas Beispiel" }],
      settings: { allowSummaries: true },
      calls: [mailbox, VON_DER_INHALTSPRUEFUNG_BEENDET],
    }),
  });
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${MAILBOX_ANRUF}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "completed" }),
  });
  assert.equal(antwort.status, HTTP_OK);
  stand = await srv.warteBis(t, async () => {
    const gelesen = await srv.leseSpeicher();
    return gelesen.notifications.some((m) => m.callId === MAILBOX_ANRUF) && gelesen;
  });
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await srv?.stop();
  await modell?.close();
  await gespraeche?.close();
});

const werkzeug = async (name, args) => readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall(name, args)));

async function karteFuer(callId, sprache) {
  const ergebnis = await werkzeug("get_call_result", { call_id: callId, language: sprache });
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  const [erreicht, ...darunter] = fachNachDemErgebnis(WIDGETS.call, { meta: ergebnis._meta, ergebnis: ergebnis.structuredContent });
  return { ergebnis, erreicht, darunter };
}

test("Kriterium 12 (body): die Benachrichtigung eines Mailbox-Anrufs traegt keinen angehaengten Satz", () => {
  const meldung = stand.notifications.find((m) => m.callId === MAILBOX_ANRUF);
  assert.equal(meldung.body, `Anruf bei ${ZIEL}: ${ZUSAMMENFASSUNG}`, `nur Gegenstelle und Zusammenfassung: ${meldung.body}`);
});

test("Kriterium 4: get_call_result in es liefert die Zusammenfassung in es und reached mailbox, die Karte zeigt beides in es", async () => {
  const { ergebnis, darunter, erreicht } = await karteFuer(MAILBOX_ANRUF, "es");
  const zusammenfassung = uebersetzung(ZUSAMMENFASSUNG, "es");
  assert.equal(ergebnis.structuredContent.result_summary, zusammenfassung, "result_summary ist die Uebersetzung der gespeicherten Zusammenfassung ohne Satz");
  assert.equal(ergebnis.structuredContent.reached, "mailbox");
  assert.deepEqual(darunter, [zusammenfassung], "hinter der Zusammenfassung steht kein Satz dazu, wer erreicht wurde");
  assert.equal(erreicht, uebersetzung(NUR_MAILBOX_EN, "es"), "wer erreicht wurde, steht mit dem Text aus hermes/labels in es da");
});

test("die Karte in de nennt, wer erreicht wurde und dass die Inhaltsprüfung den Anruf beendet hat, ohne das Übersetzungsmodell dafür zu fragen", async () => {
  const { darunter, erreicht } = await karteFuer(ABGEBROCHENER_ANRUF, "de");
  assert.equal(erreicht, "Eine Person");
  assert.deepEqual(darunter, ["Mailbox erreicht. Der Anruf wurde von der Inhaltsprüfung des Sprachdienstes beendet."]);
  assert.ok(!ergebnisAnfragen.includes("de"), `Übersetzungen angefragt für: ${ergebnisAnfragen}`);
});

test("die Karte in fr nennt zu einem Mailbox-Anruf fest die Mailbox, ohne das Übersetzungsmodell dafür zu fragen", async () => {
  const { darunter, erreicht } = await karteFuer(MAILBOX_ANRUF, "fr");
  assert.equal(erreicht, "Seulement une messagerie vocale");
  assert.deepEqual(darunter, [uebersetzung(ZUSAMMENFASSUNG, "fr")]);
  assert.ok(!ergebnisAnfragen.includes("fr"), `Übersetzungen angefragt für: ${ergebnisAnfragen}`);
});

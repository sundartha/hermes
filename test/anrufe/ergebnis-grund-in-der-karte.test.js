import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";

import { makeJsonMessage, text, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { ausgelieferteWidgets } from "../gemeinsam/hilfe-7235-widgets.js";
import { ergebniszeileDerKarte } from "../helpers/anrufkarte-ergebniszeile.js";
import { uebersetzungNachSchema } from "../helpers/uebersetzung-nach-schema.js";
import { mcpPost, readToolResult, seedCall, seedState, toolCall, seedLaufenderAnruf } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const TENANT = seedCall().tenantId;
const ZIEL = "+4915112345678";
const ANGENOMMEN_UM = "2026-01-01T00:00:00.000Z";
const BEENDET_UM = "2026-01-01T00:05:00.000Z";
const PLATZHALTER = /\{[^}]+\}/g;
const SPRACHCODE_IN_ANWEISUNG = /"([a-z]{2,3}(?:-[A-Za-z0-9]+)*)"/;
const LEERRAUM = /\s+/g;

const ZUSAMMENFASSUNG = "Mailbox erreicht.";

const NUR_MAILBOX_EN = "Only a voicemail box";
const ERREICHT = Object.freeze({
  person: { en: "A person", de: "Eine Person", fr: "Une personne" },
  mailbox: { en: NUR_MAILBOX_EN, de: "Nur eine Mailbox", fr: "Seulement une messagerie vocale" },
  niemand: { en: "Nobody", de: "Niemand", fr: "Personne" },
});
const SAETZE = Object.freeze({
  inhaltspruefung: {
    en: "The call was ended by the voice service's content check.",
    de: "Der Anruf wurde von der Inhaltsprüfung des Sprachdienstes beendet.",
    fr: "L'appel a été interrompu par le contrôle de contenu du service vocal.",
  },
  dienstfehler: {
    en: "The voice service ended the call because of an error.",
    de: "Der Sprachdienst hat den Anruf wegen eines Fehlers beendet.",
    fr: "Le service vocal a interrompu l'appel à cause d'une erreur.",
  },
});

const MAILBOX_ANRUF = "call_7882_h2_mailbox";
const kennung = (name) => `call_7882_h2_${name}`;

const AUF_BAND = [
  { role: "agent", text: "Guten Tag, ich rufe wegen eines Termins an.", at: ANGENOMMEN_UM },
  { role: "caller", text: "Sie sind mit der Mailbox verbunden.", at: ANGENOMMEN_UM },
];

const BEENDETE = Object.freeze({
  person: { reached: "person" },
  niemand: { reached: "nobody" },
  inhaltspruefung: { reached: "person", failureReason: "content-guardrail" },
  dienstfehler: { reached: "person", failureReason: "provider-error" },
});

const beendeterAnruf = ([name, { reached, failureReason = null }]) =>
  seedCall({
    id: kennung(name),
    direction: "outbound",
    language: "de",
    to: ZIEL,
    status: "completed",
    failureReason,
    answeredAt: ANGENOMMEN_UM,
    endedAt: BEENDET_UM,
    summary: ZUSAMMENFASSUNG,
    result: { reached, counterpartyAnswer: null, nextSteps: [] },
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

const textDerAnweisung = (system) => (Array.isArray(system) ? system.map((teil) => String(teil?.text ?? "")).join("\n") : String(system ?? ""));

const ergebnisAnfragen = [];

function antworteWieModell({ body, res }) {
  const anfrage = JSON.parse(body);
  res.setHeader("content-type", "application/json");
  const werkzeug = anfrage.tool_choice?.name ?? anfrage.tools?.[0]?.name;
  if (werkzeug) {
    const sprache = SPRACHCODE_IN_ANWEISUNG.exec(textDerAnweisung(anfrage.system))?.[1] ?? "unbekannt";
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
  srv = await starteHermesAufPglite({
    env: { ...gespraeche.env, ANTHROPIC_BASE_URL: modell.url, ANTHROPIC_API_KEY: "test-7882-h2-key", MCP_UI_ENABLED: "true" },
    seed: seedState({
      tenants: [{ id: TENANT, status: "active", ownerName: "Jonas Beispiel" }],
      settings: { allowSummaries: true },
      calls: [mailbox, ...Object.entries(BEENDETE).map(beendeterAnruf)],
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
const einheitlich = (satz) => satz.replace(LEERRAUM, " ");

async function karteFuer(callId, sprache) {
  const ergebnis = await werkzeug("get_call_result", { call_id: callId, language: sprache });
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  const karte = ergebniszeileDerKarte(WIDGETS.call, { meta: ergebnis._meta, ergebnis: ergebnis.structuredContent });
  return { ergebnis, zeile: einheitlich(karte.text), erreicht: einheitlich(karte.erreicht) };
}

test("Kriterium 4: die gespeicherte Zusammenfassung eines Mailbox-Anrufs ist genau die des Modells, ohne angehaengten Satz", async () => {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${MAILBOX_ANRUF}`);
  assert.equal(antwort.status, HTTP_OK);
  const anruf = await antwort.json();
  assert.equal(anruf.summary, ZUSAMMENFASSUNG, `GET /api/calls/<id> liefert die Zusammenfassung ohne Grundsatz: ${anruf.summary}`);
});

test("Kriterium 12 (body): die Benachrichtigung eines Mailbox-Anrufs traegt keinen angehaengten Satz", () => {
  const meldung = stand.notifications.find((m) => m.callId === MAILBOX_ANRUF);
  assert.equal(meldung.body, `Anruf bei ${ZIEL}: ${ZUSAMMENFASSUNG}`, `nur Gegenstelle und Zusammenfassung: ${meldung.body}`);
});

test("Kriterium 4: get_call_result in es liefert die Zusammenfassung in es und reached mailbox, die Karte zeigt beides in es", async () => {
  const { ergebnis, zeile, erreicht } = await karteFuer(MAILBOX_ANRUF, "es");
  const zusammenfassung = uebersetzung(ZUSAMMENFASSUNG, "es");
  assert.equal(ergebnis.structuredContent.result_summary, zusammenfassung, "result_summary ist die Uebersetzung der gespeicherten Zusammenfassung ohne Satz");
  assert.equal(ergebnis.structuredContent.reached, "mailbox");
  assert.equal(zeile, zusammenfassung, "hinter der Zusammenfassung steht kein Satz dazu, wer erreicht wurde");
  assert.equal(erreicht, uebersetzung(NUR_MAILBOX_EN, "es"), "wer erreicht wurde, steht mit dem Text aus hermes/labels in es da");
});

const zusammenfassungIn = (zusammenfassung, sprache) => (sprache === "de" ? zusammenfassung : uebersetzung(zusammenfassung, sprache));

const anrufZu = (name) => (name === "mailbox" ? MAILBOX_ANRUF : kennung(name));

for (const [name, saetze] of Object.entries(SAETZE)) {
  for (const [sprache, satz] of Object.entries(saetze)) {
    test(`die Karte in ${sprache} haengt an die Zusammenfassung den festen Satz „${satz}“ an, ohne das Uebersetzungsmodell dafuer zu fragen`, async () => {
      const { zeile } = await karteFuer(anrufZu(name), sprache);
      assert.equal(zeile, `${zusammenfassungIn(ZUSAMMENFASSUNG, sprache)} ${satz}`);
      assert.ok(!ergebnisAnfragen.includes(sprache), `fuer ${sprache} wird der Bestand ergebnis nicht beim Modell angefragt`);
    });
  }
}

for (const [name, texte] of Object.entries(ERREICHT)) {
  for (const [sprache, erwartet] of Object.entries(texte)) {
    test(`die Karte in ${sprache} nennt als erreicht fest „${erwartet}“, ohne das Uebersetzungsmodell dafuer zu fragen`, async () => {
      const { zeile, erreicht } = await karteFuer(anrufZu(name), sprache);
      assert.equal(erreicht, erwartet);
      assert.equal(zeile, zusammenfassungIn(ZUSAMMENFASSUNG, sprache), "die Zusammenfassung steht allein da");
      assert.ok(!ergebnisAnfragen.includes(sprache), `fuer ${sprache} wird der Bestand ergebnis nicht beim Modell angefragt`);
    });
  }
}

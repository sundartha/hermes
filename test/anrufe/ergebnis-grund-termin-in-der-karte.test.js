import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";

import { maskRestrictedText } from "../../src/sperrdaten/restricted-data.ts";
import { makeJsonMessage, text, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { ausgelieferteWidgets } from "../gemeinsam/hilfe-7235-widgets.js";
import { ergebniszeileDerKarte } from "../helpers/anrufkarte-ergebniszeile.js";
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

const MAILBOX_ZUSAMMENFASSUNG = "Mailbox erreicht.";
const TERMIN_ZUSAMMENFASSUNG = "Termin steht.";
const TERMIN_AM = "2026-12-20T15:00";
const TERMIN_NUR_DATUM = "2026-12-20";
const BESTAETIGERIN = "Frau Lehmann";
const IBAN = "DE89 3704 0044 0532 0130 00";
const KARTENNUMMER = "4111 1111 1111 1111";

const MAILBOX_SATZ_EN = "Not done: only a voicemail box was reached, no person.";
const MAILBOX_SATZ = {
  de: "Nicht erledigt: Erreicht wurde nur eine Mailbox, keine Person.",
  fr: "Non effectué : seule une messagerie vocale a été atteinte, aucune personne.",
};
const TERMIN_OFFEN = {
  de: "Zum Termin wurde nichts bestätigt. Nächster Schritt: den Stand direkt bei der Gegenseite klären.",
  fr: "Rien n'a été confirmé pour le rendez-vous. Prochaine étape : vérifier la situation directement auprès de votre interlocuteur.",
};

const MAILBOX_ANRUF = "call_7882_h2_mailbox";
const kennung = (name) => `call_7882_h2_${name}`;

const AUF_BAND = [
  { role: "agent", text: "Guten Tag, ich rufe wegen eines Termins an.", at: ANGENOMMEN_UM },
  { role: "caller", text: "Sie sind mit der Mailbox verbunden.", at: ANGENOMMEN_UM },
];

function ergebnisMitTermin({ bestaetigt, at = TERMIN_AM, confirmedBy = BESTAETIGERIN }) {
  return {
    outcome: null,
    commitments: [],
    counterpartyCommitments: [],
    openPoints: [],
    nextStep: null,
    nextSteps: [],
    facts: [],
    reached: "person",
    counterpartyAnswer: bestaetigt ? { kind: "agreed", text: "Der Termin steht." } : null,
    counterparty: { appointment: { at, confirmedBy } },
  };
}

const TERMINE = Object.freeze({
  bestaetigt: { bestaetigt: true },
  nurDatum: { bestaetigt: true, at: TERMIN_NUR_DATUM },
  ohneName: { bestaetigt: true, confirmedBy: null },
  offen: { bestaetigt: false },
  iban: { bestaetigt: true, confirmedBy: IBAN },
  kartennummer: { bestaetigt: true, confirmedBy: KARTENNUMMER },
  eingehend: { bestaetigt: true, direction: "inbound" },
});

const terminAnruf = ([name, termin]) =>
  seedCall({
    id: kennung(name),
    direction: termin.direction ?? "outbound",
    language: "de",
    to: ZIEL,
    status: "completed",
    answeredAt: ANGENOMMEN_UM,
    endedAt: BEENDET_UM,
    summary: TERMIN_ZUSAMMENFASSUNG,
    objectiveAchieved: true,
    result: ergebnisMitTermin(termin),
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
    if (schluessel.includes(MAILBOX_SATZ_EN)) ergebnisAnfragen.push(sprache);
    const texte = Object.fromEntries(schluessel.map((eintrag) => [eintrag, uebersetzung(eintrag, sprache)]));
    return res.end(JSON.stringify(makeJsonMessage("msg_7882_h2_texte")([toolUse(werkzeug, { texte })])));
  }
  const antwort = JSON.stringify({ summary: MAILBOX_ZUSAMMENFASSUNG, actionItems: [], reached: "mailbox" });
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
      calls: [mailbox, ...Object.entries(TERMINE).map(terminAnruf)],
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
const textAnDasModell = (ergebnis) => ergebnis.content.map((teil) => teil.text).join("\n");
const einheitlich = (satz) => satz.replace(LEERRAUM, " ");

async function karteFuer(callId, sprache) {
  const ergebnis = await werkzeug("get_call_result", { call_id: callId, language: sprache });
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  const karte = ergebniszeileDerKarte(WIDGETS.call, { meta: ergebnis._meta, ergebnis: ergebnis.structuredContent });
  return { ergebnis, zeile: einheitlich(karte.text) };
}

test("Kriterium 4: die gespeicherte Zusammenfassung eines Mailbox-Anrufs ist genau die des Modells, ohne angehaengten Satz", async () => {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${MAILBOX_ANRUF}`);
  assert.equal(antwort.status, HTTP_OK);
  const anruf = await antwort.json();
  assert.equal(anruf.summary, MAILBOX_ZUSAMMENFASSUNG, `GET /api/calls/<id> liefert die Zusammenfassung ohne Grundsatz: ${anruf.summary}`);
});

test("Kriterium 12 (body): die Benachrichtigung eines Mailbox-Anrufs traegt keinen angehaengten Satz", () => {
  const meldung = stand.notifications.find((m) => m.callId === MAILBOX_ANRUF);
  assert.equal(meldung.body, `Anruf bei ${ZIEL}: ${MAILBOX_ZUSAMMENFASSUNG}`, `nur Gegenstelle und Zusammenfassung: ${meldung.body}`);
});

test("Kriterium 4: get_call_result in es liefert die Zusammenfassung in es und den Grund als Kennwort, die Karte haengt den Grundsatz in es an", async () => {
  const { ergebnis, zeile } = await karteFuer(MAILBOX_ANRUF, "es");
  const zusammenfassung = uebersetzung(MAILBOX_ZUSAMMENFASSUNG, "es");
  assert.equal(ergebnis.structuredContent.result_summary, zusammenfassung, "result_summary ist die Uebersetzung der gespeicherten Zusammenfassung ohne Satz");
  assert.equal(ergebnis.structuredContent.result_reason, "mailbox");
  assert.equal(zeile, `${zusammenfassung} ${uebersetzung(MAILBOX_SATZ_EN, "es")}`, `die Karte zeigt Zusammenfassung und Grundsatz aus hermes/labels in es: ${zeile}`);
});

const zusammenfassungIn = (zusammenfassung, sprache) => (sprache === "de" ? zusammenfassung : uebersetzung(zusammenfassung, sprache));

for (const sprache of ["de", "fr"]) {
  test(`Kriterium 6: die Karte in ${sprache} zeigt den geprueften Grundsatz und den offenen Termin, ohne das Uebersetzungsmodell fuer den Bestand ergebnis`, async () => {
    for (const durchgang of [1, 2]) {
      const mailbox = await karteFuer(MAILBOX_ANRUF, sprache);
      assert.equal(mailbox.zeile, `${zusammenfassungIn(MAILBOX_ZUSAMMENFASSUNG, sprache)} ${MAILBOX_SATZ[sprache]}`, `Durchgang ${String(durchgang)}: Grundsatz in ${sprache}: ${mailbox.zeile}`);
      const offen = await karteFuer(kennung("offen"), sprache);
      assert.equal(offen.zeile, `${zusammenfassungIn(TERMIN_ZUSAMMENFASSUNG, sprache)} ${TERMIN_OFFEN[sprache]}`, `Durchgang ${String(durchgang)}: offener Termin in ${sprache}: ${offen.zeile}`);
      assert.deepEqual(ergebnisAnfragen.filter((angefragt) => angefragt === sprache), [], `fuer ${sprache} wird der Bestand ergebnis nicht beim Modell angefragt`);
    }
  });
}

test("Kriterium 5: get_call_result liefert den bestaetigten Termin als Daten, auch im Text an das Modell", async () => {
  const ergebnis = await werkzeug("get_call_result", { call_id: kennung("bestaetigt"), language: "de" });
  assert.deepEqual(ergebnis.structuredContent.appointment, { confirmed: true, at: TERMIN_AM, confirmed_by: BESTAETIGERIN });
  assert.equal(ergebnis.structuredContent.result_summary, TERMIN_ZUSAMMENFASSUNG, "result_summary traegt keinen angehaengten Terminsatz");
  const modelltext = textAnDasModell(ergebnis);
  assert.ok(modelltext.includes(`"confirmed_by":"${BESTAETIGERIN}"`), `der Text an das Modell nennt den Termin: ${modelltext}`);
  assert.ok(modelltext.includes(`"at":"${TERMIN_AM}"`), `der Text an das Modell nennt den Zeitpunkt: ${modelltext}`);
});

const TERMINSAETZE = Object.freeze([
  ["bestaetigt", "de", `Bestätigt von ${BESTAETIGERIN}. Datum des Termins: 20.12.2026. Uhrzeit: 15:00.`],
  ["bestaetigt", "en", `Confirmed by ${BESTAETIGERIN}. Appointment date: Dec 20, 2026. Time: 3:00 PM.`],
  ["nurDatum", "de", `Bestätigt von ${BESTAETIGERIN}. Datum des Termins: 20.12.2026. Uhrzeit: nicht genannt.`],
  ["ohneName", "de", "Bestätigt von der Gegenseite. Datum des Termins: 20.12.2026. Uhrzeit: 15:00."],
  ["offen", "de", TERMIN_OFFEN.de],
]);

for (const [name, sprache, satz] of TERMINSAETZE) {
  test(`Kriterium 5: die Karte zeigt fuer den Termin ${name} in ${sprache} "${satz}"`, async () => {
    const { zeile } = await karteFuer(kennung(name), sprache);
    assert.equal(zeile, `${zusammenfassungIn(TERMIN_ZUSAMMENFASSUNG, sprache)} ${satz}`, `Terminsatz in ${sprache} aus appointment: ${zeile}`);
  });
}

test("Kriterium 5: ein eingehender Anruf liefert appointment null", async () => {
  const ergebnis = await werkzeug("get_call_result", { call_id: kennung("eingehend"), language: "de" });
  assert.ok("appointment" in ergebnis.structuredContent, "das Feld appointment ist da");
  assert.equal(ergebnis.structuredContent.appointment, null);
});

for (const [name, wert] of [["iban", IBAN], ["kartennummer", KARTENNUMMER]]) {
  test(`Kriterium 8: confirmed_by mit ${name} steht in appointment maskiert wie in der Zusammenfassung`, async () => {
    const ergebnis = await werkzeug("get_call_result", { call_id: kennung(name), language: "de" });
    assert.equal(ergebnis.structuredContent.appointment?.confirmed_by, maskRestrictedText(wert), "confirmed_by ist maskiert");
  });
}

test("Kriterium 8: eine Kartennummer in confirmed_by steht weder im Ergebnis noch im Text an das Modell", async () => {
  const ergebnis = await werkzeug("get_call_result", { call_id: kennung("kartennummer"), language: "de" });
  assert.ok(ergebnis.structuredContent.appointment, "der Termin kommt als Daten");
  assert.ok(!JSON.stringify(ergebnis.structuredContent).includes(KARTENNUMMER), "keine Kartennummer im Ergebnis");
  assert.ok(!textAnDasModell(ergebnis).includes(KARTENNUMMER), "keine Kartennummer im Text an das Modell");
});

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { makeJsonMessage, text } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { ausgelieferteWidgets } from "../gemeinsam/hilfe-7235-widgets.js";
import { ergebniszeileDerKarte } from "../helpers/anrufkarte-ergebniszeile.js";
import { mcpPost, readToolResult, seedCall, seedState, toolCall, seedLaufenderAnruf } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const speicherStand = (t, srv, genug) =>
  srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    return genug(stand) ? stand : null;
  });

const ZEITGRENZE_MS = 120_000;
const TENANT = seedCall().tenantId;
const KURZ = "Kurz.";

const ANTWORT = "Weber am Apparat, Dienstag passt.";
const AGENT = { role: "agent", text: "Guten Tag, Jonas hat mich um einen Termin gebeten." };
const ZUSAGE = [AGENT, { role: "caller", text: ANTWORT }];

const TERMIN = { appointment_task: true, appointment_at: "2026-12-08T10:00", confirmed_by: "Weber" };
const BESTAETIGT = { objective_achieved: true, counterparty_answer: { kind: "agreed", text: "Der Termin steht.", quote: "Dienstag passt" } };

const OFFEN = {
  de: "Zum Termin wurde nichts bestätigt. Nächster Schritt: den Stand direkt bei der Gegenseite klären.",
  fr: "Rien n'a été confirmé pour le rendez-vous. Prochaine étape : vérifier la situation directement auprès de votre interlocuteur.",
  en: "Nothing was confirmed about the appointment. Next step: check the status directly with the other side.",
};

const bestaetigt = (modell, satz, weitere = {}) => ({ modell: { ...BESTAETIGT, ...TERMIN, ...modell }, satz, ...weitere });
const OHNE_ANGABEN = { appointment_at: null, confirmed_by: null };
const MIT_WEBER_DE = "Bestätigt von Weber. Datum des Termins: 08.12.2026. Uhrzeit: 10:00.";
const OHNE_NAMEN_DE = "Bestätigt von der Gegenseite. Datum des Termins: 08.12.2026. Uhrzeit: 10:00.";

const FAELLE = {
  bestaetigtDe: bestaetigt({}, MIT_WEBER_DE),
  bestaetigtFr: bestaetigt({}, "Confirmé par Weber. Date du rendez-vous : 8 déc. 2026. Heure : 10:00.", { sprache: "fr" }),
  bestaetigtEn: bestaetigt({}, "Confirmed by Weber. Appointment date: Dec 8, 2026. Time: 10:00 AM.", { sprache: "en" }),
  ohneAngabenDe: bestaetigt(OHNE_ANGABEN, "Bestätigt von der Gegenseite. Datum des Termins: nicht genannt. Uhrzeit: nicht genannt."),
  ohneAngabenFr: bestaetigt(OHNE_ANGABEN, "Confirmé par votre interlocuteur. Date du rendez-vous : non précisée. Heure : non précisée.", {
    sprache: "fr",
  }),
  ohneAngabenEn: bestaetigt(OHNE_ANGABEN, "Confirmed by the other side. Appointment date: not stated. Time: not stated.", {
    sprache: "en",
  }),
  nurDatum: bestaetigt(
    { appointment_at: "2026-12-08" },
    "Bestätigt von Weber. Datum des Termins: 08.12.2026. Uhrzeit: nicht genannt.",
  ),
  unmoeglichesDatum: bestaetigt(
    { appointment_at: "2026-02-30T10:00" },
    "Bestätigt von Weber. Datum des Termins: nicht genannt. Uhrzeit: nicht genannt.",
  ),
  mitZeitzone: bestaetigt(
    { appointment_at: "2026-12-08T23:30-05:00" },
    "Bestätigt von Weber. Datum des Termins: 08.12.2026. Uhrzeit: 23:30.",
    { ohneKarte: true },
  ),
  nameMitLeerraum: bestaetigt({ confirmed_by: "  Weber  " }, MIT_WEBER_DE),
  erfundenerName: bestaetigt({ confirmed_by: "Schulz" }, OHNE_NAMEN_DE),
  nameNurVomAssistenten: bestaetigt({ confirmed_by: "Jonas" }, OHNE_NAMEN_DE),
  offenDe: { modell: { objective_achieved: true, ...TERMIN }, satz: OFFEN.de },
  offenFr: { modell: { objective_achieved: true, ...TERMIN }, satz: OFFEN.fr, sprache: "fr" },
  offenEn: { modell: { objective_achieved: true, ...TERMIN }, satz: OFFEN.en, sprache: "en" },
  nurMenue: {
    transcript: [AGENT],
    modell: TERMIN,
    satz: `Nicht erledigt: Erreicht wurde nur eine Menü-Ansage, keine Person. ${OFFEN.de}`,
    ohneKarte: true,
  },
  abgelehnt: {
    modell: { ...TERMIN, counterparty_answer: { kind: "declined", text: "Es gibt keinen Termin.", quote: "Dienstag passt" } },
    satz: `Nicht erledigt: Die Gegenseite hat abgelehnt. ${OFFEN.de}`,
  },
  keinTerminauftrag: bestaetigt({ appointment_task: false }, null),
  karteOhneUrteil: { modell: { outcome: "Auskunft erhalten." }, satz: null },
  terminAlsText: bestaetigt({ appointment_task: "true" }, null),
  eingehend: bestaetigt({}, null, { direction: "inbound" }),
};

const marke = (name) => `Auftrag ${name}.`;
const kennung = (name) => `call_4059_termin_${name}`;
const erwartet = (fall) => [KURZ, fall.satz].filter(Boolean).join(" ");
const einheitlich = (satz) => satz.replace(/\s+/g, " ");

const UEBERSETZUNGSAUFTRAG = "You translate the fixed texts";

let modell;
let gespraeche;
let srv;
let stand;

function antworteWieModell({ body, res, vermerke }) {
  vermerke(String(JSON.parse(body).system));
  const name = Object.keys(FAELLE).find((key) => body.includes(marke(key)));
  const antwort = JSON.stringify({ summary: KURZ, actionItems: [], ...FAELLE[name]?.modell });
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(makeJsonMessage("msg_4059_termin")([text(antwort)])));
}

const abgeschlossen = ([name, fall]) =>
  mitGespraech(seedLaufenderAnruf({
    id: kennung(name),
    goal: marke(name),
    direction: fall.direction ?? "outbound",
    language: fall.sprache ?? "de",
    transcript: (fall.transcript ?? ZUSAGE).map((zeile) => ({ ...zeile, at: "2026-01-01T00:00:00.000Z" })),
  }));

before(async (t) => {
  modell = await starteAnbieterServer((anfrage) => antworteWieModell(anfrage));
  const calls = Object.entries(FAELLE).map(abgeschlossen);
  gespraeche = await starteFertigeGespraeche(calls);
  srv = await starteHermesAufPglite({
    env: { ...gespraeche.env, ANTHROPIC_BASE_URL: modell.url, ANTHROPIC_API_KEY: "test-4059-key" },
    seed: seedState({
      tenants: [{ id: TENANT, status: "active", ownerName: "Jonas Beispiel" }],
      settings: { allowSummaries: true },
      calls,
    }),
  });
  for (const call of calls) {
    await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${call.id}`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: "completed" }),
    });
  }
  stand = await speicherStand(t, srv, (s) => calls.every((c) => s.notifications.some((m) => m.callId === c.id)));
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await srv?.stop();
  await modell?.close();
  await gespraeche?.close();
});

const WIDGETS = await ausgelieferteWidgets();
const werkzeug = async (name, args) => readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall(name, args)));

for (const [name, fall] of Object.entries(FAELLE)) {
  test(`Terminsatz 4059: ${name}`, () => {
    const call = stand.calls.find((c) => c.id === kennung(name));
    const hinweis = stand.notifications.find((n) => n.callId === call.id);
    assert.equal(call.summary, KURZ, `die gespeicherte Zusammenfassung traegt keinen angehaengten Satz: ${call.summary}`);
    assert.ok(hinweis.body.endsWith(`: ${KURZ}`), `die Benachrichtigung traegt keinen angehaengten Satz: ${hinweis.body}`);
  });

  if (fall.ohneKarte) continue;
  test(`Terminsatz 4059: ${name} steht in der Karte`, async () => {
    const ergebnis = await werkzeug("get_call_result", { call_id: kennung(name), language: fall.sprache ?? "de" });
    assert.equal(ergebnis.structuredContent.result_summary, KURZ, "result_summary traegt keinen angehaengten Satz");
    const karte = ergebniszeileDerKarte(WIDGETS.call, { meta: ergebnis._meta, ergebnis: ergebnis.structuredContent });
    assert.equal(einheitlich(karte.text), erwartet(fall), `die Karte setzt Grund- und Terminsatz aus result_reason und appointment zusammen: ${karte.text}`);
  });
}

test("Terminsatz 4059: get_call_result liefert den Termin mit Datum, Uhrzeit und Bestaetiger als Daten", async () => {
  const { structuredContent } = await werkzeug("get_call_result", { call_id: kennung("bestaetigtDe"), language: "de" });
  assert.equal(structuredContent.result_state, "done_confirmed");
  assert.equal(structuredContent.result_summary, KURZ);
  assert.deepEqual(structuredContent.appointment, { confirmed: true, at: TERMIN.appointment_at, confirmed_by: TERMIN.confirmed_by });
});

test("Terminsatz 4059: der Auswertungsauftrag fragt Terminauftrag, Zeitpunkt und bestaetigende Person ab", () => {
  const auswertungsauftraege = modell.anfragen.filter((auftrag) => !auftrag.startsWith(UEBERSETZUNGSAUFTRAG));
  assert.ok(auswertungsauftraege.length > 0);
  for (const auftrag of auswertungsauftraege) {
    assert.ok(auftrag.includes('"appointment_task" (true nur, wenn der Auftrag einen Termin betrifft'), auftrag);
    assert.ok(auftrag.includes('"appointment_at" (Datum und Uhrzeit'), auftrag);
    assert.ok(auftrag.includes('"confirmed_by" (Name der bestaetigenden Person'), auftrag);
  }
});

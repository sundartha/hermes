import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { mcpPost, readToolResult, seedCall, seedState, toolCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const ANGENOMMEN_VOR_S = 20;
const ZUSAMMENFASSUNG = "Termin am Dienstag um 14 Uhr vereinbart.";
const AUFGABE = "Termin am Dienstag in den Kalender eintragen";
const KUNDE_OHNE_ZUSAMMENFASSUNG = "t_ohne_zusammenfassung";
const AUFBEWAHRUNG_TAGE = 30;

const MODELL_URTEIL = {
  summary: ZUSAMMENFASSUNG,
  next_steps: [{ who: "customer", what: AUFGABE, until: null }],
  reached: "person",
  counterparty_answer: null,
};

const modellAnfragen = [];
const modellServer = http.createServer((anfrage, antwort) => {
  const teile = [];
  anfrage.on("data", (teil) => teile.push(teil));
  anfrage.on("end", () => {
    modellAnfragen.push(Buffer.concat(teile).toString());
    antwort.setHeader("content-type", "application/json");
    antwort.end(JSON.stringify({
      id: "msg_8555_zusammenfassung",
      type: "message",
      role: "assistant",
      model: "claude-haiku-4-5",
      content: [{ type: "text", text: JSON.stringify(MODELL_URTEIL) }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 20, output_tokens: 30 },
    }));
  });
});
await new Promise((bereit) => modellServer.listen(0, "127.0.0.1", bereit));
after(() => new Promise((zu) => modellServer.close(zu)));

const zeilenFuer = (name) => [
  { role: "agent", text: "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel." },
  { role: "caller", text: `Praxis Dr. ${name}, Dienstag 14 Uhr passt.` },
  { role: "agent", text: "Danke, dann ist Dienstag 14 Uhr eingetragen." },
];
const modellAufrufeZu = (name) => modellAnfragen.filter((anfrage) => anfrage.includes(`Praxis Dr. ${name},`)).length;

const ZEILEN_SQL = "SELECT count(*)::int AS zeilen FROM transcript_segment WHERE call_id = $1";
const ABSCHLUSS_SQL = `SELECT summary, objective_achieved, result, transcript_closed_at,
  (SELECT count(*)::int FROM transcript_segment s WHERE s.call_id = c.id) AS zeilen,
  (SELECT count(*)::int FROM action_item a WHERE a.call_id = c.id) AS aufgaben
  FROM call c WHERE c.id = $1`;
const HALBFERTIG_SQL = `SELECT count(*)::int AS anzahl FROM call c
  WHERE c.summary IS NOT NULL AND c.transcript_closed_at IS NULL
  AND EXISTS (SELECT 1 FROM transcript_segment s WHERE s.call_id = c.id)`;
const ZUSAMMENFASSUNGEN_AUS_SQL = `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
  VALUES ($1, 'Hermes', '', false, false, false, false, false)
  ON CONFLICT (tenant_id) DO UPDATE SET allow_summaries = false`;

const callId = (name) => `call_8555_${name}`;

function laufenderAnruf(name, angaben = {}) {
  const angenommenUm = isoVor(ANGENOMMEN_VOR_S);
  return mitGespraech(seedCall({
    id: callId(name),
    direction: "outbound",
    status: "active",
    goal: "Termin vereinbaren",
    startedAt: angenommenUm,
    answeredAt: angenommenUm,
    maxDurationS: 3600,
    transcript: zeilenFuer(name).map((zeile) => ({ ...zeile, at: angenommenUm })),
    ...angaben,
  }));
}

async function beende(srv, name) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId(name)}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "completed" }),
  });
  assert.equal(antwort.status, HTTP_OK);
  await srv.hintergrund.abwarten();
}

const abschlussVon = async (srv, name) => (await srv.sql(ABSCHLUSS_SQL, [callId(name)])).rows[0];
async function zeilenVon(srv, name) {
  const { rows } = await srv.sql(ZEILEN_SQL, [callId(name)]);
  return rows[0].zeilen;
}

async function halbfertigeAnrufe(srv) {
  const { rows } = await srv.sql(HALBFERTIG_SQL);
  return rows[0].anzahl;
}

async function ergebnisVon(srv, name) {
  const antwort = await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("get_call_result", { call_id: callId(name), language: "de" }));
  return (await readToolResult(antwort)).structuredContent;
}

const hatZusammenfassungsMeldung = (stand, name) => stand.notifications.some((eintrag) => eintrag.callId === callId(name));

const mitZusammenfassung = (srv, t, name) =>
  srv.warteBis(t, async () => {
    const gelesen = await srv.leseSpeicher();
    return hatZusammenfassungsMeldung(gelesen, name) && gelesen;
  });
const meldungenZu = (stand, name) => stand.notifications.filter((eintrag) => eintrag.callId === callId(name)).map(({ title, body }) => ({ title, body }));

let srv;
let vorDemNeustart;

before(async (t) => {
  const anrufe = [
    ...["Normal", "Abbruch", "Zweimal"].map((name) => laufenderAnruf(name)),
    laufenderAnruf("Ohne", { tenantId: KUNDE_OHNE_ZUSAMMENFASSUNG }),
  ];
  const gespraeche = await starteFertigeGespraeche(anrufe);
  t.after(() => gespraeche.close());
  srv = await starteHermesAufTestdatenbank({
    env: {
      ...gespraeche.env,
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${modellServer.address().port}`,
      RETENTION_DAYS: String(AUFBEWAHRUNG_TAGE),
    },
    seed: seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }, { id: KUNDE_OHNE_ZUSAMMENFASSUNG, status: "active", ownerName: "Ohne Zusammenfassung" }],
      calls: anrufe,
    }),
  });
  await srv.sql(ZUSAMMENFASSUNGEN_AUS_SQL, [KUNDE_OHNE_ZUSAMMENFASSUNG]);
  const loeschen = await stoereDatenbank(t, (...abfrage) => srv.sql(...abfrage), { tabelle: "transcript_segment", bei: "DELETE", wenn: `OLD.call_id = '${callId("Abbruch")}'` });
  t.after(() => srv.stop());

  await beende(srv, "Abbruch");
  await srv.warteBis(t, async () => (await loeschen.treffer()) > 0 || hatZusammenfassungsMeldung(await srv.leseSpeicher(), "Abbruch"));
  await beende(srv, "Zweimal");
  const stand = await mitZusammenfassung(srv, t, "Zweimal");
  vorDemNeustart = { meldungen: meldungenZu(stand, "Zweimal"), modellAufrufe: modellAufrufeZu("Zweimal") };
  srv = await srv.neustart();
}, { timeout: ZEITGRENZE_MS });

test("#8555 K2.1: normaler Anruf, Zusammenfassung gespeichert -> kein Transkript mehr, get_call_result zeigt die Zusammenfassung, die Aufgabe steht im Posteingang", { timeout: ZEITGRENZE_MS }, async (t) => {
  await beende(srv, "Normal");
  const stand = await mitZusammenfassung(srv, t, "Normal");
  assert.equal(await zeilenVon(srv, "Normal"), 0, "nach der gespeicherten Zusammenfassung liegt kein Transkript mehr in Hermes");
  const ergebnis = await ergebnisVon(srv, "Normal");
  assert.equal(ergebnis.result_summary, ZUSAMMENFASSUNG, "get_call_result zeigt die gespeicherte Zusammenfassung");
  assert.deepEqual(
    stand.actionItems.filter((aufgabe) => aufgabe.callId === callId("Normal")).map(({ text, type, done }) => ({ text, type, done })),
    [{ text: AUFGABE, type: "todo", done: false }],
    "die Aufgabe aus der Zusammenfassung steht offen im Posteingang",
  );
});

test("#8555 K2.2: normaler Anruf, Zusammenfassungen für den Kunden aus -> das Transkript ist nach dem Abschluss gelöscht", { timeout: ZEITGRENZE_MS }, async (t) => {
  await beende(srv, "Ohne");

  const zustand = await srv.warteBis(t, async () => {
    const gelesen = await abschlussVon(srv, "Ohne");
    return gelesen.transcript_closed_at !== null && gelesen;
  });
  assert.equal(zustand.zeilen, 0, "ohne Zusammenfassung löscht der Abschluss das Transkript");
  assert.equal(zustand.summary, null);
});

test("#8555 K2.3: scheitert beim Abschluss das Löschen des Transkripts, steht nach dem Neustart keine Zusammenfassung und das Transkript ist vollständig da", { timeout: ZEITGRENZE_MS }, async () => {
  const zustand = await abschlussVon(srv, "Abbruch");
  assert.equal(zustand.zeilen, zeilenFuer("Abbruch").length, "das Transkript ist nach dem Neustart vollständig da");
  assert.deepEqual(
    { summary: zustand.summary, objective_achieved: zustand.objective_achieved, result: zustand.result, aufgaben: zustand.aufgaben },
    { summary: null, objective_achieved: null, result: null, aufgaben: 0 },
    "Zusammenfassung, Bewertung und Aufgaben stehen nur zusammen mit dem gelöschten Transkript in der Datenbank, nie ohne",
  );
  assert.equal(zustand.transcript_closed_at, null);
  assert.equal(await halbfertigeAnrufe(srv), 0, "kein Anruf hat Zusammenfassung und Transkript ohne transcript_closed_at");
});

test("#8555: ein zweites Ende desselben Anrufs nach einem Neustart meldet den gelungenen Anruf nicht als gescheitert und fasst ihn nicht neu zusammen", { timeout: ZEITGRENZE_MS }, async () => {
  assert.equal(vorDemNeustart.modellAufrufe, 1, "Vorbedingung: das erste Ende hat das Modell einmal aufgerufen");

  await beende(srv, "Zweimal");

  assert.deepEqual(
    meldungenZu(await srv.leseSpeicher(), "Zweimal"),
    vorDemNeustart.meldungen,
    "das zweite Ende schickt dem Kunden keine weitere Meldung, schon gar nicht eine Fehlschlag-Meldung für einen gelungenen Anruf",
  );
  assert.equal(modellAufrufeZu("Zweimal"), 1, "das zweite Ende ruft das Modell nicht noch einmal auf");
  const zustand = await abschlussVon(srv, "Zweimal");
  assert.deepEqual(
    { summary: zustand.summary, aufgaben: zustand.aufgaben, zeilen: zustand.zeilen },
    { summary: ZUSAMMENFASSUNG, aufgaben: 1, zeilen: 0 },
    "Zusammenfassung und Aufgabe bleiben unverändert, das Transkript bleibt gelöscht",
  );
  assert.equal((await ergebnisVon(srv, "Zweimal")).result_summary, ZUSAMMENFASSUNG);
});

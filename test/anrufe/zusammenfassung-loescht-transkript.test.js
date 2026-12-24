import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";

import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mcpPost, readToolResult, seedCall, seedState, toolCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const ANGENOMMEN_VOR_S = 20;
const ZUSAMMENFASSUNG = "Termin am Dienstag um 14 Uhr vereinbart.";
const AUFGABE = "Termin am Dienstag in den Kalender eintragen";
const LOESCHEN_GESPERRT = "Loeschen gesperrt 8555";
const AUFBEWAHRUNG_TAGE = 30;

const MODELL_URTEIL = {
  summary: ZUSAMMENFASSUNG,
  actionItems: [AUFGABE],
  objective_achieved: true,
  outcome: "Termin am Dienstag um 14 Uhr.",
  commitments: [],
  counterparty_commitments: [],
  open_points: [],
  next_step: null,
  facts: [],
};

let modellAufrufe = 0;
const modellServer = http.createServer((anfrage, antwort) => {
  modellAufrufe += 1;
  anfrage.resume();
  anfrage.on("end", () => {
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

const ZEILEN = [
  { role: "agent", text: "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel." },
  { role: "caller", text: "Praxis Dr. Beispiel, Dienstag 14 Uhr passt." },
  { role: "agent", text: "Danke, dann ist Dienstag 14 Uhr eingetragen." },
];

const ZEILEN_SQL = "SELECT count(*)::int AS zeilen FROM transcript_segment WHERE call_id = $1";
const ABSCHLUSS_SQL = `SELECT summary, objective_achieved, result, transcript_closed_at,
  (SELECT count(*)::int FROM transcript_segment s WHERE s.call_id = c.id) AS zeilen,
  (SELECT count(*)::int FROM action_item a WHERE a.call_id = c.id) AS aufgaben
  FROM call c WHERE c.id = $1`;
const HALBFERTIG_SQL = `SELECT count(*)::int AS anzahl FROM call c
  WHERE c.summary IS NOT NULL AND c.transcript_closed_at IS NULL
  AND EXISTS (SELECT 1 FROM transcript_segment s WHERE s.call_id = c.id)`;
const LOESCHEN_GESPERRT_FUNKTION_SQL = `CREATE FUNCTION transkript_loeschen_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION '${LOESCHEN_GESPERRT}'; END $$ LANGUAGE plpgsql`;
const LOESCHEN_GESPERRT_TRIGGER_SQL = `CREATE TRIGGER transkript_loeschen_gesperrt BEFORE DELETE ON transcript_segment
  FOR EACH ROW EXECUTE FUNCTION transkript_loeschen_gesperrt()`;

const callId = (name) => `call_8555_${name}`;

function beendeterAnruf(name, { diagnostic = false } = {}) {
  const angenommenUm = isoVor(ANGENOMMEN_VOR_S);
  return seedCall({
    id: callId(name),
    direction: "outbound",
    status: "active",
    goal: "Termin vereinbaren",
    startedAt: angenommenUm,
    answeredAt: angenommenUm,
    maxDurationS: 3600,
    diagnostic,
    transcript: ZEILEN.map((zeile) => ({ ...zeile, at: angenommenUm })),
  });
}

async function starte(name, { allowSummaries = true, diagnostic = false } = {}) {
  return starteHermesAufPglite({
    env: {
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${modellServer.address().port}`,
      RETENTION_DAYS: String(AUFBEWAHRUNG_TAGE),
      ...(diagnostic ? { DIAGNOSTIC_RETENTION_DAYS: "7" } : {}),
    },
    seed: seedState({ settings: { allowSummaries }, calls: [beendeterAnruf(name, { diagnostic })] }),
  });
}

async function beende(srv, name) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId(name)}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "completed" }),
  });
  assert.equal(antwort.status, HTTP_OK);
  await srv.abschlussAbwarten();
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

const MIT_ZUSAMMENFASSUNG = [
  ["normaler Anruf", "normal", {}],
  ["Anruf an die eigene Nummer (bisher Diagnose-Anruf)", "eigene", { diagnostic: true }],
];

for (const [beschreibung, name, optionen] of MIT_ZUSAMMENFASSUNG) {
  test(`#8555 K2.1: ${beschreibung}, Zusammenfassung gespeichert -> kein Transkript mehr, get_call_result zeigt die Zusammenfassung, die Aufgabe steht im Posteingang`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const srv = await starte(name, optionen);
    try {
      await beende(srv, name);
      const stand = await srv.warteBis(t, async () => {
        const gelesen = await srv.leseSpeicher();
        return hatZusammenfassungsMeldung(gelesen, name) && gelesen;
      });
      assert.equal(await zeilenVon(srv, name), 0, "nach der gespeicherten Zusammenfassung liegt kein Transkript mehr in Hermes");
      const ergebnis = await ergebnisVon(srv, name);
      assert.equal(ergebnis.result_summary, ZUSAMMENFASSUNG, "get_call_result zeigt die gespeicherte Zusammenfassung");
      assert.deepEqual(
        stand.actionItems.filter((aufgabe) => aufgabe.callId === callId(name)).map((aufgabe) => aufgabe.text),
        [AUFGABE],
        "die Aufgabe aus der Zusammenfassung steht im Posteingang",
      );
    } finally {
      await srv.stop();
    }
  });
}

const OHNE_ZUSAMMENFASSUNG = [
  ["normaler Anruf", "aus_normal", {}],
  ["Anruf an die eigene Nummer (bisher Diagnose-Anruf)", "aus_eigene", { diagnostic: true }],
];

for (const [beschreibung, name, optionen] of OHNE_ZUSAMMENFASSUNG) {
  test(`#8555 K2.2: ${beschreibung}, Zusammenfassungen für den Kunden aus -> das Transkript ist nach dem Abschluss gelöscht`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const srv = await starte(name, { ...optionen, allowSummaries: false });
    try {
      await beende(srv, name);
      const zustand = await srv.warteBis(t, async () => {
        const gelesen = await abschlussVon(srv, name);
        return gelesen.transcript_closed_at !== null && gelesen;
      });
      assert.equal(zustand.zeilen, 0, "ohne Zusammenfassung löscht der Abschluss das Transkript");
      assert.equal(zustand.summary, null);
    } finally {
      await srv.stop();
    }
  });
}

test("#8555 K2.3: scheitert beim Abschluss das Löschen des Transkripts, steht nach dem Neustart keine Zusammenfassung und das Transkript ist vollständig da", { timeout: ZEITGRENZE_MS }, async (t) => {
  const name = "abbruch";
  const srv = await starte(name);
  let neu = null;
  try {
    await srv.sql(LOESCHEN_GESPERRT_FUNKTION_SQL);
    await srv.sql(LOESCHEN_GESPERRT_TRIGGER_SQL);
    await beende(srv, name);
    await srv.warteBis(t, async () => srv.stdout.includes(LOESCHEN_GESPERRT) || hatZusammenfassungsMeldung(await srv.leseSpeicher(), name));
    neu = await srv.neustart();
    const zustand = await abschlussVon(neu, name);
    assert.equal(zustand.zeilen, ZEILEN.length, "das Transkript ist nach dem Neustart vollständig da");
    assert.deepEqual(
      { summary: zustand.summary, objective_achieved: zustand.objective_achieved, result: zustand.result, aufgaben: zustand.aufgaben },
      { summary: null, objective_achieved: null, result: null, aufgaben: 0 },
      "Zusammenfassung, Bewertung und Aufgaben stehen nur zusammen mit dem gelöschten Transkript in der Datenbank, nie ohne",
    );
    assert.equal(zustand.transcript_closed_at, null);
    assert.equal(await halbfertigeAnrufe(neu), 0, "kein Anruf hat Zusammenfassung und Transkript ohne transcript_closed_at");
  } finally {
    await (neu ?? srv).stop();
  }
});

test("#8555: ein zweites Ende desselben Anrufs nach einem Neustart meldet den gelungenen Anruf nicht als gescheitert und fasst ihn nicht neu zusammen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const name = "zweites_ende";
  const srv = await starte(name);
  let neu = null;
  try {
    await beende(srv, name);
    const vorher = await srv.warteBis(t, async () => {
      const gelesen = await srv.leseSpeicher();
      return hatZusammenfassungsMeldung(gelesen, name) && gelesen;
    });
    const meldungenVorher = vorher.notifications.filter((eintrag) => eintrag.callId === callId(name)).map(({ title, body }) => ({ title, body }));
    const aufrufeVorher = modellAufrufe;
    neu = await srv.neustart();
    await beende(neu, name);
    const nachher = await neu.leseSpeicher();
    assert.deepEqual(
      nachher.notifications.filter((eintrag) => eintrag.callId === callId(name)).map(({ title, body }) => ({ title, body })),
      meldungenVorher,
      "das zweite Ende schickt dem Kunden keine weitere Meldung, schon gar nicht eine Fehlschlag-Meldung für einen gelungenen Anruf",
    );
    assert.equal(modellAufrufe, aufrufeVorher, "das zweite Ende ruft das Modell nicht noch einmal auf");
    const zustand = await abschlussVon(neu, name);
    assert.deepEqual(
      { summary: zustand.summary, aufgaben: zustand.aufgaben, zeilen: zustand.zeilen },
      { summary: ZUSAMMENFASSUNG, aufgaben: 1, zeilen: 0 },
      "Zusammenfassung und Aufgabe bleiben unverändert, das Transkript bleibt gelöscht",
    );
    const ergebnis = await ergebnisVon(neu, name);
    assert.equal(ergebnis.result_summary, ZUSAMMENFASSUNG);
  } finally {
    await (neu ?? srv).stop();
  }
});

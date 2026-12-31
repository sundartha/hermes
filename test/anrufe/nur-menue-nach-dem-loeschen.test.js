import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mcpPost, readToolResult, seedCall, seedState, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const ANGENOMMEN_VOR_S = 20;

const AGENT = { role: "agent", text: "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel." };
const MENUE = { role: "agent", text: "Hallo? Ist da jemand?" };
const GEGENSEITE = { role: "caller", text: "Praxis Dr. Beispiel, guten Tag." };

const ZEILEN_SQL = "SELECT count(*)::int AS zeilen FROM transcript_segment WHERE call_id = $1";
const ZUSTAND_SQL = `SELECT c.transcript_closed_at AS geschlossen,
  (SELECT count(*)::int FROM transcript_segment s WHERE s.call_id = c.id) AS zeilen
  FROM call c WHERE c.id = $1`;

const FAELLE = {
  nurMenue: { transcript: [AGENT, MENUE], status: "completed" },
  gescheitertOhneTranskript: { transcript: [], status: "failed", angenommen: false },
  abgebrochenOhneTranskript: { transcript: [], abbrechen: true, angenommen: false },
  uebergabeGescheitert: {
    transcript: [GEGENSEITE, AGENT],
    status: "completed",
    direction: "inbound",
    costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI,
  },
};

const callId = (name) => `call_menue_${name}`;

function anrufZu(name, fall) {
  const angenommenUm = isoVor(ANGENOMMEN_VOR_S);
  return seedCall({
    id: callId(name),
    direction: fall.direction ?? "outbound",
    status: "active",
    startedAt: angenommenUm,
    answeredAt: fall.angenommen === false ? null : angenommenUm,
    maxDurationS: 3600,
    transcript: fall.transcript.map((zeile) => ({ ...zeile, at: angenommenUm })),
    ...(fall.costProfile ? { costProfile: fall.costProfile } : {}),
  });
}

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    seed: seedState({ settings: { allowSummaries: false }, calls: Object.entries(FAELLE).map(([name, fall]) => anrufZu(name, fall)) }),
  });
}, { timeout: ZEITGRENZE_MS });

after(() => srv?.stop());

async function beende(name) {
  const antwort = FAELLE[name].abbrechen
    ? await abrufMitFrist(`${srv.localUrl}/api/calls/${callId(name)}/cancel`, { method: "POST" })
    : await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId(name)}`, {
        method: "POST",
        body: new URLSearchParams({ CallStatus: FAELLE[name].status }),
      });
  assert.equal(antwort.status, HTTP_OK);
}

const zustandVon = async (name) => (await srv.sql(ZUSTAND_SQL, [callId(name)])).rows[0];

async function zeilenVon(name) {
  const { rows } = await srv.sql(ZEILEN_SQL, [callId(name)]);
  return rows[0].zeilen;
}

const warteBisTranskriptLeer = (t, name) => srv.warteBis(t, async () => (await zeilenVon(name)) === 0);

async function statusVon(name) {
  const { calls } = await srv.leseSpeicher();
  return calls.find((call) => call.id === callId(name)).status;
}

const warteBisGeschlossen = (t, name) =>
  srv.warteBis(t, async () => {
    const zustand = await zustandVon(name);
    return zustand.geschlossen !== null && zustand;
  });

async function ergebnisVon(name) {
  const antwort = await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("get_call_result", { call_id: callId(name), language: "de" }));
  return (await readToolResult(antwort)).structuredContent;
}

test("#6287 nach dem Löschen: angenommener Anruf, nur der Agent hat gesprochen, ohne Zusammenfassung -> Transkript weg, get_call_result meldet weiter, dass keine Person erreicht wurde", { timeout: ZEITGRENZE_MS }, async (t) => {
  await beende("nurMenue");
  await warteBisTranskriptLeer(t, "nurMenue");
  const ergebnis = await ergebnisVon("nurMenue");
  assert.equal(ergebnis.reached, "nobody", "dass keine Person sprach, muss das Löschen des Transkripts überleben");
});

test("Abschluss schließt das Transkript: ein gescheiterter Anruf ohne jede Zeile gilt als geschlossen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await beende("gescheitertOhneTranskript");
  const zustand = await warteBisGeschlossen(t, "gescheitertOhneTranskript");
  assert.equal(zustand.zeilen, 0);
  assert.ok(Number.isFinite(Date.parse(zustand.geschlossen)), `transcript_closed_at ist ein Zeitpunkt, war: ${zustand.geschlossen}`);
});

test("Abschluss schließt das Transkript: ein abgebrochener Anruf ohne jede Zeile gilt als geschlossen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await beende("abgebrochenOhneTranskript");
  const zustand = await warteBisGeschlossen(t, "abgebrochenOhneTranskript");
  assert.equal(zustand.zeilen, 0);
  assert.equal(await statusVon("abgebrochenOhneTranskript"), "cancelled");
});

test("Abschluss schließt das Transkript: ein Eingangsanruf, dessen Übergabe an den Sprachagenten scheiterte, behält keine Zeile", { timeout: ZEITGRENZE_MS }, async (t) => {
  await beende("uebergabeGescheitert");
  const zustand = await warteBisGeschlossen(t, "uebergabeGescheitert");
  assert.equal(zustand.zeilen, 0, "auch der Weg über den Ausfall-Melder darf das Transkript nicht liegen lassen");
});

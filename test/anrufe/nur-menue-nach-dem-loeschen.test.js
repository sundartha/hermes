import assert from "node:assert/strict";
import { test } from "node:test";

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
  mitGegenseite: { transcript: [AGENT, GEGENSEITE, MENUE], status: "completed" },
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

async function mitServer(name, lauf) {
  const srv = await starteHermesAufTestdatenbank({
    seed: seedState({ settings: { allowSummaries: false }, calls: [anrufZu(name, FAELLE[name])] }),
  });
  try {
    const antwort = FAELLE[name].abbrechen
      ? await abrufMitFrist(`${srv.localUrl}/api/calls/${callId(name)}/cancel`, { method: "POST" })
      : await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId(name)}`, {
          method: "POST",
          body: new URLSearchParams({ CallStatus: FAELLE[name].status }),
        });
    assert.equal(antwort.status, HTTP_OK);
    await lauf(srv);
  } finally {
    await srv.stop();
  }
}

const zustandVon = async (srv, name) => (await srv.sql(ZUSTAND_SQL, [callId(name)])).rows[0];

async function zeilenVon(srv, name) {
  const { rows } = await srv.sql(ZEILEN_SQL, [callId(name)]);
  return rows[0].zeilen;
}

const warteBisTranskriptLeer = (t, srv, name) => srv.warteBis(t, async () => (await zeilenVon(srv, name)) === 0);

async function statusVon(srv, name) {
  const { calls } = await srv.leseSpeicher();
  return calls.find((call) => call.id === callId(name)).status;
}

const warteBisGeschlossen = (t, srv, name) =>
  srv.warteBis(t, async () => {
    const zustand = await zustandVon(srv, name);
    return zustand.geschlossen !== null && zustand;
  });

async function ergebnisVon(srv, name) {
  const antwort = await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("get_call_result", { call_id: callId(name), language: "de" }));
  return (await readToolResult(antwort)).structuredContent;
}

test("#6287 nach dem Löschen: angenommener Anruf, nur der Agent hat gesprochen, ohne Zusammenfassung -> Transkript weg, get_call_result meldet weiter, dass keine Person erreicht wurde", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer("nurMenue", async (srv) => {
    await warteBisTranskriptLeer(t, srv, "nurMenue");
    const ergebnis = await ergebnisVon(srv, "nurMenue");
    assert.equal(ergebnis.reached, "nobody", "dass keine Person sprach, muss das Löschen des Transkripts überleben");
  });
});

test("#6287 nach dem Löschen: hat die Gegenseite gesprochen, behauptet der gelöschte Anruf nicht, dass niemand erreicht wurde", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer("mitGegenseite", async (srv) => {
    await warteBisTranskriptLeer(t, srv, "mitGegenseite");
    const ergebnis = await ergebnisVon(srv, "mitGegenseite");
    assert.equal(ergebnis.reached, null, "ohne Auswertung weiß Hermes nicht, ob ein Mensch oder eine Ansage sprach");
  });
});

test("Abschluss schließt das Transkript: ein gescheiterter Anruf ohne jede Zeile gilt als geschlossen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer("gescheitertOhneTranskript", async (srv) => {
    const zustand = await warteBisGeschlossen(t, srv, "gescheitertOhneTranskript");
    assert.equal(zustand.zeilen, 0);
    assert.ok(Number.isFinite(Date.parse(zustand.geschlossen)), `transcript_closed_at ist ein Zeitpunkt, war: ${zustand.geschlossen}`);
  });
});

test("Abschluss schließt das Transkript: ein abgebrochener Anruf ohne jede Zeile gilt als geschlossen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer("abgebrochenOhneTranskript", async (srv) => {
    const zustand = await warteBisGeschlossen(t, srv, "abgebrochenOhneTranskript");
    assert.equal(zustand.zeilen, 0);
    assert.equal(await statusVon(srv, "abgebrochenOhneTranskript"), "cancelled");
  });
});

test("Abschluss schließt das Transkript: ein Eingangsanruf, dessen Übergabe an den Sprachagenten scheiterte, behält keine Zeile", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer("uebergabeGescheitert", async (srv) => {
    const zustand = await warteBisGeschlossen(t, srv, "uebergabeGescheitert");
    assert.equal(zustand.zeilen, 0, "auch der Weg über den Ausfall-Melder darf das Transkript nicht liegen lassen");
  });
});

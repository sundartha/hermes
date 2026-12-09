import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { TELNYX_TEST_OWNER_NUMBER, seedState } from "../helpers.js";
import { abrufOhnePool } from "../gemeinsam/abruf-ohne-pool.mjs";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";

const HTTP_OK = 200;

const EINSTELLUNG_SPRACHE_SQL = "UPDATE settings SET language = $2 WHERE tenant_id = $1 RETURNING tenant_id";

async function starteMitGespeicherterSprache(optionen, sprache) {
  const gesaet = await starteHermesAufPglite(optionen);
  try {
    const { rows } = await gesaet.sql(EINSTELLUNG_SPRACHE_SQL, [BOOTSTRAP_TENANT_ID, sprache]);
    assert.equal(rows.length, 1, `Einstellung ${sprache} ist fuer ${BOOTSTRAP_TENANT_ID} gespeichert`);
    return gesaet;
  } catch (fehler) {
    await gesaet.stop();
    throw fehler;
  }
}

let zielZaehler = 0;
const naechstesZiel = () => `+49151123${String(40000 + zielZaehler++)}`;

async function rufe(srv, koerper) {
  const res = await abrufOhnePool(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: naechstesZiel(), ...koerper }),
  });
  return { status: res.status, body: await res.json() };
}

const VORSPANN_ENV = {
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "150",
  ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false",
};

async function mitVorspann({ sprache = "de", env = {} }, lauf) {
  const srv = await starteMitGespeicherterSprache({
    env: { ...VORSPANN_ENV, ...env },
    seed: seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
      profiles: { [BOOTSTRAP_TENANT_ID]: { maxCallsPerHour: null } },
    }),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  }, sprache);
  try {
    return await lauf({ srv });
  } finally {
    await srv.stop();
  }
}

async function vorspannInit(srv, koerper) {
  const antwort = await rufe(srv, koerper);
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
  return initInhaltAufPglite(srv, { callId: antwort.body.callId });
}

async function einAnruf(optionen, koerper) {
  return mitVorspann(optionen, async ({ srv }) => ({ start: await vorspannInit(srv, koerper), call: (await srv.leseSpeicher()).calls.at(-1) }));
}

const variablenVon = (start) => start.dynamic_variables;
const DE_RUECKFALL = "Ich rufe an, um ein kurzes Anliegen zu klären.";

const BRUECKE = "Es geht um Folgendes: ";
const AUFTRAEGE = [
  ["Auftrag mit Frage am Ende", "Wann haben Sie Zeit?", DE_RUECKFALL],
  ["Ich-Satz ohne Bruecke", "Ich möchte einen Haarschnitt buchen", "Ich möchte einen Haarschnitt buchen."],
  ["Satzende und Leerraum werden normalisiert", "  Tisch   reservieren!! ", `${BRUECKE}Tisch reservieren.`],
  ["Klammern im Auftrag", "Tisch [laut] reservieren", DE_RUECKFALL],
  ["Preisangabe im Auftrag", "Tisch für 49 Euro reservieren", DE_RUECKFALL],
  ["Zeilenumbruch im Auftrag", "Tisch\nreservieren", `${BRUECKE}Tisch reservieren.`],
  ["Auftrag nur aus Satzzeichen", "...", DE_RUECKFALL],
  ["genau 120 Zeichen", "a".repeat(120 - BRUECKE.length - 1), `${BRUECKE}${"a".repeat(120 - BRUECKE.length - 1)}.`],
  ["121 Zeichen", "a".repeat(120 - BRUECKE.length), DE_RUECKFALL],
  ["Offenlegungsfloskel im Auftrag", "Hier spricht ein KI-Assistent im Auftrag von Jonas", DE_RUECKFALL],
];

test("3395-R5: Eroeffnungszeile aus dem Auftrag - Tabelle der Grenz- und Rueckfallfaelle", async () => {
  for (const [name, objective, erwartet] of AUFTRAEGE) {
    const { start } = await einAnruf({}, { objective });
    assert.equal(variablenVon(start).opening_line, erwartet.charAt(0).toLowerCase() + erwartet.slice(1), name);
  }
});

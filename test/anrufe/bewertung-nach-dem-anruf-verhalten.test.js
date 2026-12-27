import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";

const HTTP_OK = 200;
const HTTP_UNAVAILABLE = 503;
const GRENZE = { timeout: 120_000 };
const PLATZ_FUER_ALLE_FELDER_DER_ZUSAMMENFASSUNG = 1500;
const ANGENOMMEN_VOR_S = 20;
const HOECHSTDAUER_S = 3600;
const OHNE_ZUSAMMENFASSUNGEN = "t_ohne_zusammenfassungen";
const AUFTRAG = "Tisch reservieren";
const MODELLTEXT_OHNE_JSON = "Der Tisch ist reserviert.";

const nachricht = (content) => ({
  id: "msg_7b",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-5",
  content,
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 11, output_tokens: 7 },
});
const text = (inhalt) => ({ status: HTTP_OK, body: nachricht([{ type: "text", text: inhalt }]) });
const AUSFALL = {
  status: HTTP_UNAVAILABLE,
  body: { type: "error", error: { type: "api_error", message: "voruebergehend" } },
};

const kennung = (fall) => `KENNUNG-${fall}-7B`;
const antwortFuer = new Map();
const anfragen = [];
const anfragenZu = (fall) => anfragen.filter((roh) => roh.includes(kennung(fall))).map((roh) => JSON.parse(roh));
const nachrichtenIn = (anfrage) => JSON.stringify(anfrage.messages);

const umgebung = {};

const ENDE_FAELLE = {
  gelungen: {},
  ohne_urteil: { goal: "" },
  kein_json: {},
  ausfall_am_ende: {},
  abgeschaltet: { tenantId: OHNE_ZUSAMMENFASSUNGEN },
};
const endeId = (fall) => `ende_7b_${fall}`;

function laufenderAnruf([fall, felder]) {
  const angenommenUm = isoVor(ANGENOMMEN_VOR_S);
  return mitGespraech(seedCall({
    id: endeId(fall),
    startedAt: angenommenUm,
    answeredAt: angenommenUm,
    maxDurationS: HOECHSTDAUER_S,
    goal: AUFTRAG,
    transcript: [
      { role: "agent", text: "Guten Tag", at: angenommenUm },
      { role: "caller", text: `Ja bitte ${kennung(fall)}`, at: angenommenUm },
    ],
    ...felder,
  }));
}

function bestand(calls) {
  const gesaet = seedState({
    calls,
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" },
      { id: OHNE_ZUSAMMENFASSUNGEN, status: "active", ownerName: "Ohne Zusammenfassungen" },
    ],
  });
  return { ...gesaet, settings: { [BOOTSTRAP_TENANT_ID]: gesaet.settings, [OHNE_ZUSAMMENFASSUNGEN]: { ...gesaet.settings, allowSummaries: false } } };
}

before(async () => {
  umgebung.modell = await starteAttrappe((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => {
      anfragen.push(roh);
      const [, antwort] = [...antwortFuer].find(([fall]) => roh.includes(kennung(fall))) ?? [null, AUSFALL];
      res.writeHead(antwort.status, { "content-type": "application/json" });
      res.end(JSON.stringify(antwort.body));
    });
  });
  const calls = Object.entries(ENDE_FAELLE).map(laufenderAnruf);
  umgebung.gespraeche = await starteFertigeGespraeche(calls);
  umgebung.srv = await starteHermesAufPglite({
    env: {
      ANTHROPIC_BASE_URL: umgebung.modell.url,
      ...umgebung.gespraeche.env,
      LLM_MAX_RETRIES: "2",
    },
    seed: bestand(calls),
  });
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.modell?.close();
  await umgebung.gespraeche?.close();
}, GRENZE);

const AUSWERTUNG_SQL = "SELECT auswertung FROM call WHERE id = $1";
async function ergebnisFertig(fall) {
  const { rows } = await umgebung.srv.sql(AUSWERTUNG_SQL, [endeId(fall)]);
  return rows[0].auswertung === "fertig";
}
const protokoll = () => umgebung.srv.stdout;
const bewertungGescheitert = async (fall) => protokoll().includes(`[summary] Ergebnis erstellen fehlgeschlagen call=${endeId(fall)}`);

async function beendeAnruf(t, fall, { antwort, bis = ergebnisFertig }) {
  antwortFuer.set(fall, antwort);
  const gemeldet = await abrufMitFrist(`${umgebung.srv.localUrl}/voice/status?callId=${endeId(fall)}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "completed" }),
  });
  assert.equal(gemeldet.status, HTTP_OK);
  await umgebung.srv.abschlussAbwarten();
  await umgebung.srv.warteBis(t, () => bis(fall));
  await umgebung.srv.abschlussAbwarten();
  const { calls, notifications, actionItems } = await umgebung.srv.leseSpeicher();
  const zumAnruf = (eintrag) => eintrag.callId === endeId(fall);
  const anruf = calls.find(({ id }) => id === endeId(fall));
  assert.equal(anruf.status, "completed");
  assert.ok(anruf.billedAt, "der Anruf ist abgerechnet");
  return { anruf, hinweise: notifications.filter(zumAnruf), aktionspunkte: actionItems.filter(zumAnruf).map((punkt) => punkt.text) };
}

test("Nach dem Anruf bekommt das Modell Auftrag und Transkript, und Zusammenfassung, Ergebnis, Hinweis und Aktionspunkt sind gespeichert", GRENZE, async (t) => {
  const { anruf, hinweise, aktionspunkte } = await beendeAnruf(t, "gelungen", {
    antwort: text(JSON.stringify({ summary: "Tisch ist reserviert.", next_steps: [{ who: "customer", what: "Bestaetigung abwarten", until: null }], objective_achieved: "yes" })),
  });
  const gesendet = anfragenZu("gelungen");
  assert.equal(gesendet.length, 1);
  for (const angabe of [AUFTRAG, "Guten Tag", "Ja bitte"]) assert.ok(nachrichtenIn(gesendet[0]).includes(angabe), `das Modell bekommt „${angabe}“`);
  assert.ok(
    gesendet[0].max_tokens >= PLATZ_FUER_ALLE_FELDER_DER_ZUSAMMENFASSUNG,
    `abgeschnittenes JSON gilt als gescheitert (#8555), die Antwort braucht Platz: max_tokens ${gesendet[0].max_tokens}`,
  );
  assert.equal(anruf.summary, "Tisch ist reserviert.");
  assert.equal(anruf.objectiveAchieved, "yes");
  assert.equal(hinweise.length, 1);
  assert.ok(hinweise[0].body.includes(anruf.to), "der Hinweis nennt die angerufene Nummer");
  assert.ok(hinweise[0].body.includes("Tisch ist reserviert."), "der Hinweis trägt die Zusammenfassung");
  assert.deepEqual(aktionspunkte, ["Bestaetigung abwarten"]);
});

test("Sagt das Modell nach dem Anruf nicht, ob das Ziel erreicht ist, gilt es als unklar, und es gibt keine Aktionspunkte", GRENZE, async (t) => {
  const { anruf, hinweise, aktionspunkte } = await beendeAnruf(t, "ohne_urteil", { antwort: text(JSON.stringify({ summary: "Gespraech gefuehrt." })) });
  assert.equal(anruf.summary, "Gespraech gefuehrt.");
  assert.equal(anruf.objectiveAchieved, "unclear");
  assert.equal(hinweise.length, 1);
  assert.deepEqual(aktionspunkte, []);
});

for (const { fall, name, antwort } of [
  { fall: "kein_json", name: "Antwortet das Modell nach dem Anruf ohne JSON", antwort: text(MODELLTEXT_OHNE_JSON) },
  { fall: "ausfall_am_ende", name: "Fällt das Modell nach dem Anruf mit 503 aus", antwort: AUSFALL },
]) {
  test(`${name}, bleibt es bei einer Anfrage ohne Zusammenfassung und Hinweis, und das Transkript bleibt für den nächsten Versuch`, GRENZE, async (t) => {
    const { anruf, hinweise } = await beendeAnruf(t, fall, { antwort, bis: bewertungGescheitert });
    assert.equal(anfragenZu(fall).length, 1, "nach dem Auflegen keine sofortige Wiederholung");
    assert.equal(anruf.summary ?? null, null, "der Modelltext wird nicht zur Zusammenfassung");
    assert.deepEqual(hinweise, [], "ohne brauchbare Zusammenfassung kein Hinweis");
    assert.equal(anruf.transcript.length, 2);
  });
}

test("Hat der Kunde Zusammenfassungen ausgeschaltet, wird der Anruf ohne Modell-Anfrage und ohne Hinweis abgerechnet", GRENZE, async (t) => {
  const { hinweise } = await beendeAnruf(t, "abgeschaltet", { antwort: text(JSON.stringify({ summary: "x" })) });
  assert.equal(anfragenZu("abgeschaltet").length, 0);
  assert.deepEqual(hinweise, []);
});

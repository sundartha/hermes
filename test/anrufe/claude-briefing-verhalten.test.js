import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { EL_OUTBOUND_BOOT_ENV, seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { neueAnrufNummer } from "./el-bein-attrappe.js";

const HTTP_OK = 200;
const HTTP_UNAVAILABLE = 503;
const GRENZE = { timeout: 120_000 };
const PLATZ_FUER_ALLE_FELDER_DER_ZUSAMMENFASSUNG = 1500;
const ANGENOMMEN_VOR_S = 20;
const HOECHSTDAUER_S = 3600;
const OHNE_ZUSAMMENFASSUNGEN = "t_ohne_zusammenfassungen";
const AUFTRAG = "Tisch reservieren";
const MODELLTEXT_OHNE_JSON = "Der Tisch ist reserviert.";

const nachricht = (content, stop = "end_turn") => ({
  id: "msg_7b",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-5",
  content,
  stop_reason: stop,
  stop_sequence: null,
  usage: { input_tokens: 11, output_tokens: 7 },
});
const text = (inhalt) => ({ status: HTTP_OK, body: nachricht([{ type: "text", text: inhalt }]) });
const hintergrund = (input) => ({
  status: HTTP_OK,
  body: nachricht([{ type: "tool_use", id: "tu_h", name: "hintergrund", input }], "tool_use"),
});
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
let nummer = 0;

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
  return seedCall({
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
  });
}

function bestand() {
  const gesaet = seedState({
    calls: Object.entries(ENDE_FAELLE).map(laufenderAnruf),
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
  umgebung.srv = await starteHermesAufPglite({
    env: {
      ANTHROPIC_BASE_URL: umgebung.modell.url,
      ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
      ...EL_OUTBOUND_BOOT_ENV,
      ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false",
      PRECALL_BRIEFING_ENABLED: "true",
      ASSISTANT_CONTEXT_ENABLED: "true",
      LLM_MAX_RETRIES: "2",
    },
    seed: bestand(),
  });
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.modell?.close();
}, GRENZE);

const gibLeitungenFruehererAnrufeFrei = () => umgebung.srv.sql("DELETE FROM leitungsplatz");

async function starteAnruf(fall, antwort, angaben = {}) {
  antwortFuer.set(fall, antwort);
  await gibLeitungenFruehererAnrufeFrei();
  const antwortVonHermes = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      to: neueAnrufNummer((nummer += 1)),
      objective: `${AUFTRAG} ${kennung(fall)}`,
      opening_sentence: "Es geht um Folgendes: Tisch reservieren.",
      ...angaben,
    }),
  });
  assert.equal(antwortVonHermes.status, HTTP_OK, "der Anruf geht raus");
  const { callId } = await antwortVonHermes.json();
  assert.equal(anfragenZu(fall).length, 1, "Hermes fragt das Modell vor dem Anruf genau einmal");
  const { calls } = await umgebung.srv.leseSpeicher();
  return calls.find((anruf) => anruf.id === callId);
}

async function beendeAnruf(fall, antwort) {
  antwortFuer.set(fall, antwort);
  const gemeldet = await abrufMitFrist(`${umgebung.srv.localUrl}/voice/status?callId=${endeId(fall)}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "completed" }),
  });
  assert.equal(gemeldet.status, HTTP_OK);
  await umgebung.srv.abschlussAbwarten();
  const { calls, notifications, actionItems } = await umgebung.srv.leseSpeicher();
  const zumAnruf = (eintrag) => eintrag.callId === endeId(fall);
  const anruf = calls.find(({ id }) => id === endeId(fall));
  assert.equal(anruf.status, "completed");
  assert.ok(anruf.billedAt, "der Anruf ist abgerechnet");
  return { anruf, hinweise: notifications.filter(zumAnruf), aktionspunkte: actionItems.filter(zumAnruf).map((punkt) => punkt.text) };
}

test("Vor dem Anruf bekommt das Modell Auftrag, Zusatz und Grenzen, und sein Hintergrund steht am Anruf", GRENZE, async () => {
  const anruf = await starteAnruf(
    "vollstaendig",
    hintergrund({
      summary: "Tischreservierung.",
      recipient_relationship: "Stammlokal",
      key_facts: ["Name Mueller"],
      mandate: { decide_freely: "Uhrzeit ab 19 Uhr", fallback_order: "erst 19, dann 20 Uhr" },
    }),
    { briefing: "zu zweit am Fenster", constraints: "nicht im Raucherbereich" },
  );
  const gesendet = nachrichtenIn(anfragenZu("vollstaendig")[0]);
  for (const angabe of [AUFTRAG, "zu zweit am Fenster", "nicht im Raucherbereich"]) assert.ok(gesendet.includes(angabe), `das Modell bekommt „${angabe}“`);
  assert.equal(anruf.context.summary, "Tischreservierung.");
  assert.equal(anruf.context.recipient_relationship, "Stammlokal");
  assert.deepEqual(anruf.context.key_facts, ["Name Mueller"]);
  assert.deepEqual(anruf.mandate, { decide_freely: "Uhrzeit ab 19 Uhr", fallback_order: "erst 19, dann 20 Uhr" });
});

for (const wert of ["accept_best", "decline", "unbekannt"]) {
  test(`Liefert das Modell das entfallene Feld on_out_of_scope (${wert}), bleibt der übrige Hintergrund erhalten und das Feld fehlt am Anruf`, GRENZE, async () => {
    const mitSpielraum = await starteAnruf(
      `mit_spielraum_${wert}`,
      hintergrund({ summary: "A.", mandate: { decide_freely: "bis 50 Euro", on_out_of_scope: wert } }),
    );
    assert.equal(mitSpielraum.context?.summary, "A.");
    assert.deepEqual(mitSpielraum.mandate, { decide_freely: "bis 50 Euro" }, "nur der Spielraum bleibt");

    const ohneSpielraum = await starteAnruf(`ohne_spielraum_${wert}`, hintergrund({ summary: "B.", mandate: { on_out_of_scope: wert } }));
    assert.equal(ohneSpielraum.context?.summary, "B.");
    assert.equal(ohneSpielraum.mandate, null, "ohne weiteres Mandatsfeld gibt es kein Mandat");
  });
}

for (const { fall, name, antwort } of [
  { fall: "nur_text", name: "liefert das Modell nur Text", antwort: text("nur Text") },
  { fall: "leeres_objekt", name: "liefert das Modell ein leeres Objekt", antwort: hintergrund({}) },
  { fall: "liste", name: "liefert das Modell eine Liste", antwort: hintergrund([1, 2]) },
  { fall: "ausfall_vor_anruf", name: "fällt das Modell mit 503 aus", antwort: AUSFALL },
]) {
  test(`Vor dem Anruf ${name}: Der Anruf geht nach genau einer Anfrage ohne Hintergrund raus`, GRENZE, async () => {
    const anruf = await starteAnruf(fall, antwort);
    assert.equal(anruf.context ?? null, null);
    assert.equal(anruf.mandate ?? null, null);
  });
}

test("Nach dem Anruf bekommt das Modell Auftrag und Transkript, und Zusammenfassung, Ergebnis, Hinweis und Aktionspunkt sind gespeichert", GRENZE, async () => {
  const { anruf, hinweise, aktionspunkte } = await beendeAnruf(
    "gelungen",
    text(JSON.stringify({ summary: "Tisch ist reserviert.", actionItems: ["Bestaetigung abwarten"], objective_achieved: "yes" })),
  );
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

test("Sagt das Modell nach dem Anruf nicht, ob das Ziel erreicht ist, gilt es als unklar, und es gibt keine Aktionspunkte", GRENZE, async () => {
  const { anruf, hinweise, aktionspunkte } = await beendeAnruf("ohne_urteil", text(JSON.stringify({ summary: "Gespraech gefuehrt." })));
  assert.equal(anruf.summary, "Gespraech gefuehrt.");
  assert.equal(anruf.objectiveAchieved, "unclear");
  assert.equal(hinweise.length, 1);
  assert.deepEqual(aktionspunkte, []);
});

for (const { fall, name, antwort } of [
  { fall: "kein_json", name: "Antwortet das Modell nach dem Anruf ohne JSON", antwort: text(MODELLTEXT_OHNE_JSON) },
  { fall: "ausfall_am_ende", name: "Fällt das Modell nach dem Anruf mit 503 aus", antwort: AUSFALL },
]) {
  test(`${name}, bleibt es bei einer Anfrage ohne Zusammenfassung und Hinweis, und das Transkript bleibt für den nächsten Versuch`, GRENZE, async () => {
    const { anruf, hinweise } = await beendeAnruf(fall, antwort);
    assert.equal(anfragenZu(fall).length, 1, "beim Abschluss keine sofortige Wiederholung");
    assert.equal(anruf.summary ?? null, null, "der Modelltext wird nicht zur Zusammenfassung");
    assert.deepEqual(hinweise, [], "ohne brauchbare Zusammenfassung kein Hinweis");
    assert.equal(anruf.transcript.length, 2);
  });
}

test("Hat der Kunde Zusammenfassungen ausgeschaltet, wird der Anruf ohne Modell-Anfrage und ohne Hinweis abgerechnet", GRENZE, async () => {
  const { hinweise } = await beendeAnruf("abgeschaltet", text(JSON.stringify({ summary: "x" })));
  assert.equal(anfragenZu("abgeschaltet").length, 0);
  assert.deepEqual(hinweise, []);
});

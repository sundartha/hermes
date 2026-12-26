import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { makeJsonMessage, text } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { seedCall, seedLaufenderAnruf, seedState } from "../helpers.js";
import { oeffneFassadeAufPglite, starteHermesAufPglite } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/pglite-bestand.js";

const ZEITGRENZE_MS = 120_000;
const ENDE = "2026-03-03T10:00:00.000Z";
const SPAETERES_ENDE = "2026-03-03T11:00:00.000Z";
const BEGINN = "2026-03-03T09:55:00.000Z";
const TENANT = seedCall().tenantId;
const TRANSCRIPT = [{ role: "caller", text: "Guten Tag, Dienstag passt.", at: BEGINN }];
const KENNUNGEN = {
  setzen: "call_felder_setzen",
  ende: "call_felder_ende",
  abschluss: "call_felder_abschluss",
  anbieter: "call_felder_anbieter",
};
const MODELL = {
  call_felder_neu: { marke: "Auftrag neu.", antwort: { summary: "Termin [Dienstag] steht.", actionItems: [] } },
  call_felder_leer: { marke: "Auftrag leer.", antwort: { actionItems: [] } },
};

let modell;
let gespraeche;
let srv;
let nachDemAbschluss;

function antworteWieModell({ body, res }) {
  const fall = Object.values(MODELL).find(({ marke }) => body.includes(marke));
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(makeJsonMessage("msg_anruf_felder")([text(JSON.stringify(fall?.antwort ?? {}))])));
}

const laufend = ([id, { marke }]) =>
  mitGespraech(seedLaufenderAnruf({
    id,
    goal: marke,
    direction: "inbound",
    summary: "",
    transcript: TRANSCRIPT,
  }));

async function zusammenfassungenNachDemAbschluss(t) {
  const calls = Object.entries(MODELL).map(laufend);
  gespraeche = await starteFertigeGespraeche(calls);
  srv = await starteHermesAufPglite({
    env: { ...gespraeche.env, ANTHROPIC_BASE_URL: modell.url, ANTHROPIC_API_KEY: "test-anruf-felder-key" },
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
  return srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    const neuGemeldet = stand.notifications.some((m) => m.callId === "call_felder_neu");
    const leerGescheitert = srv.stdout.includes("[summary]");
    return neuGemeldet && leerGescheitert && stand;
  });
}

const { speicher: store, db } = await oeffneFassadeAufPglite();
await saeeBestand(db, seedState({ calls: Object.values(KENNUNGEN).map((id) => seedCall({ id })) }));
for (const callId of Object.values(KENNUNGEN)) await store.attachActiveCall(callId);

before(async (t) => {
  modell = await starteAnbieterServer((anfrage) => antworteWieModell(anfrage));
  nachDemAbschluss = await zusammenfassungenNachDemAbschluss(t);
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await srv?.stop();
  await modell?.close();
  await gespraeche?.close();
});

async function gesaeteAnrufe() {
  const anrufe = [];
  for (const callId of Object.values(KENNUNGEN)) anrufe.push(structuredClone(await store.leseCall(callId)));
  return anrufe;
}

const zusammenfassungVon = (callId) => nachDemAbschluss.calls.find((call) => call.id === callId).summary;

test("anruf-felder: der Speicher setzt eine Zusammenfassung ohne Klammerfilter", async () => {
  assert.equal(typeof store.setzeZusammenfassung, "function");
  const call = await store.leseCall(KENNUNGEN.setzen);
  await store.setzeZusammenfassung(KENNUNGEN.setzen, "[leise] Termin steht.");
  const gesetzt = await store.leseCall(KENNUNGEN.setzen);
  assert.deepEqual([gesetzt.id, gesetzt.status], [call.id, call.status]);
  assert.equal(gesetzt.summary, "[leise] Termin steht.");
  await store.setzeZusammenfassung(KENNUNGEN.setzen, null);
  assert.equal((await store.leseCall(KENNUNGEN.setzen)).summary, null);
});

test("anruf-felder: eine Zusammenfassung zu einer unbekannten Kennung aendert keinen Anruf", async () => {
  const vorher = await gesaeteAnrufe();
  assert.deepEqual(
    vorher.map((call) => call?.id),
    Object.values(KENNUNGEN),
    "die vier gesaeten Anrufe stehen vor dem Vergleich im Speicher",
  );
  await store.setzeZusammenfassung("call_felder_unbekannt", "Termin steht.");
  assert.equal(await store.leseCall("call_felder_unbekannt"), null);
  assert.deepEqual(await gesaeteAnrufe(), vorher);
});

test("anruf-felder: ein Ende setzt Status und Zeitpunkt genau einmal", async () => {
  await store.setCallEndedAt(KENNUNGEN.ende, "failed", ENDE);
  assert.equal((await store.leseCall(KENNUNGEN.ende)).status, "failed");
  assert.equal((await store.leseCall(KENNUNGEN.ende)).endedAt, ENDE);
  await store.setCallEndedAt(KENNUNGEN.ende, "completed", SPAETERES_ENDE);
  assert.equal((await store.leseCall(KENNUNGEN.ende)).status, "failed", "das erste Ende gilt genau einmal");
  assert.equal((await store.leseCall(KENNUNGEN.ende)).endedAt, ENDE);
});

test("anruf-felder: ein Abschluss ohne Status endet als completed mit Zeitpunkt", async () => {
  await store.endCallRecord(KENNUNGEN.abschluss);
  const call = await store.leseCall(KENNUNGEN.abschluss);
  assert.equal(call.status, "completed");
  assert.equal(new Date(call.endedAt).toISOString(), call.endedAt);
});

test("anruf-felder: das Anbieter-Ergebnis speichert die Zusammenfassung ohne Klammern", async () => {
  await store.recordProviderCallResult(KENNUNGEN.anbieter, { summary: "[laughs] Termin steht.", objectiveAchieved: true });
  assert.equal((await store.leseCall(KENNUNGEN.anbieter)).summary, "Termin steht.");
  assert.equal((await store.leseCall(KENNUNGEN.anbieter)).objectiveAchieved, true);
});

test("anruf-felder: ein Anbieter-Ergebnis ohne Zusammenfassung speichert null", async () => {
  await store.recordProviderCallResult(KENNUNGEN.anbieter, { summary: null, objectiveAchieved: false });
  assert.equal((await store.leseCall(KENNUNGEN.anbieter)).summary, null);
  assert.equal((await store.leseCall(KENNUNGEN.anbieter)).objectiveAchieved, false);
});

test("anruf-felder: die Zusammenfassung des Modells steht nach dem Anrufende mit Klammern am Anruf", () => {
  assert.equal(zusammenfassungVon("call_felder_neu"), "Termin [Dienstag] steht.");
});

test("anruf-felder: ohne neue und ohne vorhandene Zusammenfassung steht keine am Anruf, die Zusammenfassung gilt als gescheitert und wird nicht gemeldet", () => {
  assert.ok(!zusammenfassungVon("call_felder_leer"), `keine Zusammenfassung am Anruf: ${zusammenfassungVon("call_felder_leer")}`);
  assert.deepEqual(nachDemAbschluss.notifications.filter((m) => m.callId === "call_felder_leer"), [], "ohne Zusammenfassung keine Meldung");
  const anruf = nachDemAbschluss.calls.find((call) => call.id === "call_felder_leer");
  assert.ok(anruf.transcript.length > 0, "das Transkript bleibt fuer den naechsten Versuch");
});

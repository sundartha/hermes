import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { mcpPost, readToolResult, seedLaufenderAnruf, toolCall } from "../helpers.js";
import { HALTEZEIT_MS, rundenDerAbfrage } from "../rueckfrage/zusammenfassung-bei-done-anruf.js";
import { MIT_RUECKFRAGEN, ergebnisFelder } from "./ergebnis-ueber-werkzeuge.js";
import {
  DEUTSCH,
  ERGEBNIS_DEUTSCH,
  ERGEBNIS_ENGLISCH,
  eingehenderAnruf,
  ergebnisVon,
  starteHermes,
  starteUebersetzer,
  werkzeug,
} from "./ergebnis-uebersetzer.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };

const deutschGespeichert = (id) => {
  const anruf = eingehenderAnruf(id, { language: "de" });
  const { counterpartyAnswer: antwort, nextSteps: schritte } = anruf.result;
  return {
    ...anruf,
    summary: DEUTSCH[anruf.summary],
    result: {
      ...anruf.result,
      counterpartyAnswer: { ...antwort, text: DEUTSCH[antwort.text] },
      nextSteps: schritte.map((schritt) => ({ ...schritt, what: DEUTSCH[schritt.what] })),
    },
  };
};

const OFFENE_RUECKFRAGE = Object.freeze({
  id: "c0",
  seq: 0,
  questions: ["Does ten o'clock suit you?"],
  status: "open",
  askedAt: "2026-12-24T09:01:00.000Z",
  answeredAt: null,
  answeredFacts: 0,
});
const laufenderAnruf = (id) => seedLaufenderAnruf({ id, direction: "inbound", language: "en" });

let modell;
let srv;

before(async () => {
  modell = await starteUebersetzer();
  srv = await starteHermes(
    modell,
    [
      ...["call_deutsch_gefragt", "call_ohne_sprache", "call_formfalsch", "call_modell_faellt_aus"].map((id) => eingehenderAnruf(id)),
      deutschGespeichert("call_deutsch_gespeichert"),
      eingehenderAnruf("call_in_auswertung", { auswertung: "offen" }),
      laufenderAnruf("call_laeuft"),
      laufenderAnruf("call_mit_rueckfrage"),
    ],
    MIT_RUECKFRAGEN,
  );
}, START);

after(async () => {
  await srv?.stop();
  await modell?.close();
});

const warteAuf = (callId, angaben = {}) => werkzeug(srv, "await_call_event", { call_id: callId, ...angaben });

async function endeVon(callId, angaben) {
  const { structuredContent, content } = await warteAuf(callId, angaben);
  assert.equal(structuredContent.event, "done", "Vorbedingung: der Anruf ist beendet");
  const ergebnis = ergebnisFelder("structuredContent", structuredContent);
  assert.deepEqual(ergebnisFelder("Text", JSON.parse(content[0].text)), ergebnis, "der Text sagt dasselbe wie structuredContent");
  return ergebnis;
}

test("Wartet der Assistent mit language „de“ auf das Ende eines englisch gespeicherten Anrufs, bekommt er das ganze Ergebnis auf Deutsch, genau wie von get_call_result", GRENZE, async () => {
  assert.deepEqual(await endeVon("call_deutsch_gefragt", { language: "de" }), ERGEBNIS_DEUTSCH);
  assert.deepEqual(await ergebnisVon(srv, "call_deutsch_gefragt"), ERGEBNIS_DEUTSCH);
});

test("Nennt der Assistent beim Warten keine Sprache, kommt ein deutsch gespeichertes Ergebnis auf Englisch", GRENZE, async () => {
  assert.deepEqual(await endeVon("call_deutsch_gespeichert"), ERGEBNIS_ENGLISCH);
});

test("Nennt der Assistent beim Warten keine Sprache, kommt ein englisch gespeichertes Ergebnis unverändert und kostet keine Übersetzung", GRENZE, async () => {
  const vorher = modell.ergebnisAnfragen().length;
  assert.deepEqual(await endeVon("call_ohne_sprache"), ERGEBNIS_ENGLISCH);
  assert.equal(modell.ergebnisAnfragen().length - vorher, 0, "Anfragen an das Modell");
});

for (const language of ["de_DE", "x!", ""])
  test(`await_call_event lehnt die formfalsche Sprache ${JSON.stringify(language)} ab`, GRENZE, async () => {
    const antwort = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("await_call_event", { call_id: "call_formfalsch", language })));
    assert.equal(antwort.isError, true, `statt einer Ablehnung kam ${JSON.stringify(antwort)}`);
  });

test("Fällt das Übersetzungsmodell aus, meldet await_call_event trotzdem das Ende mit dem gespeicherten Ergebnis", GRENZE, async (t) => {
  modell.lage.ergebnisseScheitern = true;
  t.after(() => {
    modell.lage.ergebnisseScheitern = false;
  });
  assert.deepEqual(await endeVon("call_modell_faellt_aus", { language: "de" }), ERGEBNIS_ENGLISCH);
});

test("Eine Rückfrage aus dem laufenden Gespräch kommt ohne Übersetzung beim Assistenten an", GRENZE, async () => {
  await srv.sql("UPDATE call SET consults = $1::jsonb WHERE id = $2", [JSON.stringify([OFFENE_RUECKFRAGE]), "call_mit_rueckfrage"]);
  const vorher = modell.ergebnisAnfragen().length;
  const { structuredContent } = await warteAuf("call_mit_rueckfrage", { language: "de" });
  assert.deepEqual({ event: structuredContent.event, questions: structuredContent.questions }, { event: "consult", questions: ["Does ten o'clock suit you?"] });
  assert.equal(modell.ergebnisAnfragen().length - vorher, 0, "Anfragen an das Modell");
});

for (const { fall, id, event } of [
  { fall: "Läuft das Gespräch noch", id: "call_laeuft", event: "none" },
  { fall: "Wird das Ergebnis noch ausgewertet", id: "call_in_auswertung", event: "evaluating" },
])
  test(`${fall}, antwortet await_call_event nach 22 Sekunden mit „${event}“ und kostet keine Übersetzung`, GRENZE, async (t) => {
    const vorher = modell.ergebnisAnfragen().length;
    const runden = await rundenDerAbfrage(srv, id);
    await srv.uhr.anhalten();
    const antwort = warteAuf(id, { language: "de" });
    await runden.abwarten(t, 1);
    await srv.uhr.vorstellen(HALTEZEIT_MS);
    assert.equal((await antwort).structuredContent.event, event);
    assert.equal(modell.ergebnisAnfragen().length - vorher, 0, "Anfragen an das Modell");
  });

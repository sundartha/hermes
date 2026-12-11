import assert from "node:assert/strict";
import { test } from "node:test";

import { waitUntil } from "../helpers.js";
import {
  BESCHRIFTUNGEN,
  anrufBeenden,
  beendeterAnruf,
  mitBeschriftungsServer,
  pruefeBeschriftungen,
} from "../helpers/beschriftungen-server.js";

const TESTSPRACHEN = ["es", "pt", "el", "ja", "de", "fr"];
const FRIST_BIS_ZWEI_WAHLEN_MS = 20000;

let zielZaehler = 0;
const naechstesZiel = () => `+4915112341${String(100 + zielZaehler++)}`;

async function anrufen(werkzeug, language) {
  const ergebnis = await werkzeug("place_call", { to: naechstesZiel(), objective: `Termin vereinbaren (${language})`, language });
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  return ergebnis;
}

function wahlen(srv) {
  const { pfade } = srv.vorspannAttrappe;
  return pfade.filter((pfad) => pfad === "/v2/calls").length;
}

test("Kriterium 7: place_call liefert fuer jede Testsprache unter hermes/labels eine Beschriftung je Schluessel des englischen Bestands, Platzhalter erhalten", async () => {
  await mitBeschriftungsServer([], async ({ lage, modell, werkzeug }) => {
    for (const sprache of TESTSPRACHEN) {
      const ergebnis = await anrufen(werkzeug, sprache);
      pruefeBeschriftungen(ergebnis, modell, `place_call ${sprache}`);
      await anrufBeenden(lage.srv, ergebnis.structuredContent.call_id);
    }
  });
});

test("Kriterium 7: get_call_status, get_call_result und list_calls liefern die Beschriftungen der Anrufsprache mit", async () => {
  const fertig = beendeterAnruf({ id: "call_beschriftung_pt", language: "pt" });
  await mitBeschriftungsServer([fertig], async ({ modell, werkzeug }) => {
    const callId = (await anrufen(werkzeug, "es")).structuredContent.call_id;
    const status = pruefeBeschriftungen(await werkzeug("get_call_status", { call_id: callId }), modell, "get_call_status es");
    const liste = pruefeBeschriftungen(await werkzeug("list_calls", {}), modell, "list_calls mit neuestem Anruf es");
    assert.deepEqual(liste, status, "list_calls traegt die Beschriftungen des neuesten Anrufs (es)");
    pruefeBeschriftungen(await werkzeug("get_call_result", { call_id: fertig.id }), modell, "get_call_result pt");
  });
});

test("Kriterium 8: zwei gleichzeitige Anrufe in es fragen das Uebersetzungsmodell genau einmal, und nach einem Neustart kommen wortgleich dieselben Texte ohne neue Anfrage", async () => {
  await mitBeschriftungsServer([], async ({ lage, modell, werkzeug, neustart }) => {
    modell.halten();
    const beide = Promise.all([anrufen(werkzeug, "es"), anrufen(werkzeug, "es")]);
    await waitUntil(() => wahlen(lage.srv) >= 2, { timeoutMs: FRIST_BIS_ZWEI_WAHLEN_MS });
    modell.freigeben();
    const [erster, zweiter] = await beide;
    const ids = [erster.structuredContent.call_id, zweiter.structuredContent.call_id];

    const vorher = pruefeBeschriftungen(await werkzeug("get_call_status", { call_id: ids[0] }), modell, "get_call_status erster Anruf");
    const zweite = pruefeBeschriftungen(await werkzeug("get_call_status", { call_id: ids[1] }), modell, "get_call_status zweiter Anruf");
    assert.deepEqual(zweite, vorher, "beide Anrufe in es zeigen dieselben Texte");
    assert.equal(modell.anfragen(), 1, "das Uebersetzungsmodell wird fuer es genau einmal gefragt, auch bei zwei gleichzeitigen Anrufen");
    for (const callId of ids) await anrufBeenden(lage.srv, callId);

    await neustart();
    const nachNeustart = pruefeBeschriftungen(await werkzeug("get_call_status", { call_id: ids[0] }), modell, "get_call_status nach Neustart");
    assert.deepEqual(nachNeustart, vorher, "nach dem Neustart wortgleich dieselben Texte");
    const neuerAnruf = await anrufen(werkzeug, "es");
    assert.deepEqual(neuerAnruf._meta?.[BESCHRIFTUNGEN], vorher, "ein spaeterer Anruf in es zeigt wortgleich dieselben Texte");
    assert.equal(modell.anfragen(), 1, "nach dem Neustart wird fuer es nicht erneut uebersetzt");
  });
});

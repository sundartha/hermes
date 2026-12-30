import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { mcpPost, readToolResult, toolCall } from "../helpers.js";
import { FERTIG } from "./gespraech-nach-auflegen.js";
import { ERSTER_ABRUF_NACH_MS, aufgelegt, eingehendAufgelegt, ergebnisDa, starteWelt, warte } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const RUECKRUFBITTE = "Bitte rufen Sie morgen zurück.";
const KARTENNUMMER = "4111 1111 1111 1111";
const RUECKRUF = { who: "assistant", what: "Morgen zurückrufen.", until: "2026-12-27" };
const ALTES_ERGEBNIS = {
  outcome: "Rückruf vereinbart.",
  commitments: [],
  counterpartyCommitments: [],
  openPoints: [],
  nextStep: null,
  nextSteps: [],
  facts: [],
};

let welt;

before(async () => {
  welt = await starteWelt({ env: { CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true" } });
}, START);

after(() => welt?.stop());

const mitRueckrufbitte = (callId) => {
  const { status, rumpf } = FERTIG(callId);
  return { status, rumpf: { ...rumpf, transcript: [...rumpf.transcript, { role: "user", message: RUECKRUFBITTE }] } };
};

function modellAntwortet(callId, felder) {
  welt.anbieter.gespraechIst(callId, mitRueckrufbitte);
  welt.modell.antworteMit(callId, JSON.stringify({ summary: "Die Praxis bittet um Rückruf.", actionItems: [], objective_achieved: false, ...felder }));
}

async function ausgewertet(t, callId, felder) {
  modellAntwortet(callId, felder);
  await aufgelegt(welt, callId);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, callId);
  return callId;
}

async function eingehendAusgewertet(t, callId, felder) {
  modellAntwortet(callId, felder);
  await eingehendAufgelegt(welt, callId);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, callId);
  await warte(t, welt, { worauf: `${callId} steht im Posteingang`, bis: () => eintragImPosteingang(callId) });
  return callId;
}

async function antwortVon(name, argumente) {
  const antwort = await readToolResult(await mcpPost(`${welt.srv.localUrl}/mcp`, null, toolCall(name, argumente)));
  assert.notEqual(antwort.isError, true, `${name}: ${JSON.stringify(antwort)}`);
  return antwort;
}

const holeErgebnis = (callId) => antwortVon("get_call_result", { call_id: callId, language: "de" });

async function warteAufEnde(callId) {
  const antwort = await antwortVon("await_call_event", { call_id: callId, language: "de" });
  assert.equal(antwort.structuredContent.event, "done", "Vorbedingung: der Anruf ist beendet");
  return antwort;
}

async function eintragImPosteingang(callId) {
  const { structuredContent } = await antwortVon("check_inbox", { include_seen: true, language: "de" });
  return structuredContent.entries.find((eintrag) => eintrag.call_id === callId);
}

async function schritteNachDemAnruf(callId) {
  const [ergebnis, ende] = [await holeErgebnis(callId), await warteAufEnde(callId)];
  for (const { structuredContent, content } of [ergebnis, ende]) {
    assert.deepEqual(JSON.parse(content[0].text).next_steps, structuredContent.next_steps, "der Text an den Assistenten nennt dieselben Schritte");
  }
  assert.deepEqual(ende.structuredContent.next_steps, ergebnis.structuredContent.next_steps, "beide Werkzeuge nennen dieselben Schritte");
  return ergebnis.structuredContent.next_steps;
}

const speichereAltesErgebnis = (callId, felder) =>
  welt.srv.sql("UPDATE call SET result = $2::jsonb WHERE id = $1", [callId, JSON.stringify({ ...ALTES_ERGEBNIS, ...felder })]);

test("bittet die Gegenseite um einen Rückruf morgen, steht er mit „wer“, „was“ und „bis wann“ in den nächsten Schritten", GRENZE, async (t) => {
  const id = await ausgewertet(t, "call_schritte_rueckruf", { next_steps: [RUECKRUF] });
  const [anfrage] = welt.modell.aufrufe(id);
  assert.ok(anfrage.includes(RUECKRUFBITTE), "Vorbedingung: die Bitte liegt dem Modell vor");
  assert.deepEqual(await schritteNachDemAnruf(id), [RUECKRUF]);
});

test("gibt es keine nächsten Schritte, ist die Liste leer, auch wenn das Modell daneben einen einzelnen Schritt nennt", GRENZE, async (t) => {
  const id = await ausgewertet(t, "call_schritte_keine", { next_steps: [], next_step: "Unterlagen schicken" });
  assert.deepEqual(await schritteNachDemAnruf(id), []);
});

test("ein unbekanntes „wer“ oder ein unmögliches Datum wird null, der Schritt bleibt; nur ein Eintrag ohne Text fällt weg", GRENZE, async (t) => {
  const id = await ausgewertet(t, "call_schritte_unsauber", {
    next_steps: [
      { who: "Chef", what: "Angebot prüfen.", until: null },
      { what: "Preis nennen.", until: null },
      { who: "counterparty", what: "Vertrag schicken.", until: "2026-02-30" },
      { who: "customer", what: "Unterlagen suchen." },
      { who: "customer", what: "   ", until: "2026-12-27" },
      { who: "customer", until: "2026-12-27" },
      "Kein Eintrag",
      null,
    ],
  });
  assert.deepEqual(await schritteNachDemAnruf(id), [
    { who: null, what: "Angebot prüfen.", until: null },
    { who: null, what: "Preis nennen.", until: null },
    { who: "counterparty", what: "Vertrag schicken.", until: null },
    { who: "customer", what: "Unterlagen suchen.", until: null },
  ]);
});

test("von neun nächsten Schritten kommen die ersten acht an", GRENZE, async (t) => {
  const neun = Array.from({ length: 9 }, (_, nummer) => ({ who: "customer", what: `Schritt ${nummer + 1}`, until: null }));
  const id = await ausgewertet(t, "call_schritte_neun", { next_steps: neun });
  assert.deepEqual(await schritteNachDemAnruf(id), neun.slice(0, 8));
});

for (const { fall, id, gespeichert, erwartet } of [
  {
    fall: "Schritten in der alten Form",
    id: "call_schritte_alt",
    gespeichert: { nextSteps: [{ type: "callback", text: "Zurückrufen", at: "2026-12-27T10:00" }] },
    erwartet: [{ who: null, what: "Zurückrufen", until: "2026-12-27T10:00" }],
  },
  {
    fall: "nur einem einzelnen nächsten Schritt",
    id: "call_schritte_alt_einzeln",
    gespeichert: { nextStep: "Kalender eintragen" },
    erwartet: [{ who: "customer", what: "Kalender eintragen", until: null }],
  },
  {
    fall: "Liste und einzelnem Schritt nebeneinander",
    id: "call_schritte_alt_beides",
    gespeichert: { nextStep: "Kalender eintragen", nextSteps: [{ type: "appointment", text: "Termin am Dienstag", at: null }] },
    erwartet: [{ who: null, what: "Termin am Dienstag", until: null }],
  },
])
  test(`ein vor der Umstellung gespeichertes Ergebnis mit ${fall} erscheint überall in der neuen Form`, GRENZE, async (t) => {
    await eingehendAusgewertet(t, id, { next_steps: [] });
    await speichereAltesErgebnis(id, gespeichert);
    assert.deepEqual(await schritteNachDemAnruf(id), erwartet);
    assert.deepEqual((await eintragImPosteingang(id)).next_steps, erwartet);
  });

test("der Posteingang nennt je eingehendem Anruf die nächsten Schritte, ohne Schritte eine leere Liste", GRENZE, async (t) => {
  const mit = await eingehendAusgewertet(t, "call_schritte_posteingang_voll", { next_steps: [RUECKRUF] });
  const ohne = await eingehendAusgewertet(t, "call_schritte_posteingang_leer", { next_steps: [] });
  assert.deepEqual((await eintragImPosteingang(mit)).next_steps, [RUECKRUF]);
  assert.deepEqual((await eintragImPosteingang(ohne)).next_steps, []);
});

test("eine Kartennummer in einem Schritt ist in allen drei Werkzeugen maskiert, und keines nennt noch den einzelnen Schritt next_step", GRENZE, async (t) => {
  const id = await eingehendAusgewertet(t, "call_schritte_karte", {
    next_step: "Karte prüfen",
    next_steps: [{ who: "customer", what: `Karte ${KARTENNUMMER} prüfen.`, until: null }],
  });
  const maskiert = [{ who: "customer", what: "Karte ****1111 prüfen.", until: null }];
  assert.deepEqual(await schritteNachDemAnruf(id), maskiert);
  assert.deepEqual((await eintragImPosteingang(id)).next_steps, maskiert);
  for (const antwort of [await holeErgebnis(id), await warteAufEnde(id), await antwortVon("check_inbox", { include_seen: true, language: "de" })]) {
    const alles = JSON.stringify(antwort);
    assert.ok(!alles.includes(KARTENNUMMER), "die Kartennummer steht nirgends in der Antwort");
    assert.ok(!/next_step\b/.test(alles), "der einzelne Schritt ist in der Liste aufgegangen");
  }
});

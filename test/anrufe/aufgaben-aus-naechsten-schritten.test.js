import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { mcpPost, readToolResult, toolCall } from "../helpers.js";
import { FERTIG } from "./gespraech-nach-auflegen.js";
import { ERSTER_ABRUF_NACH_MS, aufgelegt, eingehendAufgelegt, ergebnisDa, starteWelt, warte } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };

let welt;

before(async () => {
  welt = await starteWelt();
}, START);

after(() => welt?.stop());

const schritt = (who, what, until = null) => ({ who, what, until });

const mitSchrittVonElevenLabs = (text) => (callId) => {
  const { status, rumpf } = FERTIG(callId);
  const data_collection_results = { next_steps: { data_collection_id: "next_steps", value: text } };
  return { status, rumpf: { ...rumpf, analysis: { ...rumpf.analysis, data_collection_results } } };
};

const modellAntwortet = (callId, felder) =>
  welt.modell.antworteMit(callId, JSON.stringify({ summary: "Die Praxis hat zurückgerufen.", objective_achieved: true, ...felder }));

async function antwortVon({ srv }, name, argumente = {}) {
  const antwort = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall(name, argumente)));
  assert.notEqual(antwort.isError, true, `${name}: ${JSON.stringify(antwort)}`);
  return antwort;
}

async function offeneAufgabenMit(welche, kennwort) {
  const { content } = await antwortVon(welche, "list_action_items");
  const zeilen = content.map(({ text }) => text).join("\n").split("\n");
  return zeilen.filter((zeile) => zeile.includes(kennwort)).map((zeile) => zeile.slice(zeile.indexOf(kennwort))).sort();
}

async function eintragImPosteingang(callId) {
  const { structuredContent } = await antwortVon(welt, "check_inbox", { include_seen: true, language: "de" });
  return structuredContent.entries.find((eintrag) => eintrag.call_id === callId);
}

async function eingehendAusgewertet(t, callId, felder) {
  welt.anbieter.gespraechIst(callId, FERTIG);
  modellAntwortet(callId, felder);
  await eingehendAufgelegt(welt, callId);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, callId);
  return warte(t, welt, { worauf: `${callId} steht im Posteingang`, bis: () => eintragImPosteingang(callId) });
}

test("offene Aufgaben sind genau die nächsten Schritte des Assistenten und des Kunden, nicht die der Gegenseite und nicht die ohne bekanntes „wer“", GRENZE, async (t) => {
  const id = "call_aufgaben_wer";
  welt.anbieter.gespraechIst(id, FERTIG);
  modellAntwortet(id, {
    next_steps: [
      schritt("assistant", "Praxis: Morgen zurückrufen."),
      schritt("customer", "Praxis: Unterlagen heraussuchen."),
      schritt("counterparty", "Praxis: Den Befund schicken."),
      schritt(null, "Praxis: Den Preis klären."),
    ],
    actionItems: ["Praxis: Aufgabe aus einer zweiten Liste."],
  });
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, id);
  assert.deepEqual(await offeneAufgabenMit(welt, "Praxis:"), ["Praxis: Morgen zurückrufen.", "Praxis: Unterlagen heraussuchen."]);
});

test("der Posteingang verlangt nach einem eingehenden Anruf nur dann eine Handlung, wenn ein Schritt beim Assistenten oder Kunden liegt", GRENZE, async (t) => {
  const mit = await eingehendAusgewertet(t, "call_eingang_mit_aufgabe", { next_steps: [schritt("assistant", "Anrufer morgen zurückrufen.")] });
  assert.deepEqual([mit.action_items, mit.action_required], [["Anrufer morgen zurückrufen."], true]);
  const ohne = await eingehendAusgewertet(t, "call_eingang_ohne_aufgabe", { next_steps: [schritt("counterparty", "Anrufer schickt die Unterlagen.")] });
  assert.deepEqual([ohne.action_items, ohne.action_required], [[], false], "was die Gegenseite tun muss, ist keine Aufgabe des Kunden");
});

test("eine offene Aufgabe nennt ihre Frist oder ihren vereinbarten Zeitpunkt", GRENZE, async (t) => {
  const id = "call_aufgaben_frist";
  welt.anbieter.gespraechIst(id, FERTIG);
  modellAntwortet(id, {
    next_steps: [
      schritt("customer", "Garage: Papiere abgeben.", "2026-03-06"),
      schritt("assistant", "Garage: Zur Abholung anrufen.", "2026-03-10T14:30"),
    ],
  });
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, id);
  const aufgaben = await offeneAufgabenMit(welt, "Garage:");
  assert.equal(aufgaben.length, 2, `je Schritt eine Aufgabe: ${JSON.stringify(aufgaben)}`);
  assert.match(aufgaben[0], /^Garage: Papiere abgeben\..*2026-03-06/, "ohne Frist verpasst der Kunde den Tag");
  assert.match(aufgaben[1], /^Garage: Zur Abholung anrufen\..*2026-03-10[^\dT]+14:30/, "beim Termin fehlt Tag oder Uhrzeit");
});

test("eine offene Aufgabe ohne Frist oder mit einem unmöglichen Datum besteht nur aus ihrem Text", GRENZE, async (t) => {
  const id = "call_aufgaben_ohne_frist";
  welt.anbieter.gespraechIst(id, FERTIG);
  modellAntwortet(id, {
    next_steps: [schritt("customer", "Verein: Beitrag klären."), schritt("customer", "Verein: Halle reservieren.", "2026-02-30")],
  });
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, id);
  assert.deepEqual(await offeneAufgabenMit(welt, "Verein:"), ["Verein: Beitrag klären.", "Verein: Halle reservieren."]);
});

test("der Posteingang nennt zu einer Aufgabe aus einem eingehenden Anruf, bis wann sie fällig ist", GRENZE, async (t) => {
  const eintrag = await eingehendAusgewertet(t, "call_eingang_frist", { next_steps: [schritt("assistant", "Anrufer zurückrufen.", "2026-03-10T14:30")] });
  assert.equal(eintrag.action_items.length, 1);
  assert.match(eintrag.action_items[0], /^Anrufer zurückrufen\..*2026-03-10[^\dT]+14:30/);
});

test("nennt ElevenLabs einen eigenen nächsten Schritt, entsteht daraus keine zusätzliche Aufgabe", GRENZE, async (t) => {
  const id = "call_aufgaben_elevenlabs";
  welt.anbieter.gespraechIst(id, mitSchrittVonElevenLabs("Werkstatt: Bring the registration."));
  modellAntwortet(id, { next_steps: [schritt("customer", "Werkstatt: Fahrzeugschein mitbringen.")] });
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, id);
  assert.deepEqual(await offeneAufgabenMit(welt, "Werkstatt:"), ["Werkstatt: Fahrzeugschein mitbringen."]);
});

test("hat der Kunde Zusammenfassungen abgeschaltet, entsteht nach dem Anruf keine Aufgabe", START, async (t) => {
  const ohneZusammenfassungen = await starteWelt({ allowSummaries: false });
  t.after(() => ohneZusammenfassungen.stop());
  const id = "call_aufgaben_abgeschaltet";
  ohneZusammenfassungen.anbieter.gespraechIst(id, mitSchrittVonElevenLabs("Friseur: Call back on Monday."));
  await aufgelegt(ohneZusammenfassungen, id);
  await ohneZusammenfassungen.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, ohneZusammenfassungen, id);
  assert.deepEqual(await offeneAufgabenMit(ohneZusammenfassungen, "Friseur:"), []);
});

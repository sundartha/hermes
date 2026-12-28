import assert from "node:assert/strict";
import { test } from "node:test";

import { spieleAnrufeAb } from "../helpers/anrufkarte-ablauf.js";
import { anrufkarte } from "../helpers/anrufkarte-ergebniszeile.js";
import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM } from "./widget-schmal-messen.mjs";

const chrome = findChrome();
const IM_BROWSER = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const KARTE = (await ausgelieferteWidgets()).call;

const TISCH = { who: "assistant", what: "Tisch bestätigen", until: "2026-11-20" };
const KALENDER = { who: "customer", what: "Termin eintragen", until: null };
const RECHNUNG = { who: "counterparty", what: "Rechnung schicken", until: null };
const ERGEBNIS = { result_summary: "Freitag um zehn ist gebucht.", result_pending: false, reached: "person", counterparty_answer: null, next_steps: [TISCH, KALENDER], no_next_steps: false };
const KEINE_SCHRITTE = { ...ERGEBNIS, next_steps: [], no_next_steps: true };
const NACH_GESPRAECH = { status: "completed", answered_at: "2026-12-24T10:00:06.000Z", started_at: "2026-12-24T10:00:00.000Z", duration_s: 42 };
const NIE_ANGENOMMEN = { status: "failed", failure_reason: "no-answer", answered_at: null, started_at: "2026-12-24T10:00:00.000Z", duration_s: 0 };

for (const { fall, sprache = "en", ende = NACH_GESPRAECH, ergebnis, knopf = [], text = [] } of [
  { fall: "Bei zwei Schritten nennt der Knopf ihre Zahl", ergebnis: ERGEBNIS, knopf: ["2 next steps"] },
  { fall: "Bei einem Schritt steht die Einzahl auf dem Knopf", ergebnis: { ...ERGEBNIS, next_steps: [TISCH] }, knopf: ["1 next step"] },
  { fall: "Auf Deutsch steht „2 nächste Schritte“ auf dem Knopf", sprache: "de", ergebnis: ERGEBNIS, knopf: ["2 nächste Schritte"] },
  { fall: "Auf Deutsch steht bei einem Schritt „1 nächster Schritt“ auf dem Knopf", sprache: "de", ergebnis: { ...ERGEBNIS, next_steps: [TISCH] }, knopf: ["1 nächster Schritt"] },
  { fall: "Schritte ohne lesbaren Text zählen nicht mit", ergebnis: { ...ERGEBNIS, next_steps: [null, { who: "customer", what: "  ", until: null }, TISCH] }, knopf: ["1 next step"] },
  { fall: "Hat niemand abgenommen und bleibt etwas zu tun, steht der Knopf statt der Uhrzeit da", ende: NIE_ANGENOMMEN, ergebnis: { ...ERGEBNIS, reached: "nobody", next_steps: [TISCH] }, knopf: ["1 next step"] },
  { fall: "Hat niemand abgenommen und bleibt nichts zu tun, steht das statt der Uhrzeit da", ende: NIE_ANGENOMMEN, ergebnis: { ...KEINE_SCHRITTE, reached: "nobody" }, text: ["No next steps"] },
]) {
  test(`Anrufkarte unten rechts nach dem Anruf: ${fall}`, () => {
    const karte = anrufkarte(KARTE);
    for (const inhalt of [ende, ergebnis]) karte.melde({ _meta: anrufMeta(sprache), structuredContent: { call_id: "anruf_karte", ...inhalt } });
    assert.deepEqual(karte.fussRechts(), { knopf, text });
  });
}

const GESTARTET = { to: "+492115550142", recipient_name: "Praxis Weber", objective: "Termin am Freitag", status: "dialing", answered_at: null, duration_s: 0 };
const ABGEHOBEN = "2026-12-24T10:00:00.000Z";
const SPRICHT = { status: "in_progress", answered_at: ABGEHOBEN, server_time: ABGEHOBEN, last_transcript_lines: [{ role: "counterparty", text: "Ja, um zehn." }] };
const BEENDET = { status: "completed", answered_at: ABGEHOBEN, duration_s: 42, last_transcript_lines: [] };
const TEXTWECHSEL_MS = 600;
const EIN_BILD_MS = 10;
const NACH_DEM_ANRUF = [["placeCall", GESTARTET], ["antwort", BEENDET], ["ergebnis", ERGEBNIS], ["warte", TEXTWECHSEL_MS]];
const ZUM_ERGEBNIS = { inhalt: ["Freitag um zehn ist gebucht."], fussRechts: ["Knopf: 2 next steps"], schritteOffen: ["false"] };
const ZU_DEN_SCHRITTEN = {
  inhalt: ["Next steps", "Tisch bestätigen", "Your assistant", "Nov 20, 2026", "Termin eintragen", "You"],
  fussRechts: ["Knopf: 2 next steps"],
  schritteOffen: ["true"],
};

async function spieleAb(ablauf, optionen) {
  const [gesehen] = await spieleAnrufeAb(chrome, KARTE, [{ ablauf, meta: anrufMeta("en"), ...optionen }]);
  return Object.fromEntries(Object.entries(gesehen).map(([wann, { inhalt, fussRechts, schritteOffen }]) => [wann, { inhalt, fussRechts, schritteOffen }]));
}

for (const { womit, eingabe, optionen, nach = TEXTWECHSEL_MS } of [
  { womit: "Ein Mausklick", eingabe: "mausklick" },
  { womit: "Ein Fingertipp", eingabe: "fingertipp", optionen: { finger: true } },
  { womit: "Die Eingabetaste", eingabe: "enter" },
  { womit: "Die Leertaste", eingabe: "leertaste" },
  { womit: "Ein Mausklick bei „Bewegung reduzieren“ sofort", eingabe: "mausklick", optionen: { bewegung: "reduce" }, nach: EIN_BILD_MS },
]) {
  test(`Nächste Schritte: ${womit} zeigt wer, was und bis wann statt des Ergebnisses, noch einmal bringt das Ergebnis zurück, und Vorleseprogramme erfahren beides`, IM_BROWSER, async () => {
    const gesehen = await spieleAb([
      ...NACH_DEM_ANRUF, ["schau", "vorher"], [eingabe, "2 next steps"], ["warte", nach], ["schau", "offen"], [eingabe, "2 next steps"], ["warte", nach], ["schau", "wiederZu"],
    ], optionen);
    assert.deepEqual(gesehen, { vorher: ZUM_ERGEBNIS, offen: ZU_DEN_SCHRITTEN, wiederZu: ZUM_ERGEBNIS });
  });
}

test("Nächste Schritte: Unten rechts steht bis zum Ende „Cancel call“, danach nichts, und erst mit dem Ergebnis der Knopf für die Schritte", IM_BROWSER, async () => {
  const gesehen = await spieleAb([
    ["placeCall", GESTARTET], ["antwort", { status: "dialing" }], ["warte", 3000], ["schau", "waehlt"],
    ["antwort", SPRICHT], ["warte", 5000], ["schau", "spricht"],
    ["antwort", BEENDET], ["ergebnis", ERGEBNIS], ["warte", 500], ["schau", "fluegelFliegtZurueck"],
    ["warte", 3000], ["schau", "zurueck"],
  ]);
  assert.deepEqual(
    Object.fromEntries(Object.entries(gesehen).map(([wann, { fussRechts }]) => [wann, fussRechts])),
    { waehlt: ["Knopf: Cancel call"], spricht: ["Knopf: Cancel call"], fluegelFliegtZurueck: [], zurueck: ["Knopf: 2 next steps"] },
  );
});

test("Nächste Schritte: Kommt ein neues Ergebnis, während sie offen sind, stehen nur die neuen da", IM_BROWSER, async () => {
  const { danach } = await spieleAb([
    ...NACH_DEM_ANRUF, ["mausklick", "2 next steps"], ["warte", TEXTWECHSEL_MS],
    ["placeCall", { ...ERGEBNIS, next_steps: [RECHNUNG] }], ["warte", TEXTWECHSEL_MS], ["schau", "danach"],
  ]);
  assert.deepEqual(danach, { inhalt: ["Next steps", "Rechnung schicken", "Other party"], fussRechts: ["Knopf: 1 next step"], schritteOffen: ["true"] });
});

test("Nächste Schritte: Bringt ein neues Ergebnis keine mehr, während sie offen sind, steht das neue Ergebnis da", IM_BROWSER, async () => {
  const { danach } = await spieleAb([
    ...NACH_DEM_ANRUF, ["mausklick", "2 next steps"], ["warte", TEXTWECHSEL_MS],
    ["placeCall", { ...KEINE_SCHRITTE, result_summary: "Alles erledigt." }], ["warte", TEXTWECHSEL_MS], ["schau", "danach"],
  ]);
  assert.deepEqual(danach, { inhalt: ["Alles erledigt."], fussRechts: ["Text: No next steps"], schritteOffen: [] });
});

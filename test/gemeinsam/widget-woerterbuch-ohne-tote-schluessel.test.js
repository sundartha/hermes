import { test } from "node:test";
import assert from "node:assert/strict";
import { ergebnisbestandAus, ergebniszeileDerKarte } from "../helpers/anrufkarte-ergebniszeile.js";
import { schluesselbestandAus } from "../helpers/widget-schluesselbestand.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";

const WIDGETS = await ausgelieferteWidgets();
const WIDGET_SCHLUESSEL = schluesselbestandAus(WIDGETS.call);
const TOTE_SCHLUESSEL = ["Goal", "Outcome", "Goal reached", "Goal not reached"];
const UEBERSETZUNGEN_VON_RESULT_BEING_EVALUATED = ["Wird ausgewertet", "Évaluation en cours"];

test("Schluesselbestand: Goal, Outcome, Goal reached und Goal not reached fehlen", () => {
  for (const schluessel of TOTE_SCHLUESSEL) {
    assert.equal(WIDGET_SCHLUESSEL.includes(schluessel), false, schluessel);
  }
});

test("Schluesselbestand: Result being evaluated bleibt", () => {
  assert.ok(WIDGET_SCHLUESSEL.includes("Result being evaluated"));
});

for (const [id, html] of Object.entries(WIDGETS)) {
  test(`Woerterbuch in ${id}: das Widget liefert keine eingecheckte Uebersetzung mehr aus, die Beschriftungen kommen mit dem Werkzeugergebnis`, () => {
    assert.doesNotMatch(html, /WIDGET_DICT/, `${id}: kein eingechecktes Woerterbuch im ausgelieferten Widget`);
    for (const uebersetzung of UEBERSETZUNGEN_VON_RESULT_BEING_EVALUATED) {
      assert.equal(html.includes(uebersetzung), false, `${id}: "${uebersetzung}" steht nicht mehr im ausgelieferten Widget`);
    }
  });
}

const ERGEBNIS_SCHLUESSEL = ergebnisbestandAus(WIDGETS.call);
const GRUENDE_MIT_SATZ = ["menu-only", "mailbox", "declined", "content-guardrail", "provider-error"];
const PLATZHALTER = /\{[^}]+\}/g;
const markeFuer = (nummer) => `«ergebnis-${String(nummer)}»`;
const DEUTSCHE_UND_FRANZOESISCHE_ERGEBNISSAETZE = ["Nicht erledigt:", "Non effectué", "Bestätigt von", "Confirmé par", "Zum Termin wurde", "Rien n'a été confirmé"];

const ERGEBNISSE_MIT_GRUND_ODER_TERMIN = [
  ...GRUENDE_MIT_SATZ.map((grund) => ({ result_state: "not_done", result_reason: grund, appointment: null })),
  { result_state: "unconfirmed", result_reason: null, appointment: { confirmed: false, at: "2026-12-20T15:00", confirmed_by: null } },
  { result_state: "done_confirmed", result_reason: null, appointment: { confirmed: true, at: null, confirmed_by: null } },
];

test("Ergebnisbestand: jeder Schluessel aus ERGEBNIS_SCHLUESSEL erscheint in der Karte, wenn der passende Grund oder Termin vorliegt", () => {
  assert.ok(ERGEBNIS_SCHLUESSEL.length > 0, "das Widget bringt var ERGEBNIS_SCHLUESSEL mit");
  const beschriftungen = Object.fromEntries(
    ERGEBNIS_SCHLUESSEL.map((schluessel, nummer) => [schluessel, [markeFuer(nummer), ...(schluessel.match(PLATZHALTER) ?? [])].join(" ")]),
  );
  const meta = { "hermes/locale": "es", "hermes/labels": beschriftungen };
  const zeilen = ERGEBNISSE_MIT_GRUND_ODER_TERMIN.map(
    (ergebnis) => ergebniszeileDerKarte(WIDGETS.call, { meta, ergebnis: { result_summary: "Resumen.", objective_achieved: false, result_pending: false, ...ergebnis } }).text,
  ).join("\n");
  const tot = ERGEBNIS_SCHLUESSEL.filter((_, nummer) => !zeilen.includes(markeFuer(nummer)));
  assert.deepEqual(tot, [], `jeder Ergebnisschluessel wird von der Karte genutzt:\n${zeilen}`);
});

for (const [id, html] of Object.entries(WIDGETS)) {
  test(`Ergebnisbestand in ${id}: im ausgelieferten Widget steht kein deutscher oder franzoesischer Ergebnissatz`, () => {
    for (const satz of DEUTSCHE_UND_FRANZOESISCHE_ERGEBNISSAETZE) assert.equal(html.includes(satz), false, `${id}: "${satz}" steht nicht im Widget`);
  });
}

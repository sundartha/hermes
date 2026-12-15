import { test } from "node:test";
import assert from "node:assert/strict";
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

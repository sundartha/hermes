import { test } from "node:test";
import assert from "node:assert/strict";
import { ausKarte } from "../helpers/anrufkarte-quelle.js";
import { schluesselbestandAus } from "../helpers/widget-schluesselbestand.js";
import { ausgelieferteWidgets } from "../gemeinsam/ausgelieferte-widgets.js";

test("[NIE3] sind alle Leitungen belegt, zeigt die Anrufkarte At capacity, und jeder Fehlergrund hat einen uebersetzbaren Text", async () => {
  const beschriftungen = await ausKarte("konstanten", "FAILURE_REASON_LABELS");
  assert.equal(beschriftungen["at-capacity"], "At capacity");
  const uebersetzbar = schluesselbestandAus((await ausgelieferteWidgets()).call);
  const ohneText = Object.entries(beschriftungen).filter(([, text]) => !uebersetzbar.includes(text));
  assert.deepEqual(ohneText, [], "Fehlergruende, deren Text im Schluesselbestand der Uebersetzungen fehlt");
});

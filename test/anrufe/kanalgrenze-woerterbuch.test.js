import { test } from "node:test";
import assert from "node:assert/strict";
import { schluesselbestandAus } from "../helpers/widget-schluesselbestand.js";
import { ausgelieferteWidgets } from "../gemeinsam/ausgelieferte-widgets.js";

const WIDGET_SCHLUESSEL = schluesselbestandAus((await ausgelieferteWidgets()).call);
const BESCHRIFTUNG = "At capacity";

test("[NIE3] At capacity steht im englischen Schluesselbestand, aus dem die Beschriftungen jeder Sprache erzeugt werden", () => {
  assert.ok(WIDGET_SCHLUESSEL.includes(BESCHRIFTUNG), `${BESCHRIFTUNG} fehlt im Schluesselbestand`);
});

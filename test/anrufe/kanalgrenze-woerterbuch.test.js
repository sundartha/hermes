import { test } from "node:test";
import assert from "node:assert/strict";
import { WIDGET_SCHLUESSEL } from "../../src/ui/widget-i18n.js";

const BESCHRIFTUNG = "At capacity";

test("[NIE3] At capacity steht im englischen Schluesselbestand, aus dem die Beschriftungen jeder Sprache erzeugt werden", () => {
  assert.ok(WIDGET_SCHLUESSEL.includes(BESCHRIFTUNG), `${BESCHRIFTUNG} fehlt im Schluesselbestand`);
});

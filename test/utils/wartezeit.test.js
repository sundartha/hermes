import assert from "node:assert/strict";
import { test } from "node:test";

import { wartezeitS } from "../../src/utils/wartezeit.ts";

const um = (uhrzeit) => `2026-12-29T${uhrzeit}Z`;

for (const { fall, von, bis, sekunden } of [
  { fall: "13 Sekunden Abstand sind 13 Sekunden", von: um("12:00:00.000"), bis: um("12:00:13.000"), sekunden: 13 },
  { fall: "eine Viertelsekunde bleibt eine Viertelsekunde", von: um("12:00:00.000"), bis: um("12:00:00.250"), sekunden: 0.25 },
  { fall: "gleicher Beginn und gleiches Ende sind 0 Sekunden", von: um("12:00:00.000"), bis: um("12:00:00.000"), sekunden: 0 },
  { fall: "liegt das Ende 0,7 Sekunden vor dem Beginn, gehen nur die Uhren auseinander: 0 Sekunden", von: um("12:00:00.700"), bis: um("12:00:00.000"), sekunden: 0 },
  { fall: "liegt das Ende genau 1 Sekunde vor dem Beginn, sind es noch 0 Sekunden", von: um("12:00:01.000"), bis: um("12:00:00.000"), sekunden: 0 },
  { fall: "liegt das Ende mehr als 1 Sekunde vor dem Beginn, ist die Angabe falsch: kein Wert", von: um("12:00:01.001"), bis: um("12:00:00.000"), sekunden: null },
  { fall: "liegt das Ende 10 Sekunden vor dem Beginn, gibt es keinen Wert statt einer scheinbar perfekten 0", von: um("12:00:10.000"), bis: um("12:00:00.000"), sekunden: null },
  { fall: "ohne Beginn gibt es keinen Wert", von: null, bis: um("12:00:13.000"), sekunden: null },
  { fall: "fehlt die Angabe des Beginns ganz, gibt es keinen Wert", von: undefined, bis: um("12:00:13.000"), sekunden: null },
  { fall: "mit unlesbarem Beginn gibt es keinen Wert", von: "gestern", bis: um("12:00:13.000"), sekunden: null },
  { fall: "ohne Ende gibt es keinen Wert", von: um("12:00:00.000"), bis: null, sekunden: null },
  { fall: "fehlt die Angabe des Endes ganz, gibt es keinen Wert", von: um("12:00:00.000"), bis: undefined, sekunden: null },
  { fall: "mit unlesbarem Ende gibt es keinen Wert", von: um("12:00:00.000"), bis: "", sekunden: null },
])
  test(`Wartezeit: ${fall}`, () => {
    assert.equal(wartezeitS({ von, bis }), sekunden);
  });

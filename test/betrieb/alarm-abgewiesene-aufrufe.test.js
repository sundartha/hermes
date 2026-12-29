import assert from "node:assert/strict";
import { test } from "node:test";

import { DIENSTE, JETZT_MS, routenReihen } from "../last/grafana-welt.js";
import { werteAlarmAus } from "./alarm-auswertung.js";

const MINUTE_MS = 60_000;

const vorMinuten = (minuten, anzahl) => ({ umMs: JETZT_MS - minuten * MINUTE_MS, ms: 20, anzahl });

const gute = (dienst, anzahl, instanz = "a") =>
  routenReihen({ aufruf: "GET /preise", dienst, instanz, aufrufe: [vorMinuten(120, 50_000), vorMinuten(5, anzahl)] });

const abgewiesene = (dienst, anzahl, { instanz = "a", minuten = 3 } = {}) =>
  routenReihen({ aufruf: "GET /auth/login", statusklasse: "429", dienst, instanz, aufrufe: [vorMinuten(minuten, anzahl)] });

const { produktion, test: staging } = DIENSTE;

const LAGEN = [
  ["20 von 1000 Antworten der Produktion sind 429, die ersten seit dem Start und alle in einer Minute", "meldet", [gute(produktion, 980), abgewiesene(produktion, 20)]],
  ["19 von 1000 Antworten der Produktion sind 429", "meldet nicht", [gute(produktion, 981), abgewiesene(produktion, 19)]],
  ["20 von 2000 Antworten der Produktion sind 429, genau 1 Prozent", "meldet nicht", [gute(produktion, 1980), abgewiesene(produktion, 20)]],
  ["21 von 2000 Antworten der Produktion sind 429", "meldet", [gute(produktion, 1979), abgewiesene(produktion, 21)]],
  [
    "zwei Server der Produktion weisen je 10 Aufrufe ab, zusammen 20 von 1000",
    "meldet",
    [gute(produktion, 490, "a"), abgewiesene(produktion, 10, { instanz: "a" }), gute(produktion, 490, "b"), abgewiesene(produktion, 10, { instanz: "b" })],
  ],
  ["ein Lasttest bekommt auf Staging 500 mal 429, die Produktion weist nichts ab", "meldet nicht", [gute(produktion, 1000), gute(staging, 500), abgewiesene(staging, 500)]],
  ["20 von 1000 Antworten der Produktion sind 429, dazu kommen 100.000 gute auf Staging", "meldet", [gute(produktion, 980), abgewiesene(produktion, 20), gute(staging, 100_000)]],
  ["die Produktion wies vor 20 Minuten 500 Aufrufe ab und seitdem keinen", "meldet nicht", [gute(produktion, 1000), abgewiesene(produktion, 500, { minuten: 20 })]],
  ["die Produktion hat noch nie einen Aufruf abgewiesen", "meldet nicht", [gute(produktion, 1000)]],
];

for (const [lage, erwartet, reihen] of LAGEN) {
  test(`Grafana ${erwartet}: ${lage}`, async () => {
    const { ergebnis, gemessen } = await werteAlarmAus("abgewiesene-aufrufe", reihen.flat());
    assert.equal(ergebnis, erwartet, `Anteil der Abweisungen ${gemessen}`);
  });
}

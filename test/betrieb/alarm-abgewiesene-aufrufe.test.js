import assert from "node:assert/strict";
import { test } from "node:test";

import ALARMREGELN from "../../docs/betrieb/grafana/alarmregeln.json" with { type: "json" };
import { DIENSTE, JETZT_MS, routenReihen } from "../last/grafana-welt.js";
import { prometheus } from "../last/prometheus-nachbau.js";

const UID = "abgewiesene-aufrufe";
const MINUTE_S = 60;
const MINUTE_MS = 60_000;
const JETZT_S = JETZT_MS / 1000;
const UEBERSCHRITTEN = { gt: (wert, grenze) => wert > grenze, lt: (wert, grenze) => wert < grenze };

const vorMinuten = (minuten, anzahl) => ({ umMs: JETZT_MS - minuten * MINUTE_MS, ms: 20, anzahl });

const gute = (dienst, anzahl, instanz = "a") =>
  routenReihen({ aufruf: "GET /preise", dienst, instanz, aufrufe: [vorMinuten(120, 50_000), vorMinuten(5, anzahl)] });

const abgewiesene = (dienst, anzahl, { instanz = "a", minuten = 3 } = {}) =>
  routenReihen({ aufruf: "GET /auth/login", statusklasse: "429", dienst, instanz, aufrufe: [vorMinuten(minuten, anzahl)] });

function liesRegel() {
  const regel = ALARMREGELN.find(({ uid }) => uid === UID);
  assert.ok(regel, `docs/betrieb/grafana/alarmregeln.json hat keine Regel ${UID}: Häufen sich Abweisungen (429), meldet Grafana nichts`);
  const teil = (refId) => regel.data.find((eintrag) => eintrag.refId === refId);
  const { relativeTimeRange: fenster, model: abfrage } = teil("A");
  const [{ evaluator }] = teil("C").model.conditions;
  return { abfrage: abfrage.expr, fenster, vergleich: evaluator.type, grenze: evaluator.params[0] };
}

async function letzterVorhandenerWertJeReiheImFenster(reihen, { abfrage, fenster }) {
  const rechne = prometheus(reihen);
  const letzte = new Map();
  for (let alterS = fenster.from; alterS >= fenster.to; alterS -= MINUTE_S) {
    const antwort = await rechne(abfrage, { jetztS: JETZT_S, zeitpunktS: JETZT_S - alterS }).json();
    assert.equal(antwort.status, "success", antwort.error);
    for (const { metric, value } of antwort.data.result) letzte.set(JSON.stringify(metric), Number(value[1]));
  }
  return [...letzte.values()];
}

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
    const regel = liesRegel();
    const werte = await letzterVorhandenerWertJeReiheImFenster(reihen.flat(), regel);
    const ergebnis = werte.some((wert) => UEBERSCHRITTEN[regel.vergleich](wert, regel.grenze)) ? "meldet" : "meldet nicht";
    assert.equal(ergebnis, erwartet, `Anteil der Abweisungen ${werte.join(", ") || "ohne Wert"}, Grenze ${regel.grenze}`);
  });
}

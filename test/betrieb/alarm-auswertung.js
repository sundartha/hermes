import assert from "node:assert/strict";

import ALARMREGELN from "../../docs/betrieb/grafana/alarmregeln.json" with { type: "json" };
import { JETZT_MS } from "../last/grafana-welt.js";
import { prometheus } from "../last/prometheus-nachbau.js";

const MINUTE_S = 60;
const JETZT_S = JETZT_MS / 1000;
const UEBERSCHRITTEN = { gt: (wert, grenze) => wert > grenze, lt: (wert, grenze) => wert < grenze };

function liesRegel(uid) {
  const regel = ALARMREGELN.find((eintrag) => eintrag.uid === uid);
  assert.ok(regel, `docs/betrieb/grafana/alarmregeln.json hat keine Regel ${uid}: Grafana meldet dazu nichts`);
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

export async function werteAlarmAus(uid, reihen) {
  const { grenze, vergleich, ...regel } = liesRegel(uid);
  const werte = await letzterVorhandenerWertJeReiheImFenster(reihen, regel);
  return {
    ergebnis: werte.some((wert) => UEBERSCHRITTEN[vergleich](wert, grenze)) ? "meldet" : "meldet nicht",
    gemessen: `${werte.join(", ") || "ohne Wert"}, Grenze ${grenze}`,
  };
}

import assert from "node:assert/strict";

import ALARMREGELN from "../../docs/betrieb/grafana/alarmregeln.json" with { type: "json" };
import ANRUFREGELN from "../../docs/betrieb/grafana/anrufregeln.json" with { type: "json" };
import BETRIEBSREGELN from "../../docs/betrieb/grafana/betriebsregeln.json" with { type: "json" };
import { JETZT_MS } from "../last/grafana-welt.js";
import { prometheus } from "../last/prometheus-nachbau.js";

const MINUTE_S = 60;
const JETZT_S = JETZT_MS / 1000;
const UEBERSCHRITTEN = { gt: (wert, grenze) => wert > grenze, lt: (wert, grenze) => wert < grenze };

const SEKUNDEN_JE = { s: 1, m: MINUTE_S };
const sekunden = (dauer) => Number(dauer.slice(0, -1)) * SEKUNDEN_JE[dauer.at(-1)];

function liesRegel(uid) {
  const regel = [...ALARMREGELN, ...ANRUFREGELN, ...BETRIEBSREGELN].find((eintrag) => eintrag.uid === uid);
  assert.ok(regel, `alarmregeln.json, anrufregeln.json und betriebsregeln.json in docs/betrieb/grafana haben keine Regel ${uid}: Grafana meldet dazu nichts`);
  const teil = (refId) => regel.data.find((eintrag) => eintrag.refId === refId);
  const { relativeTimeRange: fenster, model: abfrage } = teil("A");
  const [{ evaluator }] = teil("C").model.conditions;
  return { abfrage: abfrage.expr, fenster, vergleich: evaluator.type, grenze: evaluator.params[0], wartezeitS: sekunden(regel.for) };
}

async function letzterVorhandenerWertJeReiheImFenster(reihen, { abfrage, fenster }, vorS = 0) {
  const rechne = prometheus(reihen);
  const letzte = new Map();
  for (let alterS = fenster.from; alterS >= fenster.to; alterS -= MINUTE_S) {
    const antwort = await rechne(abfrage, { jetztS: JETZT_S, zeitpunktS: JETZT_S - vorS - alterS }).json();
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

export async function meldetNachWartezeit(uid, reihen, { seitMinuten }) {
  const { grenze, vergleich, wartezeitS, ...regel } = liesRegel(uid);
  let ueberschrittenS = 0;
  let laengsteS = 0;
  for (let vorS = seitMinuten * MINUTE_S; vorS >= 0; vorS -= MINUTE_S) {
    const werte = await letzterVorhandenerWertJeReiheImFenster(reihen, regel, vorS);
    ueberschrittenS = werte.some((wert) => UEBERSCHRITTEN[vergleich](wert, grenze)) ? ueberschrittenS + MINUTE_S : 0;
    laengsteS = Math.max(laengsteS, ueberschrittenS);
  }
  return {
    ergebnis: laengsteS > wartezeitS ? "meldet" : "meldet nicht",
    gemessen: `${laengsteS / MINUTE_S} Minuten am Stück über der Grenze ${grenze}, Wartezeit ${wartezeitS / MINUTE_S} Minuten`,
  };
}

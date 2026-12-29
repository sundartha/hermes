import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";

import { seedCall } from "../helpers.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { WARTEZEIT, exportNachJetzt, merkmaleVon, messwerteUmgebung, wartezeitMetrik, wartezeitenBisJetzt } from "../gemeinsam/wartezeit-export.js";
import { FERTIG, OHNE_GESPROCHENE_ZEILE, folgenVon } from "./gespraech-nach-auflegen.js";
import {
  DRITTER_VERSUCH_NACH_MS, SEKUNDE_MS, ZWEITER_VERSUCH_NACH_MS,
  aufgelegt, bewertungGescheitert, eingehendAufgelegt, ergebnisDa, erwarteErgebnisAusGanzemGespraech, erwarteKeineAuswertungMoeglich, gefragtOhneErgebnis, legeAuf, starteWelt, verbunden, warte,
} from "./welt-nach-auflegen.js";
import { auflegenAnBeidenInstanzen, bisGemeldet, eingehendAufgelegtAnBeidenInstanzen, mitZweiInstanzen } from "./zwei-instanzen-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const ZWEI_SERVER = { timeout: 180_000 };
const STRECKE = "auflegen_bis_ergebnis";
const STUFEN_S = [0.25, 0.5, 1, 2, 4, 8, 15, 30, 60];
const KLINGELT_NOCH_SQL = "UPDATE call SET answered_at = NULL, bridged_at = NULL, elevenlabs_conversation_id = NULL WHERE id = $1";
const ZUSAMMENFASSUNGEN_SQL = "UPDATE settings SET allow_summaries = $2 WHERE tenant_id = $1";

let empfaenger;
let welt;

before(async () => {
  empfaenger = await startEmpfaenger();
  welt = await starteWelt({ env: messwerteUmgebung(empfaenger) });
}, START);

after(async () => {
  await welt?.stop();
  await empfaenger?.stop();
});

const gemessen = (t) => wartezeitenBisJetzt(t, empfaenger, STRECKE);

async function neuGemessen(t, vorher) {
  const jetzt = await gemessen(t);
  return { werte: jetzt.werte - vorher.werte, sekunden: jetzt.sekunden - vorher.sekunden };
}

async function ergebnisNach(t, { id, beende, sekunden }) {
  await beende(welt, id);
  await gefragtOhneErgebnis(t, welt, id);
  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(sekunden * SEKUNDE_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
}

for (const { richtung, id, beende } of [
  { richtung: "ausgehenden", id: "call_wartezeit_ausgehend", beende: aufgelegt },
  { richtung: "eingehenden", id: "call_wartezeit_eingehend", beende: eingehendAufgelegt },
])
  test(`Ist die Zusammenfassung eines ${richtung} Anrufs 13 Sekunden nach dem Auflegen gespeichert, misst Hermes genau eine Wartezeit von 13 Sekunden`, GRENZE, async (t) => {
    const vorher = await gemessen(t);

    await ergebnisNach(t, { id, beende, sekunden: 13 });

    assert.deepEqual(await neuGemessen(t, vorher), { werte: 1, sekunden: 13 });
  });

test("Gelingt die Zusammenfassung erst beim zweiten Versuch nach 5 Minuten und 1 Sekunde, zählt die ganze Zeit seit dem Auflegen", GRENZE, async (t) => {
  const id = "call_wartezeit_zweiter_versuch";
  const vorher = await gemessen(t);
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.stoere(id);
  await aufgelegt(welt, id);
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 1 });

  welt.modell.behebe(id);
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, modellaufrufe: 2 });

  assert.deepEqual(await neuGemessen(t, vorher), { werte: 1, sekunden: 301 });
});

async function niemandHebtAb(t, id) {
  await verbunden(welt, id);
  await welt.srv.sql(KLINGELT_NOCH_SQL, [id]);
  await legeAuf(welt, id);
  await warte(t, welt, { worauf: `Meldung an den Kunden, dass ${id} niemanden erreicht hat`, bis: async () => {
    const { meldungen } = await folgenVon(welt.srv.sql, id);
    return meldungen.length > 0;
  } });
}

async function niemandSpricht(t, id) {
  welt.anbieter.gespraechIst(id, OHNE_GESPROCHENE_ZEILE);
  await aufgelegt(welt, id);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id });
}

async function zusammenfassungenAbgeschaltet(t, id) {
  const schalte = (an) => welt.srv.sql(ZUSAMMENFASSUNGEN_SQL, [seedCall().tenantId, an]);
  t.after(() => schalte(true));
  await schalte(false);
  welt.anbieter.gespraechIst(id, FERTIG);
  await aufgelegt(welt, id);
  assert.equal((await ergebnisDa(t, welt, id)).result_summary, null, "Vorbedingung: der Anruf ist ohne Zusammenfassung abgeschlossen");
  await schalte(true);
}

async function alleVersucheScheitern(t, id) {
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.stoere(id);
  await aufgelegt(welt, id);
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 1 });
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 2 });
  await welt.vergehen(DRITTER_VERSUCH_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id, modellaufrufe: 3 });
}

for (const { fall, id, ohneErgebnis } of [
  { fall: "Hebt niemand ab", id: "call_wartezeit_niemand_hebt_ab", ohneErgebnis: niemandHebtAb },
  { fall: "Hat das Gespräch keine gesprochene Zeile", id: "call_wartezeit_niemand_spricht", ohneErgebnis: niemandSpricht },
  { fall: "Hat der Kunde Zusammenfassungen abgeschaltet", id: "call_wartezeit_abgeschaltet", ohneErgebnis: zusammenfassungenAbgeschaltet },
  { fall: "Scheitern alle drei Versuche der Zusammenfassung", id: "call_wartezeit_alle_scheitern", ohneErgebnis: alleVersucheScheitern },
])
  test(`${fall}, misst Hermes keine Wartezeit; der nächste Anruf mit Zusammenfassung nach 4 Sekunden ist der einzige Wert`, GRENZE, async (t) => {
    const vorher = await gemessen(t);

    await ohneErgebnis(t, id);
    await ergebnisNach(t, { id: id.replace("call_", "call_danach_"), beende: aufgelegt, sekunden: 4 });

    assert.deepEqual(await neuGemessen(t, vorher), { werte: 1, sekunden: 4 });
  });

test("Die Wartezeit steht in Sekunden mit Stufen von 0,25 bis 60 im Export und nennt nur die Strecke, keinen Anruf und keinen Kunden", GRENZE, async (t) => {
  await ergebnisNach(t, { id: "call_wartezeit_stufen", beende: aufgelegt, sekunden: 4 });

  const metrik = wartezeitMetrik(await exportNachJetzt(t, empfaenger));

  const punkte = metrik?.histogram.dataPoints.map((punkt) => ({ merkmale: merkmaleVon(punkt), stufen: punkt.explicitBounds }));
  assert.deepEqual({ einheit: metrik?.unit, punkte }, { einheit: "s", punkte: [{ merkmale: { strecke: STRECKE }, stufen: STUFEN_S }] });
});

const SDK_URL = pathToFileURL(createRequire(import.meta.url).resolve("@opentelemetry/sdk-metrics")).href;
const MESSUNG_WIRFT = "[test-sonde] Wartezeit erfassen wirft";
const WERFENDE_WARTEZEIT = [
  `const { MeterProvider } = await import(${JSON.stringify(SDK_URL)});`,
  "const echt = MeterProvider.prototype.getMeter;",
  "MeterProvider.prototype.getMeter = function (...args) {",
  "  const meter = echt.apply(this, args);",
  "  const echtesHistogramm = meter.createHistogram.bind(meter);",
  "  meter.createHistogram = (name, ...rest) => {",
  "    const histogramm = echtesHistogramm(name, ...rest);",
  `    if (name === ${JSON.stringify(WARTEZEIT)}) histogramm.record = () => { console.log(${JSON.stringify(MESSUNG_WIRFT)}); throw new Error("Messung kaputt"); };`,
  "    return histogramm;",
  "  };",
  "  return meter;",
  "};",
].join("\n");

test("Scheitert das Messen der Wartezeit, bekommt der Kunde trotzdem seine Zusammenfassung und genau eine Meldung", START, async (t) => {
  const eigenerEmpfaenger = await startEmpfaenger();
  t.after(() => eigenerEmpfaenger.stop());
  const eigene = await starteWelt({
    env: { ...messwerteUmgebung(eigenerEmpfaenger), NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(WERFENDE_WARTEZEIT)}` },
  });
  t.after(() => eigene.stop());
  const id = "call_wartezeit_messung_wirft";
  eigene.anbieter.gespraechIst(id, FERTIG);

  await aufgelegt(eigene, id);

  await erwarteErgebnisAusGanzemGespraech(t, eigene, { callId: id });
  await exportNachJetzt(t, eigenerEmpfaenger);
  const { stdout } = eigene.srv;
  const gescheitert = stdout.split("\n").filter((zeile) => zeile === MESSUNG_WIRFT);
  assert.equal(gescheitert.length, 1, "Vorbedingung: das Messen der Wartezeit ist bei diesem Anruf einmal gescheitert");
});

test("Melden zwei Server das Ende derselben 20 Anrufe, ergeben ihre Messwerte zusammen genau eine Wartezeit je Anruf", ZWEI_SERVER, async (t) => {
  const ausgehende = Array.from({ length: 10 }, (_leer, nr) => `call_wartezeit_zwei_server_aus_${nr}_ende`);
  const eingehende = Array.from({ length: 10 }, (_leer, nr) => `call_wartezeit_zwei_server_ein_${nr}_ende`);
  const danach = "call_wartezeit_zwei_server_danach";
  const beideEmpfaenger = [await startEmpfaenger(), await startEmpfaenger()];
  t.after(() => Promise.all(beideEmpfaenger.map((einer) => einer.stop())));
  const lauf = async (beide) => {
    for (const id of [...ausgehende, ...eingehende, danach]) beide.anbieter.gespraechIst(id, FERTIG);

    await Promise.all([auflegenAnBeidenInstanzen(beide, ausgehende), eingehendAufgelegtAnBeidenInstanzen(beide, eingehende)]);
    await bisGemeldet(beide, [...ausgehende, ...eingehende]);
    await auflegenAnBeidenInstanzen(beide, [danach]);
    await bisGemeldet(beide, [danach]);

    const jeServer = await Promise.all(beideEmpfaenger.map((einer) => wartezeitenBisJetzt(t, einer, STRECKE)));
    assert.equal(jeServer[0].werte + jeServer[1].werte, 21, `20 Anrufe und einer danach, gemessen je Server: ${JSON.stringify(jeServer)}`);
  };
  await mitZweiInstanzen(t, lauf, beideEmpfaenger.map(messwerteUmgebung));
});

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { mcpPost, readToolResult } from "../helpers.js";
import {
  ERGEBNIS_FELDER, MIT_RUECKFRAGEN, antwortVon, ausgehendAusgewertet, eingehendAusgewertet, eintragInListe, ergebnisFelder, ergebnisUeberall, zeileZu, erwarteGleichImPosteingang,
} from "./ergebnis-ueber-werkzeuge.js";
import { FERTIG, GESCHEITERT } from "./gespraech-nach-auflegen.js";
import { ERSTER_ABRUF_NACH_MS, aufgelegt, endstatus, ergebnisDa, wartetAufNaechstenAbruf, starteWelt, verbundenOhneZeilen } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const KARTENNUMMER = "4111 1111 1111 1111";
const KEINE_SCHRITTE = /no next steps/i;
const WIRD_AUSGEWERTET = /evaluat/i;

const GESPRAECH = [
  { role: "agent", message: "Passt Ihnen Dienstag um 10 Uhr?" },
  { role: "user", message: "Ja, Dienstag um 10 Uhr passt. Oder nein, doch nicht." },
];
const ZUGESAGT = { kind: "agreed", text: "Der Termin steht." };
const ABGESAGT = { kind: "declined", text: "Die Praxis nimmt niemanden mehr auf." };
const SCHRITTE = [
  { who: "assistant", what: "Morgen zurückrufen.", until: "2027-01-05" },
  { who: "customer", what: "Unterlagen mitbringen.", until: null },
];
const OHNE_ERGEBNIS = { result_summary: null, result_pending: false, counterparty_answer: null, next_steps: [], no_next_steps: false };

let welt;

before(async () => {
  welt = await starteWelt({ env: MIT_RUECKFRAGEN });
}, START);

after(() => welt?.stop());

const listeLesen = (quelle = welt) => antwortVon(quelle, "list_calls", { language: "de" });

for (const { richtung, id, werteAus } of [
  { richtung: "ausgehenden", id: "call_gleich_ausgehend", werteAus: ausgehendAusgewertet },
  { richtung: "eingehenden", id: "call_gleich_eingehend", werteAus: eingehendAusgewertet },
])
  test(`nach einem ${richtung} Anruf nennen get_call_result, await_call_event und list_calls dasselbe Ergebnis mit allen nächsten Schritten`, GRENZE, async (t) => {
    await werteAus(t, welt, { id, zeilen: GESPRAECH, modell: { reached: "person", counterparty_answer: { ...ZUGESAGT, quote: "Dienstag um 10 Uhr passt" }, next_steps: SCHRITTE } });
    assert.deepEqual(await ergebnisUeberall(welt, id), {
      result_summary: "Kurz.", result_pending: false, reached: "person", counterparty_answer: ZUGESAGT, next_steps: SCHRITTE, no_next_steps: false,
    });
    const zeile = zeileZu(await listeLesen(), id);
    for (const angabe of ["person", "Kurz.", "agreed", ZUGESAGT.text, "assistant", "Morgen zurückrufen.", "2027-01-05", "customer", "Unterlagen mitbringen."]) {
      assert.ok(zeile.includes(angabe), `die Zeile an den Assistenten nennt „${angabe}“ nicht: ${zeile}`);
    }
    assert.doesNotMatch(zeile, KEINE_SCHRITTE);
    assert.doesNotMatch(zeile, /null|undefined/, "ein Schritt ohne Frist nennt keine Frist");
  });

test("bleibt nach dem Anruf nichts zu tun, sagen das alle drei Werkzeuge ausdrücklich", GRENZE, async (t) => {
  const id = "call_gleich_nichts_zu_tun";
  await ausgehendAusgewertet(t, welt, { id, zeilen: GESPRAECH, modell: { reached: "person", counterparty_answer: { ...ABGESAGT, quote: "doch nicht" }, next_steps: [] } });
  assert.deepEqual(await ergebnisUeberall(welt, id), {
    result_summary: "Kurz.", result_pending: false, reached: "person", counterparty_answer: ABGESAGT, next_steps: [], no_next_steps: true,
  });
  const zeile = zeileZu(await listeLesen(), id);
  assert.match(zeile, KEINE_SCHRITTE);
  assert.ok(zeile.includes("declined") && zeile.includes(ABGESAGT.text), `die Absage steht in der Zeile: ${zeile}`);
});

async function erwarteUnbekannteSchritte(id, erwartet) {
  assert.deepEqual(await ergebnisUeberall(welt, id), { ...erwartet, result_pending: false, next_steps: [], no_next_steps: false });
  const zeile = zeileZu(await listeLesen(), id);
  assert.ok(zeile.includes(erwartet.result_summary), `die Zusammenfassung steht in der Zeile: ${zeile}`);
  assert.doesNotMatch(zeile, KEINE_SCHRITTE);
}

for (const { fall, id, schritte } of [
  { fall: "fehlen in der Modellantwort die nächsten Schritte", id: "call_gleich_schritte_fehlen", schritte: undefined },
  { fall: "sind die nächsten Schritte in der Modellantwort ein Text statt einer Liste", id: "call_gleich_schritte_text", schritte: "Praxis zurückrufen" },
  { fall: "sagt in der Modellantwort kein nächster Schritt, was zu tun ist", id: "call_gleich_schritte_ohne_was", schritte: [{ who: "assistant", text: "Praxis zurückrufen" }] },
])
  test(`${fall}, bleibt die Zusammenfassung, und kein Werkzeug behauptet, es gebe nichts zu tun`, GRENZE, async (t) => {
    const summary = "Die Praxis bittet um Rückruf.";
    await ausgehendAusgewertet(t, welt, { id, zeilen: GESPRAECH, modell: { summary, reached: "person", next_steps: schritte } });
    await erwarteUnbekannteSchritte(id, { result_summary: summary, reached: "person", counterparty_answer: null });
  });

for (const { fall, id, result, ziel } of [
  { fall: "ein Ergebnis ohne Angabe zu nächsten Schritten", id: "call_gleich_alt_ohne_schritte", result: { outcome: "Termin am Dienstag." }, ziel: null },
  { fall: "nur Zusammenfassung und Ziel", id: "call_gleich_alt_nur_ziel", result: null, ziel: "true" },
])
  test(`ist zu einem alten Anruf ${fall} gespeichert, behauptet kein Werkzeug, es gebe nichts zu tun`, GRENZE, async (t) => {
    await eingehendAusgewertet(t, welt, { id, zeilen: GESPRAECH, modell: { reached: "person" } });
    await welt.srv.sql("UPDATE call SET result = $2::jsonb, objective_achieved = $3, menu_only = NULL WHERE id = $1", [id, result && JSON.stringify(result), ziel]);
    await erwarteUnbekannteSchritte(id, { result_summary: "Kurz.", reached: null, counterparty_answer: null });
    await erwarteGleichImPosteingang(welt, id);
  });

test("solange der Anruf ausgewertet wird, sagt list_calls genau das und behauptet nicht, es gebe nichts zu tun", GRENZE, async (t) => {
  const id = await aufgelegt(welt, "call_gleich_offen");
  await wartetAufNaechstenAbruf(t, welt, id);
  await welt.srv.sql("UPDATE call SET summary = 'Vorläufig.' WHERE id = $1", [id]);
  const liste = await listeLesen();
  const erwartet = { ...OHNE_ERGEBNIS, result_pending: true, reached: null };
  assert.deepEqual(ergebnisFelder("list_calls", eintragInListe(liste, id)), erwartet);
  const { structuredContent } = await antwortVon(welt, "get_call_result", { call_id: id, language: "de" });
  assert.deepEqual(ergebnisFelder("get_call_result", structuredContent), erwartet);
  const zeile = zeileZu(liste, id);
  assert.match(zeile, WIRD_AUSGEWERTET);
  assert.doesNotMatch(zeile, KEINE_SCHRITTE);
  assert.ok(!JSON.stringify(liste).includes("Vorläufig."), "ein vorläufiger Text ist kein Ergebnis");
});

async function erwarteOhneAuswertung(quelle, id, reached) {
  assert.deepEqual(await ergebnisUeberall(quelle, id), { ...OHNE_ERGEBNIS, reached });
  const zeile = zeileZu(await listeLesen(quelle), id);
  assert.doesNotMatch(zeile, KEINE_SCHRITTE);
  assert.doesNotMatch(zeile, WIRD_AUSGEWERTET);
}

test("ist keine Auswertung möglich, behauptet kein Werkzeug, es gebe nichts zu tun", GRENZE, async (t) => {
  const id = "call_gleich_nicht_moeglich";
  welt.anbieter.gespraechIst(id, GESCHEITERT);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, id);
  await erwarteOhneAuswertung(welt, id, null);
});

test("hat niemand abgenommen, behauptet kein Werkzeug, es gebe nichts zu tun", GRENZE, async () => {
  const id = await verbundenOhneZeilen(welt, "call_gleich_nicht_abgenommen");
  await welt.srv.sql("UPDATE call SET answered_at = NULL, bridged_at = NULL WHERE id = $1", [id]);
  assert.equal(await endstatus(welt, id, { status: "no-answer" }), HTTP_OK);
  await erwarteOhneAuswertung(welt, id, "nobody");
});

test("hat der Kunde Zusammenfassungen abgeschaltet, behauptet kein Werkzeug, es gebe nichts zu tun", START, async (t) => {
  const eigene = await starteWelt({ allowSummaries: false, env: MIT_RUECKFRAGEN });
  t.after(() => eigene.stop());
  const id = "call_gleich_abgeschaltet";
  eigene.anbieter.gespraechIst(id, FERTIG);
  await aufgelegt(eigene, id);
  await eigene.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, eigene, id);
  await erwarteOhneAuswertung(eigene, id, null);
});

test("list_calls maskiert eine Kartennummer in Zusammenfassung, Antwort der Gegenseite und nächstem Schritt", GRENZE, async (t) => {
  const id = "call_gleich_karte";
  await ausgehendAusgewertet(t, welt, {
    id,
    zeilen: GESPRAECH,
    modell: {
      summary: `Bezahlt mit Karte ${KARTENNUMMER}.`,
      reached: "person",
      counterparty_answer: { kind: "agreed", text: `Belastet Karte ${KARTENNUMMER}.`, quote: "Dienstag um 10 Uhr passt" },
      next_steps: [{ who: "customer", what: `Karte ${KARTENNUMMER} prüfen.`, until: null }],
    },
  });
  const liste = await listeLesen();
  const { result_summary: zusammenfassung, counterparty_answer: antwort, next_steps: schritte } = eintragInListe(liste, id);
  assert.deepEqual({ zusammenfassung, antwort, schritte }, {
    zusammenfassung: "Bezahlt mit Karte ****1111.",
    antwort: { kind: "agreed", text: "Belastet Karte ****1111." },
    schritte: [{ who: "customer", what: "Karte ****1111 prüfen.", until: null }],
  });
  assert.ok(!JSON.stringify(liste).includes(KARTENNUMMER), "die Kartennummer steht nirgends in der Antwort, auch nicht im Text");
});

test("alle vier Werkzeuge kündigen die sechs Felder des Ergebnisses in ihrem Ausgabeschema als Pflicht an", GRENZE, async () => {
  const { tools } = await readToolResult(await mcpPost(`${welt.srv.localUrl}/mcp`, null, { jsonrpc: "2.0", id: 1, method: "tools/list" }));
  const schemaVon = (name) => tools.find((werkzeug) => werkzeug.name === name).outputSchema;
  for (const [name, { required }] of Object.entries({
    get_call_result: schemaVon("get_call_result"),
    await_call_event: schemaVon("await_call_event"),
    list_calls: schemaVon("list_calls").properties.calls.items,
    check_inbox: schemaVon("check_inbox").properties.entries.items,
  })) {
    assert.deepEqual(ERGEBNIS_FELDER.filter((feld) => !required.includes(feld)), [], `${name} kündigt nicht alle Felder an`);
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { spieleAnrufeAb } from "../helpers/anrufkarte-ablauf.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM } from "./widget-schmal-messen.mjs";

const chrome = findChrome();
const IM_BROWSER = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const KARTE = (await ausgelieferteWidgets()).call;

const hermes = (text) => ({ role: "agent", text });
const praxis = (text) => ({ role: "counterparty", text });
const GESTARTET = { to: "+492115550142", recipient_name: "Praxis Weber", objective: "Termin am Freitag", status: "dialing", answered_at: null, duration_s: 0, last_transcript_lines: [] };
const ABGEHOBEN = "2026-12-24T10:00:00.000Z";
const spricht = (...zeilen) => ({ status: "in_progress", answered_at: ABGEHOBEN, server_time: "2026-12-24T10:00:06.000Z", last_transcript_lines: zeilen });
const BEENDET = { status: "completed", answered_at: ABGEHOBEN, duration_s: 42, last_transcript_lines: [] };
const ERGEBNIS = { result_summary: "Freitag um zehn ist gebucht.", result_pending: false, reached: "person", counterparty_answer: null, next_steps: [] };

const BEGRUESSUNG = hermes("Guten Tag.");
const LANGER_SATZ = "Guten Tag, hier ist Hermes, ich rufe für Julius Caesar an und möchte am Freitag um acht einen Tisch für vier Personen reservieren, gern am Fenster.";
const LANGER_SATZ_WORT_FUER_WORT = LANGER_SATZ.split(" ").map((_wort, i, woerter) => woerter.slice(0, i + 1).join(" "));

const EIN_BILD_MS = 10;
const TEXTWECHSEL_MS = 400;
const NAECHSTE_ABFRAGE_MS = 5000;
const LANGER_SATZ_DAUERT_MS = 8000;
const SATZWECHSEL_NACH_MS = 2600;
const GEWAEHLT = [["placeCall", GESTARTET], ["antwort", { status: "dialing", last_transcript_lines: [] }], ["warte", 3000]];
const NACH_DER_BEGRUESSUNG = [...GEWAEHLT, ["antwort", spricht(BEGRUESSUNG)], ["warte", NAECHSTE_ABFRAGE_MS]];
const IM_GESPRAECH_OHNE_SATZ = [...GEWAEHLT, ["antwort", spricht()], ["warte", NAECHSTE_ABFRAGE_MS]];

async function spieleAb(ablauf, { bewegung, breite } = {}) {
  const [gesehen] = await spieleAnrufeAb(chrome, KARTE, [{ ablauf, bewegung, breite }]);
  return gesehen;
}

test("Ein neuer Satz erscheint Wort für Wort, bis er ganz dasteht", IM_BROWSER, async () => {
  const { danach } = await spieleAb([...GEWAEHLT, ["abHier"], ["antwort", spricht(hermes("Haben Sie am Freitag etwas frei?"))], ["warte", 3000], ["schau", "danach"]]);
  assert.deepEqual(danach.fachweg, [
    "Assignment: Termin am Freitag", "Hermes", "Hermes: Haben", "Hermes: Haben Sie", "Hermes: Haben Sie am", "Hermes: Haben Sie am Freitag",
    "Hermes: Haben Sie am Freitag etwas", "Hermes: Haben Sie am Freitag etwas frei?",
  ]);
});

test("Ein Vorleseprogramm bekommt den ganzen Satz, auch wenn erst ein paar Wörter zu sehen sind", IM_BROWSER, async () => {
  const { mitten } = await spieleAb([...GEWAEHLT, ["antwort", spricht(hermes(LANGER_SATZ))], ["warte", 1000], ["schau", "mitten"]]);
  assert.deepEqual({ zuSehen: mitten.fach, vorgelesen: mitten.vorgelesen }, { zuSehen: ["Hermes", "Guten Tag,"], vorgelesen: ["Hermes", LANGER_SATZ] });
});

test("Kommen drei neue Sätze auf einmal, laufen sie nacheinander, dazwischen bleibt der fertige Satz kurz stehen", IM_BROWSER, async () => {
  const { inDerPause, danach } = await spieleAb([
    ...NACH_DER_BEGRUESSUNG, ["abHier"], ["antwort", spricht(BEGRUESSUNG, hermes("Haben Sie Freitag frei?"), praxis("Ja, um zehn."), hermes("Das passt."))],
    ["warte", 2400], ["schau", "inDerPause"], ["warte", NAECHSTE_ABFRAGE_MS], ["schau", "danach"],
  ]);
  assert.deepEqual(inDerPause.fach, ["Hermes", "Haben Sie Freitag frei?"], "0,8 s nach dem Ende des ersten Satzes");
  assert.deepEqual(danach.fachweg, [
    "Hermes: Guten Tag.", "Hermes", "Hermes: Haben", "Hermes: Haben Sie", "Hermes: Haben Sie Freitag", "Hermes: Haben Sie Freitag frei?",
    "Praxis Weber", "Praxis Weber: Ja,", "Praxis Weber: Ja, um", "Praxis Weber: Ja, um zehn.", "Hermes", "Hermes: Das", "Hermes: Das passt.",
  ]);
});

test("Kommt ein weiterer Satz, während noch alte laufen und warten, springt die Anzeige zum neuesten", IM_BROWSER, async () => {
  const drei = [BEGRUESSUNG, hermes("Haben Sie am Freitag noch etwas für zwei Personen frei?"), praxis("Ja, um zehn."), hermes("Das passt.")];
  const { vorher, danach } = await spieleAb([
    ...NACH_DER_BEGRUESSUNG, ["antwort", spricht(...drei)], ["warte", NAECHSTE_ABFRAGE_MS], ["schau", "vorher"],
    ["abHier"], ["antwort", spricht(...drei, praxis("Bis Freitag!"))], ["warte", 4000], ["schau", "danach"],
  ]);
  assert.equal(vorher.fach[0], "Praxis Weber", "Testaufbau: Der zweite Satz läuft, der dritte wartet noch");
  assert.deepEqual(danach.fachweg.slice(-3), ["Praxis Weber", "Praxis Weber: Bis", "Praxis Weber: Bis Freitag!"]);
  assert.ok(!danach.fachweg.some((text) => text.includes("Das")), `Der überholte Satz „Das passt.“ erscheint noch: ${JSON.stringify(danach.fachweg)}`);
});

test("Kommt ein neuer Satz, während der alte noch läuft, beginnt der neue sofort und erscheint Wort für Wort", IM_BROWSER, async () => {
  const { vorher, danach } = await spieleAb([
    ...GEWAEHLT, ["antwort", spricht(hermes(LANGER_SATZ))], ["warte", NAECHSTE_ABFRAGE_MS], ["schau", "vorher"],
    ["abHier"], ["antwort", spricht(hermes(LANGER_SATZ), praxis("Ja, um zehn."))], ["warte", 2000], ["schau", "danach"],
  ]);
  assert.equal(vorher.fach[0], "Hermes", "Testaufbau: Der lange Satz ist zu sehen");
  assert.notDeepEqual(vorher.fach, ["Hermes", LANGER_SATZ], "Testaufbau: Der lange Satz läuft noch");
  assert.deepEqual(danach.fachweg.slice(-4), ["Praxis Weber", "Praxis Weber: Ja,", "Praxis Weber: Ja, um", "Praxis Weber: Ja, um zehn."]);
});

test("Wer die Karte mitten im Gespräch öffnet, sieht den neuesten Satz sofort ganz; frühere werden nicht nachgespielt", IM_BROWSER, async () => {
  const { danach } = await spieleAb([["placeCall", GESTARTET], ["warte", TEXTWECHSEL_MS], ["abHier"], ["antwort", spricht(BEGRUESSUNG, hermes("Haben Sie Freitag frei?"), praxis("Ja, um zehn."))], ["warte", 4000], ["schau", "danach"]]);
  assert.deepEqual(danach.fachweg, ["Assignment: Termin am Freitag", "Praxis Weber: Ja, um zehn."]);
});

test("Bringt die nächste Abfrage dieselben Sätze, läuft der Satz weiter und beginnt nicht von vorn", IM_BROWSER, async () => {
  const antwort = ["antwort", spricht(hermes(LANGER_SATZ))];
  const { mitten, danach } = await spieleAb([
    ...GEWAEHLT, ["abHier"], antwort, ["warte", NAECHSTE_ABFRAGE_MS], ["schau", "mitten"], antwort, ["warte", NAECHSTE_ABFRAGE_MS], antwort, ["warte", LANGER_SATZ_DAUERT_MS], ["schau", "danach"],
  ]);
  assert.notDeepEqual(mitten.fach, ["Hermes", LANGER_SATZ], "Testaufbau: Bei der zweiten Antwort läuft der Satz noch");
  assert.deepEqual(danach.fachweg, ["Assignment: Termin am Freitag", "Hermes", ...LANGER_SATZ_WORT_FUER_WORT.map((text) => `Hermes: ${text}`)]);
});

test("Ist ein Satz viel länger als das Fach, bleibt das gerade gesprochene Wort zu sehen", IM_BROWSER, async () => {
  const { nach3s, nach5s, amEnde } = await spieleAb(
    [...GEWAEHLT, ["antwort", spricht(hermes(`${LANGER_SATZ} ${LANGER_SATZ}`))], ["warte", 3000], ["schau", "nach3s"], ["warte", 2000], ["schau", "nach5s"], ["warte", 2 * LANGER_SATZ_DAUERT_MS], ["schau", "amEnde"]],
    { breite: 304 },
  );
  assert.deepEqual(amEnde.fach, ["Hermes", `${LANGER_SATZ} ${LANGER_SATZ}`]);
  assert.deepEqual([nach3s, nach5s, amEnde].map(({ neuestesWortZuSehen }) => neuestesWortZuSehen), [true, true, true], "neuestes Wort zu sehen nach 3 s, 5 s und am Ende");
});

test("Wer während eines langen Satzes nach oben scrollt, kann den Anfang in Ruhe lesen; das nächste Wort zieht den Text nicht wieder nach unten", IM_BROWSER, async () => {
  const { vorher, danach } = await spieleAb(
    [...GEWAEHLT, ["antwort", spricht(hermes(LANGER_SATZ))], ["warte", NAECHSTE_ABFRAGE_MS], ["schau", "vorher"], ["scrolle", 0], ["warte", 2000], ["schau", "danach"]],
    { breite: 304 },
  );
  assert.ok(vorher.scrollstandPx > 0, "Testaufbau: Der Satz ist schon länger als das Fach");
  assert.notDeepEqual(danach.fach, vorher.fach, "Testaufbau: Nach dem Hochscrollen kommen weitere Wörter");
  assert.equal(danach.scrollstandPx, 0, "Scrollstand 2 s nach dem Hochscrollen in px");
});

test("Wird die Karte während eines langen Satzes breiter und wieder schmal, etwa beim Drehen des Handys, bleibt das gerade gesprochene Wort zu sehen", IM_BROWSER, async () => {
  const { schmal, breit, wiederSchmal } = await spieleAb(
    [
      ...GEWAEHLT, ["antwort", spricht(hermes(`${LANGER_SATZ} ${LANGER_SATZ}`))], ["warte", 11500], ["schau", "schmal"],
      ["breite", 440], ["warte", 500], ["schau", "breit"], ["breite", 304], ["warte", 2000], ["schau", "wiederSchmal"],
    ],
    { breite: 304 },
  );
  assert.ok(breit.scrollstandPx < schmal.scrollstandPx, `Testaufbau: Auf der breiten Karte ist der Text kürzer, der Browser rollt selbst zurück (${schmal.scrollstandPx} px, danach ${breit.scrollstandPx} px)`);
  assert.notDeepEqual(wiederSchmal.fach, breit.fach, "Testaufbau: Nach dem Zurückdrehen kommen weitere Wörter");
  assert.equal(wiederSchmal.neuestesWortZuSehen, true, "neuestes Wort zu sehen, 2 s nachdem die Karte wieder schmal ist");
});

test("Überholt eine Antwort die vorige, gilt die neuere: Kein Satz wird ein zweites Mal gesprochen", IM_BROWSER, async () => {
  const [frage, zusage, dank] = [hermes("Haben Sie Freitag frei?"), praxis("Ja, um zehn."), hermes("Das passt.")];
  const { vorher, danach } = await spieleAb([
    ...GEWAEHLT, ["antwort", spricht(frage)], ["warte", 2 * NAECHSTE_ABFRAGE_MS],
    ["antwortAufNeuesteAbfrage", spricht(frage, zusage, dank)], ["warte", NAECHSTE_ABFRAGE_MS], ["schau", "vorher"],
    ["abHier"], ["antwort", spricht(frage, zusage)], ["warte", 3000], ["antwort", spricht(frage, zusage, dank)], ["warte", 3000], ["schau", "danach"],
  ]);
  assert.deepEqual(vorher.fach, ["Hermes", "Das passt."], "Testaufbau: Der neueste Satz ist fertig gesprochen");
  assert.deepEqual(danach.fachweg, ["Hermes: Das passt."], "Texte im Fach nach der verspäteten Antwort");
});

test("Endet der Anruf, während gerade der nächste Satz einblendet, steht dieser Satz ganz da, bis der Flügel zurück ist", IM_BROWSER, async () => {
  const [frage, zusage] = [hermes("Haben Sie Freitag frei?"), praxis("Ja, um zehn.")];
  const { unterwegs } = await spieleAb([
    ...IM_GESPRAECH_OHNE_SATZ, ["warte", NAECHSTE_ABFRAGE_MS], ["antwort", spricht(frage, zusage)], ["warte", SATZWECHSEL_NACH_MS],
    ["antwort", { ...BEENDET, last_transcript_lines: [frage, zusage, hermes("Das passt.")] }], ["warte", 600], ["schau", "unterwegs"],
  ]);
  assert.deepEqual({ fluegel: unterwegs.fluegel, fach: unterwegs.fach }, { fluegel: "unterwegs", fach: ["Praxis Weber", "Ja, um zehn."] });
});

test("Endet der Anruf mitten im Satz, steht dieser Satz ganz da, bis der Flügel zurück ist; wartende Sätze entfallen", IM_BROWSER, async () => {
  const { mitten, unterwegs, zurueck } = await spieleAb([
    ...GEWAEHLT, ["antwort", spricht(hermes(LANGER_SATZ), praxis("Ja, um zehn."))], ["warte", NAECHSTE_ABFRAGE_MS], ["schau", "mitten"],
    ["abHier"], ["antwort", BEENDET], ["ergebnis", ERGEBNIS], ["warte", 730], ["schau", "unterwegs"], ["warte", 3000], ["schau", "zurueck"],
  ]);
  assert.notDeepEqual(mitten.fach, ["Hermes", LANGER_SATZ], "Testaufbau: Der Anruf endet mitten im Satz");
  assert.deepEqual({ fluegel: unterwegs.fluegel, fach: unterwegs.fach }, { fluegel: "unterwegs", fach: ["Hermes", LANGER_SATZ] });
  assert.deepEqual(zurueck.fach, ["Freitag um zehn ist gebucht."]);
  assert.ok(!zurueck.fachweg.some((text) => text.startsWith("Praxis Weber")), `Der wartende Satz erscheint nach dem Ende: ${JSON.stringify(zurueck.fachweg)}`);
});

test("Endet der Anruf mitten im Satz und das Ergebnis fehlt noch, bleibt dieser Satz ganz stehen; der wartende erscheint nicht", IM_BROWSER, async () => {
  const { mitten, danach } = await spieleAb([
    ...GEWAEHLT, ["antwort", spricht(hermes(LANGER_SATZ), praxis("Ja, um zehn."))], ["warte", NAECHSTE_ABFRAGE_MS], ["schau", "mitten"],
    ["abHier"], ["antwort", BEENDET], ["warte", LANGER_SATZ_DAUERT_MS], ["schau", "danach"],
  ]);
  assert.notDeepEqual(mitten.fach, ["Hermes", LANGER_SATZ], "Testaufbau: Der Anruf endet mitten im Satz");
  assert.deepEqual(danach.fachweg, [`Hermes: ${LANGER_SATZ}`]);
});

test("Wer im laufenden Satz nach unten vorausscrollt, wird beim nächsten Wort nicht zurückgezogen", IM_BROWSER, async () => {
  const { gescrollt, spaeter } = await spieleAb(
    [...GEWAEHLT, ["antwort", spricht(hermes(LANGER_SATZ))], ["warte", 800], ["scrolle", 30], ["schau", "gescrollt"], ["warte", 1000], ["schau", "spaeter"]],
    { breite: 304 },
  );
  assert.notDeepEqual(spaeter.fach, gescrollt.fach, "Testaufbau: Nach dem Scrollen kommen weitere Wörter");
  assert.equal(spaeter.scrollstandPx, 30, "Scrollstand 1 s nach dem Scrollen in px");
});

for (const { fall, wer, fluegelPx, buesteGrad } of [
  { fall: "Spricht Hermes, bewegt sich nur der Flügel, die Büste steht still", wer: hermes, fluegelPx: [0.5, 1.5], buesteGrad: [0, 0.1] },
  { fall: "Spricht die Gegenstelle, bewegt sich nur die Büste, mit einem Stoß je Wort; der Flügel schlägt nicht", wer: praxis, fluegelPx: [0, 0.1], buesteGrad: [4, 9] },
]) {
  test(`${fall}; nach dem Satz ruhen beide`, IM_BROWSER, async () => {
    const { imSatz, danach } = await spieleAb([
      ...IM_GESPRAECH_OHNE_SATZ, ["abHier"], ["antwort", spricht(wer(LANGER_SATZ))], ["warte", 4500], ["schau", "imSatz"],
      ["warte", LANGER_SATZ_DAUERT_MS], ["abHier"], ["warte", 2000], ["schau", "danach"],
    ]);
    const liegtIn = (wert, [von, bis], was) => assert.ok(wert >= von && wert <= bis, `${was}: ${wert.toFixed(2)}, erwartet ${von} bis ${bis}`);
    liegtIn(imSatz.fluegelHubPx, fluegelPx, "Flügel hebt sich im Satz in px");
    liegtIn(imSatz.buesteSchwankungGrad, buesteGrad, "Büste schwankt im Satz in Grad");
    liegtIn(danach.fluegelHubPx, [0, 0.1], "Flügel hebt sich nach dem Satz in px");
    liegtIn(danach.buesteSchwankungGrad, [0, 0.1], "Büste schwankt nach dem Satz in Grad");
  });
}

test("Bei „Bewegung reduzieren“ steht der neueste Satz sofort ganz da, frühere erscheinen nicht", IM_BROWSER, async () => {
  const { danach } = await spieleAb(
    [...GEWAEHLT, ["abHier"], ["antwort", spricht(hermes("Haben Sie Freitag frei?"), praxis("Ja, um zehn."))], ["warte", EIN_BILD_MS], ["schau", "danach"], ["warte", 3000], ["schau", "danach"]],
    { bewegung: "reduce" },
  );
  assert.deepEqual(danach.fachweg, ["Praxis Weber: Ja, um zehn."]);
});

for (const { fall, ablauf, fach } of [
  { fall: "Wird die Karte mitten im Satz weggescrollt, steht er beim Zurückkommen ganz da", ablauf: [["antwort", spricht(hermes(LANGER_SATZ))], ["warte", 1000], ["ausDemBild"]], fach: ["Hermes", LANGER_SATZ] },
  { fall: "Wird die Karte in der Pause zwischen zwei Sätzen weggescrollt, steht beim Zurückkommen der wartende ganz da", ablauf: [["antwort", spricht(hermes("Haben Sie Freitag frei?"), praxis("Ja, um zehn."))], ["warte", 2000], ["ausDemBild"]], fach: ["Praxis Weber", "Ja, um zehn."] },
  { fall: "Kommen Sätze, während die Karte weggescrollt ist, steht beim Zurückkommen der neueste ganz da", ablauf: [["ausDemBild"], ["antwort", spricht(hermes("Haben Sie Freitag frei?"), praxis("Ja, um zehn."))]], fach: ["Praxis Weber", "Ja, um zehn."] },
]) {
  test(`${fall}, und nichts wird nachgespielt`, IM_BROWSER, async () => {
    const { sofort, spaeter } = await spieleAb([...GEWAEHLT, ...ablauf, ["warte", EIN_BILD_MS], ["insBild"], ["schau", "sofort"], ["abHier"], ["warte", 3000], ["schau", "spaeter"]]);
    assert.deepEqual({ sofort: sofort.fach, danach: spaeter.fachweg }, { sofort: fach, danach: [fach.join(": ")] });
  });
}

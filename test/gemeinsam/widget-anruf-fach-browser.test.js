import assert from "node:assert/strict";
import { test } from "node:test";

import { spieleAnrufeAb } from "../helpers/anrufkarte-ablauf.js";
import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM } from "./widget-schmal-messen.mjs";

const chrome = findChrome();
const IM_BROWSER = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const KARTE = (await ausgelieferteWidgets()).call;
const GEORGIA_ODER_BREITER = '<style>@font-face{font-family:Georgia;src:local("Georgia"),local("DejaVu Serif");size-adjust:90%}</style>';
const KARTE_MIT_GEORGIA = KARTE.replace("</head>", () => `${GEORGIA_ODER_BREITER}</head>`);

const GESTARTET = { to: "+492115550142", recipient_name: "Praxis Weber", objective: "Termin am Freitag", status: "dialing", answered_at: null, duration_s: 0 };
const ABGEHOBEN = "2026-12-24T10:00:00.000Z";
const SPRICHT = { status: "in_progress", answered_at: ABGEHOBEN, server_time: "2026-12-24T10:00:06.000Z", last_transcript_lines: [{ role: "counterparty", text: "Ja, um zehn." }] };
const BEENDET = { status: "completed", answered_at: ABGEHOBEN, duration_s: 42, last_transcript_lines: [] };
const ERGEBNIS = { result_summary: "Freitag um zehn ist gebucht.", result_pending: false, reached: "person", counterparty_answer: null, next_steps: [] };
const WIRD_AUSGEWERTET = { result_summary: null, result_pending: true };

const EIN_BILD_MS = 10;
const TEXTWECHSEL_MS = 400;
const MITTEN_IM_RUECKFLUG_MS = 730;
const NACH_DEM_RUECKFLUG_MS = 1500;
const IM_GESPRAECH = [["placeCall", GESTARTET], ["antwort", { status: "dialing" }], ["warte", 3000], ["antwort", SPRICHT], ["warte", 5000]];
const LETZTER_SATZ = ["Praxis Weber", "Ja, um zehn."];
const DAS_ERGEBNIS = ["Freitag um zehn ist gebucht."];
const NEUER_SATZ = { ...SPRICHT, last_transcript_lines: [{ role: "counterparty", text: "Bis Freitag dann." }] };
const DER_NEUE_SATZ = ["Praxis Weber", "Bis Freitag dann."];
const LANGER_AUFTRAG = { ...GESTARTET, objective: "Bitte einen Termin am Freitag vereinbaren. ".repeat(30) };
const LANGER_SATZ = { ...SPRICHT, last_transcript_lines: [{ role: "counterparty", text: "Am Freitag haben wir noch um zehn etwas frei. ".repeat(30) }] };

async function fachBeim(ablauf, bewegung, angaben = ["fluegel", "fach"]) {
  const [gesehen] = await spieleAnrufeAb(chrome, KARTE, [{ ablauf, bewegung }]);
  return Object.fromEntries(Object.entries(gesehen).map(([wann, stand]) => [wann, Object.fromEntries(angaben.map((angabe) => [angabe, stand[angabe]]))]));
}

test("Das Ergebnis erscheint erst, wenn der Flügel nach dem Gespräch zurück ist; bis dahin bleibt der letzte Satz stehen", IM_BROWSER, async () => {
  const gesehen = await fachBeim([
    ...IM_GESPRAECH, ["antwort", BEENDET], ["ergebnis", ERGEBNIS], ["warte", MITTEN_IM_RUECKFLUG_MS], ["schau", "unterwegs"], ["warte", NACH_DEM_RUECKFLUG_MS], ["schau", "zurueck"],
  ]);
  assert.deepEqual(gesehen, { unterwegs: { fluegel: "unterwegs", fach: LETZTER_SATZ }, zurueck: { fluegel: "links", fach: DAS_ERGEBNIS } });
});

test("Kommt das Ergebnis erst, während der Flügel zurückfliegt, bleibt der letzte Satz bis zur Landung stehen", IM_BROWSER, async () => {
  const gesehen = await fachBeim([
    ...IM_GESPRAECH, ["antwort", BEENDET], ["warte", 400], ["ergebnis", ERGEBNIS], ["warte", 400], ["schau", "unterwegs"], ["warte", NACH_DEM_RUECKFLUG_MS], ["schau", "zurueck"],
  ]);
  assert.deepEqual(gesehen, { unterwegs: { fluegel: "unterwegs", fach: LETZTER_SATZ }, zurueck: { fluegel: "links", fach: DAS_ERGEBNIS } });
});

test("Der erste Text steht nach dem Start sofort und ohne Übergang da", IM_BROWSER, async () => {
  const gesehen = await fachBeim([["placeCall", GESTARTET], ["warte", EIN_BILD_MS], ["schau", "gestartet"]], undefined, ["fach", "textwechsel"]);
  assert.deepEqual(gesehen, { gestartet: { fach: ["Assignment", "Termin am Freitag"], textwechsel: "keiner" } });
});

test("Fällt ein neuer Satz, blendet erst der alte aus und dann der neue ein", IM_BROWSER, async () => {
  const gesehen = await fachBeim(
    [...IM_GESPRAECH, ["antwort", NEUER_SATZ], ["warte", EIN_BILD_MS], ["schau", "zuerst"], ["warte", 200], ["schau", "danach"]], undefined, ["vorgelesen", "textwechsel"],
  );
  assert.deepEqual(gesehen, { zuerst: { vorgelesen: LETZTER_SATZ, textwechsel: "blendet aus" }, danach: { vorgelesen: DER_NEUE_SATZ, textwechsel: "blendet ein" } });
});

test("Wird die Karte mitten im Satzwechsel weggescrollt, steht der neue Satz da und blendet nicht noch einmal ein", IM_BROWSER, async () => {
  const gesehen = await fachBeim(
    [...IM_GESPRAECH, ["antwort", NEUER_SATZ], ["warte", EIN_BILD_MS], ["ausDemBild"], ["schau", "weggescrollt"], ["warte", 300], ["schau", "spaeter"]], undefined, ["fach", "textwechsel"],
  );
  assert.deepEqual(gesehen, { weggescrollt: { fach: DER_NEUE_SATZ, textwechsel: "keiner" }, spaeter: { fach: DER_NEUE_SATZ, textwechsel: "keiner" } });
});

for (const { fall, bewegung } of [{ fall: "" }, { fall: " auch bei „Bewegung reduzieren“", bewegung: "reduce" }]) {
  test(`Meldet die nächste Abfrage nichts Neues, bleibt der gescrollte Auftrag${fall} an seiner Stelle stehen und blendet nicht`, IM_BROWSER, async () => {
    const gesehen = await fachBeim(
      [["placeCall", LANGER_AUFTRAG], ["warte", 5000], ["scrolle", 60], ["antwort", { status: "dialing" }], ["warte", EIN_BILD_MS], ["schau", "gleichDanach"], ["warte", TEXTWECHSEL_MS], ["schau", "spaeter"]],
      bewegung, ["scrollstandPx", "textwechsel"],
    );
    assert.deepEqual(gesehen, { gleichDanach: { scrollstandPx: 60, textwechsel: "keiner" }, spaeter: { scrollstandPx: 60, textwechsel: "keiner" } });
  });
}

test("Ein neuer langer Satz beginnt oben, auch wenn der Auftrag davor gescrollt war", IM_BROWSER, async () => {
  const gesehen = await fachBeim(
    [["placeCall", LANGER_AUFTRAG], ["warte", 5000], ["scrolle", 60], ["antwort", LANGER_SATZ], ["warte", TEXTWECHSEL_MS], ["schau", "neuerSatz"]], undefined, ["scrollstandPx"],
  );
  assert.deepEqual(gesehen, { neuerSatz: { scrollstandPx: 0 } });
});

test("Die Beschriftung im Fach ist kleiner als der Text darunter", IM_BROWSER, async () => {
  const nach = (...meldungen) => ({ ablauf: [...meldungen, ["warte", TEXTWECHSEL_MS], ["schau", "karte"]] });
  const karten = await spieleAnrufeAb(chrome, KARTE, [
    nach(["placeCall", GESTARTET]),
    nach(["placeCall", GESTARTET], ["antwort", SPRICHT]),
    nach(["placeCall", { ...GESTARTET, recipient_name: null }], ["antwort", SPRICHT]),
    nach(["placeCall", GESTARTET], ["antwort", { ...BEENDET, status: "failed", failure_reason: "no-answer" }]),
  ]);
  assert.deepEqual(karten.map(({ karte }) => ({ fach: karte.fach, kleiner: karte.kleinereZeilen })), [
    { fach: ["Assignment", "Termin am Freitag"], kleiner: ["Assignment"] },
    { fach: ["Praxis Weber", "Ja, um zehn."], kleiner: ["Praxis Weber"] },
    { fach: ["Other party", "Ja, um zehn."], kleiner: ["Other party"] },
    { fach: ["Reason", "No answer"], kleiner: ["Reason"] },
  ]);
});

test("Ist der Flügel zurück und das Ergebnis noch nicht ausgewertet, steht „Result being evaluated“ da, bis das Ergebnis es ersetzt", IM_BROWSER, async () => {
  const gesehen = await fachBeim([
    ...IM_GESPRAECH, ["antwort", BEENDET], ["ergebnis", WIRD_AUSGEWERTET], ["warte", 3000], ["schau", "ausgewertet"], ["ergebnis", ERGEBNIS], ["warte", TEXTWECHSEL_MS], ["schau", "fertig"],
  ]);
  assert.deepEqual(gesehen, { ausgewertet: { fluegel: "links", fach: ["Result being evaluated"] }, fertig: { fluegel: "links", fach: DAS_ERGEBNIS } });
});

test("Ist der Flügel schon links, weil die Karte erst nach dem Anruf geöffnet wird, steht das Ergebnis sofort da", IM_BROWSER, async () => {
  const gesehen = await fachBeim([["placeCall", GESTARTET], ["antwort", BEENDET], ["ergebnis", ERGEBNIS], ["warte", TEXTWECHSEL_MS], ["schau", "geoeffnet"]]);
  assert.deepEqual(gesehen, { geoeffnet: { fluegel: "links", fach: DAS_ERGEBNIS } });
});

test("Bei „Bewegung reduzieren“ steht jeder neue Text ohne Übergang da", IM_BROWSER, async () => {
  const gesehen = await fachBeim(
    [
      ["placeCall", GESTARTET], ["antwort", { status: "dialing" }], ["warte", 3000], ["antwort", SPRICHT], ["warte", EIN_BILD_MS], ["schau", "spricht"],
      ["warte", 5000], ["antwort", BEENDET], ["ergebnis", ERGEBNIS], ["warte", EIN_BILD_MS], ["schau", "beendet"],
    ],
    "reduce",
  );
  assert.deepEqual(gesehen, { spricht: { fluegel: "bei der Büste", fach: LETZTER_SATZ }, beendet: { fluegel: "links", fach: DAS_ERGEBNIS } });
});

for (const { fall, ablauf } of [
  { fall: "Endet der Anruf, während die Karte aus dem Bild gescrollt ist", ablauf: [["ausDemBild"], ["antwort", BEENDET], ["ergebnis", ERGEBNIS]] },
  { fall: "Wird die Karte weggescrollt, während der Flügel zurückfliegt", ablauf: [["antwort", BEENDET], ["ergebnis", ERGEBNIS], ["warte", MITTEN_IM_RUECKFLUG_MS], ["ausDemBild"]] },
]) {
  test(`${fall}, steht das Ergebnis beim Zurückkommen sofort da`, IM_BROWSER, async () => {
    const gesehen = await fachBeim([...IM_GESPRAECH, ...ablauf, ["warte", EIN_BILD_MS], ["insBild"], ["schau", "zurueck"]]);
    assert.deepEqual(gesehen, { zurueck: { fluegel: "links", fach: DAS_ERGEBNIS } });
  });
}

for (const { sprache, name, ueberschrift } of [
  { sprache: "de", name: "Trattoria Da Lucullus", ueberschrift: "Hermes spricht mit Trattoria Da Lucullus." },
  { sprache: "de", name: "der Taverne zum Lorbeer", ueberschrift: "Hermes spricht mit der Taverne zum Lorbeer." },
  { sprache: "en", name: "The Laurel Tavern", ueberschrift: "Hermes is speaking with The Laurel Tavern." },
]) {
  test(`Auf der 440 px breiten Karte steht „${ueberschrift}“ ungekürzt da`, IM_BROWSER, async () => {
    const [{ spricht }] = await spieleAnrufeAb(chrome, KARTE_MIT_GEORGIA, [
      { meta: anrufMeta(sprache), breite: 440, ablauf: [["placeCall", { ...GESTARTET, recipient_name: name }], ["antwort", SPRICHT], ["warte", TEXTWECHSEL_MS], ["schau", "spricht"]] },
    ]);
    assert.deepEqual({ ueberschrift: spricht.ueberschrift, ganzZuSehen: spricht.ueberschriftGanzZuSehen }, { ueberschrift, ganzZuSehen: true });
  });
}

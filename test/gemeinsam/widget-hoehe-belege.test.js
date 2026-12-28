import assert from "node:assert/strict";
import { test } from "node:test";

import { spieleAnrufeAb } from "../helpers/anrufkarte-ablauf.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";

const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : "kein Chromium gefunden (CHROME_BIN setzen)", timeout: 300000 };
const LISTE_MAX_PX = 480;
const ANRUFE = 20;
const LISTE_REGEL = /max-height:480px;overflow-y:auto/;
const SATZ = "Bitte die unterschriebene Vollmacht zusammen mit dem Nachweis der Bankverbindung und der letzten drei Abrechnungen bis Freitag einreichen. ";

const laden = () => import("./widget-hoehe-messen.mjs");

const ohneObergrenze = (html, regel, ersatz) => {
  assert.match(html, regel);
  return html.replace(regel, ersatz);
};

const LANGER_TEXT = SATZ.repeat(20).trim();
const LANGER_NAME = "Steuerberatungsgesellschaft Müller-Lüdenscheidt, Oberhuber und Partner in Donaueschingen am Schwarzwald";
const BIS_ALLES_STEHT_MS = 2500;
const ABGEHOBEN = "2026-12-24T10:00:00.000Z";
const GESTARTET = { to: "+492115550142", recipient_name: "Praxis Weber", objective: "Termin am Freitag", status: "dialing", answered_at: null, duration_s: 0 };
const LANG_GESTARTET = { ...GESTARTET, recipient_name: LANGER_NAME, objective: LANGER_TEXT };
const SPRICHT = { status: "in_progress", answered_at: ABGEHOBEN, server_time: ABGEHOBEN, last_transcript_lines: [] };
const BEENDET = { status: "completed", answered_at: ABGEHOBEN, duration_s: 42 };
const NICHT_ERREICHT = { status: "failed", failure_reason: "no-answer", answered_at: null, duration_s: 0 };
const ERGEBNIS = { result_summary: "Gebucht.", result_pending: false, reached: "person", counterparty_answer: null, next_steps: [] };
const LANGES_ERGEBNIS = {
  ...ERGEBNIS,
  result_summary: LANGER_TEXT,
  counterparty_answer: { kind: "agreed", text: SATZ.trim() },
  next_steps: Array.from({ length: 5 }, () => ({ who: "customer", what: SATZ.trim(), until: null })),
};

const EIN_SCHRITT = { ...ERGEBNIS, next_steps: [{ who: "customer", what: "Karte mitbringen", until: null }] };
const KEINE_SCHRITTE = { ...ERGEBNIS, no_next_steps: true };

const anrufliste = () => Array.from({ length: ANRUFE }, (_, i) => ({
  direction: i % 2 ? "inbound" : "outbound",
  counterparty: `+49 30 5550${String(i).padStart(4, "0")}`,
  status: "completed",
  startedAt: `2026-11-${String(i + 1).padStart(2, "0")}T10:00:00Z`,
  result_summary: `Anruf ${i + 1}: ${SATZ}`,
  result_pending: false,
  next_steps: [{ who: "customer", what: SATZ, until: null }],
  no_next_steps: false,
}));

const STAENDE = Object.freeze({
  gestartet: [["placeCall", GESTARTET]],
  wartet: [["placeCall", GESTARTET], ["antwort", { status: "queued" }]],
  waehlt: [["placeCall", GESTARTET], ["antwort", { status: "dialing" }]],
  nochKeinSatz: [["placeCall", GESTARTET], ["antwort", SPRICHT]],
  kurzerSatz: [["placeCall", GESTARTET], ["antwort", { ...SPRICHT, last_transcript_lines: [{ role: "agent", text: "Hallo?" }] }]],
  beendet: [["placeCall", GESTARTET], ["antwort", BEENDET]],
  wirdAusgewertet: [["placeCall", GESTARTET], ["antwort", BEENDET], ["ergebnis", { result_summary: null, result_pending: true }]],
  kurzesErgebnis: [["placeCall", GESTARTET], ["antwort", BEENDET], ["ergebnis", ERGEBNIS]],
  keineSchritte: [["placeCall", GESTARTET], ["antwort", BEENDET], ["ergebnis", KEINE_SCHRITTE]],
  einSchrittOffen: [["placeCall", GESTARTET], ["antwort", BEENDET], ["ergebnis", EIN_SCHRITT], ["warte", 2500], ["mausklick", "1 next step"]],
  langeSchritteOffen: [["placeCall", LANG_GESTARTET], ["antwort", BEENDET], ["ergebnis", LANGES_ERGEBNIS], ["warte", 2500], ["mausklick", "5 next steps"]],
  nichtErreicht: [["placeCall", GESTARTET], ["antwort", NICHT_ERREICHT]],
  abgebrochen: [["placeCall", GESTARTET], ["antwort", { ...NICHT_ERREICHT, status: "cancelled", failure_reason: null }]],
  langerAuftrag: [["placeCall", LANG_GESTARTET], ["antwort", { status: "dialing" }]],
  langerSatz: [["placeCall", LANG_GESTARTET], ["antwort", { ...SPRICHT, last_transcript_lines: [{ role: "counterparty", text: LANGER_TEXT }] }]],
  langesErgebnis: [["placeCall", LANG_GESTARTET], ["antwort", BEENDET], ["ergebnis", LANGES_ERGEBNIS]],
  langesErgebnisNachGrund: [["placeCall", LANG_GESTARTET], ["antwort", NICHT_ERREICHT], ["ergebnis", LANGES_ERGEBNIS]],
});

for (const breite of [304, 440]) {
  test(`Die ${breite} px breite Anrufkarte ist in jedem Stand gleich hoch, auch mit sehr langem Namen, Auftrag, Satz, Ergebnis und offenen nächsten Schritten; jeder Text im Fach lässt sich zu Ende lesen`, OPTIONS, async () => {
    const namen = Object.keys(STAENDE);
    const gesehen = await spieleAnrufeAb(chrome, (await ausgelieferteWidgets()).call, namen.map((stand) => ({ breite, ablauf: [...STAENDE[stand], ["warte", BIS_ALLES_STEHT_MS], ["schau", stand]] })));
    const jeStand = Object.fromEntries(namen.map((stand, i) => {
      const { hoehe, fussGanzZuSehen, nichtZuEndeLesbar } = gesehen[i][stand];
      return [stand, { hoehe, fussGanzZuSehen, nichtZuEndeLesbar }];
    }));
    const { hoehe } = jeStand.waehlt;
    assert.deepEqual(jeStand, Object.fromEntries(namen.map((stand) => [stand, { hoehe, fussGanzZuSehen: true, nichtZuEndeLesbar: [] }])));
  });
}

test("Ein Name, der nicht in die Überschrift passt, wird nur gekürzt gezeigt; der volle Satz bleibt für Vorleseprogramme stehen", OPTIONS, async () => {
  const [{ spricht }] = await spieleAnrufeAb(chrome, (await ausgelieferteWidgets()).call, [{ ablauf: [...STAENDE.langerSatz, ["warte", BIS_ALLES_STEHT_MS], ["schau", "spricht"]] }]);
  assert.deepEqual(
    { ueberschrift: spricht.ueberschrift, ganzZuSehen: spricht.ueberschriftGanzZuSehen },
    { ueberschrift: `Hermes is speaking with ${LANGER_NAME}.`, ganzZuSehen: false },
  );
});

test("Anrufliste mit 20 Anrufen wird genau so hoch wie die Obergrenze und scrollt intern", OPTIONS, async () => {
  const { messeListe } = await laden();
  const { calls } = await ausgelieferteWidgets();
  const gemessen = await messeListe(chrome, calls, anrufliste());
  assert.equal(gemessen.eintraege, ANRUFE);
  assert.equal(gemessen.liste_px, LISTE_MAX_PX);
  assert.equal(gemessen.overflow_y, "auto");
  assert.ok(gemessen.liste_scroll_px > LISTE_MAX_PX, `Inhalt ${gemessen.liste_scroll_px} px`);
});

test("Rotprobe: ohne Obergrenze wächst die Anrufliste mit 20 Anrufen über 480 px", OPTIONS, async () => {
  const { messeListe } = await laden();
  const { calls } = await ausgelieferteWidgets();
  const offen = ohneObergrenze(calls, LISTE_REGEL, "overflow-y:visible");
  const gemessen = await messeListe(chrome, offen, anrufliste());
  assert.ok(gemessen.liste_px > LISTE_MAX_PX, `ohne Grenze ${gemessen.liste_px} px`);
});

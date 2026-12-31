import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const WIDGETS = await ausgelieferteWidgets();
const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 60_000 };
const AA = 4.5;
const MINDESTENS_TEXTE = 3;
const BREITE = 440;
const NUMMER = "+492115550142";

const NICHT_GESENDET = { isError: true, content: [{ type: "text", text: "Not sent" }] };
const FEHLERMELDUNG = "Not sent. Please try again later, and leave out passwords and card numbers. If it still fails, refresh or reconnect Hermes in your assistant's settings.";
const ANGEKOMMEN = { structuredContent: { received: true, reply_by_email: false }, content: [] };
const SCHRITT = { who: "customer", what: "Unterlagen schicken", until: "2026-11-20" };
const STATUS = { number: NUMMER, owner: "Erika", callsThisMonth: 4, planUsagePercent: 38, permissions: "Alle", statusLine: "Hermes nimmt gerade keine Anrufe an.", numberStatusText: "" };
const ANRUF = { call_id: "c1", to: NUMMER, recipient_name: "Praxis Weber", objective: "Termin am Freitag", duration_s: 42, last_transcript_lines: [], failure_reason: null };
const LISTENANRUF = { id: "c1", direction: "outbound", counterparty: "Praxis Weber", status: "completed", startedAt: "2026-12-10T13:30:00.000Z", result_summary: "Der Termin am Freitag steht.", next_steps: [SCHRITT] };
const AUSWERTUNG = {
  call_id: "c1",
  result_pending: false,
  reached: "person",
  result_summary: "Der Termin am Freitag steht.",
  counterparty_answer: { kind: "agreed", text: "Freitag um zehn passt uns gut" },
  next_steps: [SCHRITT],
  no_next_steps: false,
};

const beendet = { karte: "call", stand: { ...ANRUF, status: "completed" }, antworten: { get_call_result: { structuredContent: AUSWERTUNG, _meta: anrufMeta("en") } } };
const feedbackGeschrieben = [["klicke", "Send feedback"], ["schreibe", "Mehr Sprachen bitte."], ["klicke", "Send"]];

const ZUSTAENDE = [
  { zustand: "Status mit Verbrauch und Statuszeile", karte: "agent-status", stand: STATUS, texte: ["38", "of your monthly allowance is used.", "Erika", STATUS.statusLine] },
  { zustand: "Nummer mit Hinweis", karte: "my-number", stand: { number: NUMMER, numberStatusText: "" }, texte: ["+49", "211", "555", "01", "42"] },
  { zustand: "noch keine Nummer", karte: "my-number", stand: { number: null, numberStatusText: "Deine Nummer kommt bald." }, texte: ["Deine Nummer kommt bald."] },
  { zustand: "leere Anrufliste", karte: "calls", stand: { calls: [] }, texte: ["no calls"] },
  { zustand: "Anrufliste mit Ergebnis und nächstem Schritt", karte: "calls", stand: { calls: [LISTENANRUF] }, texte: ["Praxis Weber", LISTENANRUF.result_summary, SCHRITT.what] },
  { zustand: "laufender Anruf", karte: "call", stand: { ...ANRUF, status: "in_progress" }, texte: ["Hermes is speaking with Praxis Weber.", "Cancel call"] },
  { zustand: "gescheiterter Anruf", karte: "call", stand: { ...ANRUF, status: "failed", failure_reason: "no-answer" }, texte: ["Nobody picked up."] },
  { zustand: "ausgewerteter Anruf, Schritte zugeklappt", ...beendet, texte: [AUSWERTUNG.counterparty_answer.text, "1 next step"] },
  { zustand: "ausgewerteter Anruf, Schritte aufgeklappt", ...beendet, schritte: [["klappeAuf"]], texte: [SCHRITT.what, "1 next step"] },
  { zustand: "Feedback, dessen Senden gescheitert ist", karte: "agent-status", stand: STATUS, antwort: NICHT_GESENDET, schritte: feedbackGeschrieben, texte: ["Mehr Sprachen bitte.", "Send", FEHLERMELDUNG] },
  { zustand: "abgeschicktes Feedback mit Dank", karte: "agent-status", stand: STATUS, antwort: ANGEKOMMEN, schritte: feedbackGeschrieben, texte: ["Thank you.", "Your feedback has reached the Hermes team."] },
];

const MESSUNG = `async (doc) => {
  const { schritte, antwort } = __ANGABEN__;
  const fenster = doc.defaultView;
  const zuSehen = (el) => el.checkVisibility({ visibilityProperty: true });
  const bild = () => new Promise((fertig) => requestAnimationFrame(() => requestAnimationFrame(fertig)));
  const beantwortet = new Promise((fertig) => window.addEventListener("message", ({ data: m }) => {
    if (m?.method !== "tools/call" || m.params.name !== "send_feedback") return;
    fenster.addEventListener("message", fertig, { once: true });
    fenster.postMessage({ jsonrpc: "2.0", id: m.id, result: antwort }, "*");
  }));
  const tue = {
    klicke: (name) => [...doc.querySelectorAll("button")].find((el) => zuSehen(el) && el.textContent === name).click(),
    klappeAuf: () => doc.querySelector("[data-steps-toggle]").click(),
    schreibe: (text) => { doc.querySelector("textarea").focus(); doc.execCommand("insertText", false, text); },
  };
  for (const [was, wert] of schritte) { tue[was](wert); await bild(); }
  if (antwort) await beantwortet;
  await bild();
  await Promise.all(doc.getAnimations().filter((a) => a.effect.getTiming().iterations !== Infinity).map((a) => a.finished));

  const stift = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const farbe = (wert) => {
    stift.clearRect(0, 0, 1, 1);
    stift.fillStyle = wert;
    stift.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = stift.getImageData(0, 0, 1, 1).data;
    return { rgb: [r, g, b], deckt: a / 255 };
  };
  const mische = ({ rgb, deckt }, grund) => rgb.map((k, i) => k * deckt + grund[i] * (1 - deckt));
  const stil = (el) => fenster.getComputedStyle(el);
  const ahnen = (el) => (el ? [...ahnen(el.parentElement), el] : []);
  const farbenIm = (bild) => bild.match(/(?:rgba?|hsla?|oklab|oklch|lab|lch|color)\\([^()]*\\)/g) ?? [];
  const einmalig = (farben) => [...new Map(farben.map((f) => [f.map(Math.round).join(), f])).values()];
  const gruende = (el) => ahnen(el).reduce((unten, ahn) => {
    const { backgroundColor, backgroundImage } = stil(ahn);
    const flaeche = unten.map((grund) => mische(farbe(backgroundColor), grund));
    const punkte = farbenIm(backgroundImage);
    return punkte.length === 0 ? flaeche : einmalig(flaeche.flatMap((grund) => punkte.map((punkt) => mische(farbe(punkt), grund))));
  }, [[255, 255, 255]]);
  const luminanz = (rgb) => {
    const [r, g, b] = rgb.map((k) => k / 255).map((s) => (s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const kontrast = (a, b) => {
    const [dunkel, hell] = [luminanz(a), luminanz(b)].sort((x, y) => x - y);
    return (hell + 0.05) / (dunkel + 0.05);
  };
  const eigenerText = (el) => (el.tagName === "TEXTAREA" ? el.value : [...el.childNodes].filter((k) => k.nodeType === 3).map((k) => k.data).join("")).replace(/\\s+/g, " ").trim();
  return [...doc.body.querySelectorAll("*")].filter((el) => zuSehen(el) && eigenerText(el) !== "").map((el) => {
    const { rgb, deckt } = farbe(stil(el).color);
    const sichtbar = ahnen(el).reduce((rest, ahn) => rest * Number(stil(ahn).opacity), deckt);
    return { text: eigenerText(el), kontrast: Math.min(...gruende(el).map((grund) => kontrast(mische({ rgb, deckt: sichtbar }, grund), grund))) };
  });
}`;

async function messe({ karte, stand, antworten, schritte = [], antwort = null }, thema) {
  const messung = MESSUNG.replace("__ANGABEN__", () => JSON.stringify({ schritte, antwort }));
  const werkzeugergebnis = { structuredContent: stand, _meta: anrufMeta("en") };
  const [texte] = await zeigeKarten(chrome, [{ html: WIDGETS[karte], breite: BREITE, theme: thema, geraet: thema, bewegung: "reduce", werkzeugergebnis, antworten }], messung);
  return texte;
}

for (const [thema, name] of [["dark", "Dunkel"], ["light", "Hell"]])
  for (const { zustand, texte, ...fall } of ZUSTAENDE)
    test(`${name}, ${zustand}: Jeder sichtbare Text hebt sich mit mindestens 4,5:1 vom Grund ab`, OPTIONS, async () => {
      const gemessen = await messe(fall, thema);

      assert.ok(gemessen.length >= MINDESTENS_TEXTE, `nur ${gemessen.length} Texte gemessen`);
      assert.deepEqual(texte.filter((text) => !gemessen.some((stelle) => stelle.text === text)), [], "Texte dieses Zustands, die nicht zu sehen sind");
      assert.deepEqual(gemessen.filter(({ kontrast }) => kontrast < AA), [], "Texte unter 4,5:1");
    });

import assert from "node:assert/strict";
import { test } from "node:test";

import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const chrome = findChrome();
const IM_BROWSER = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const KARTE = (await ausgelieferteWidgets()).call;
const KENNUNG = { call_id: "c1", to: "+492115550142" };
const LANGE_NUMMER = { call_id: "c1", to: "+491512345678939" };

const WAEHLT = { status: "dialing", answered_at: null, duration_s: 0 };
const IM_GESPRAECH = { status: "in_progress", duration_s: 6 };
const BEENDET = { status: "completed", answered_at: "2026-12-24T10:00:00.000Z", duration_s: 754 };
const NICHT_ANGENOMMEN = { status: "failed", answered_at: null, duration_s: 0, failure_reason: "no-answer" };

const WAS_MAN_SIEHT = `(doc) => {
  for (const lauf of doc.getAnimations()) if (Number.isFinite(lauf.effect.getComputedTiming().endTime)) lauf.finish();
  const stil = (el, teil) => doc.defaultView.getComputedStyle(el, teil);
  const vorsatz = (el, teil) => stil(el, teil).display === "none" ? "" : (/^"([^"]*)"/.exec(stil(el, teil).content) || ["", ""])[1];
  const gesehen = (knoten) => {
    if (knoten.nodeType === 3) return knoten.data;
    if (knoten.nodeType !== 1 || knoten.matches("button") || stil(knoten).display === "none" || stil(knoten).visibility === "hidden") return "";
    return vorsatz(knoten, "::before") + [...knoten.childNodes].map(gesehen).join("") + vorsatz(knoten, "::after");
  };
  const lesbar = (el) => gesehen(el).replace(/\\s+/g, " ").replace(/ ?· ?/g, " · ").trim();
  const knopf = doc.querySelector("[data-cancel]").getBoundingClientRect();
  const verdeckt = [];
  const kaesten = [];
  for (const el of doc.querySelectorAll("[data-number-display], [data-duration-display]")) {
    const text = doc.createRange();
    text.selectNodeContents(el);
    for (const k of text.getClientRects()) {
      if (k.width === 0) continue;
      kaesten.push(k);
      const mitte = (k.top + k.bottom) / 2;
      for (const x of [k.left + 1, k.right - 1]) if (doc.elementFromPoint(x, mitte) !== el) verdeckt.push(el.textContent);
    }
  }
  const reihe = doc.querySelector(".verbindung");
  return {
    unten: lesbar(doc.querySelector(".fuss")),
    nebenDerLinie: lesbar(reihe),
    verdeckt,
    zeilen: new Set(kaesten.map((k) => Math.round((k.top + k.bottom) / 2))).size,
    linksVomKnopf: knopf.width === 0 || kaesten.every((k) => k.right <= knopf.left && k.top < knopf.bottom && k.bottom > knopf.top),
    linieBisRand: Math.round(reihe.getBoundingClientRect().right - doc.querySelector(".track").getBoundingClientRect().right),
  };
}`;

function karte(breite, anruf, kennung = KENNUNG) {
  const gewaehlt = { structuredContent: { ...kennung, ...WAEHLT } };
  if (anruf === WAEHLT) return { html: KARTE, breite, werkzeugergebnis: gewaehlt };
  return { html: KARTE, breite, werkzeugergebnis: gewaehlt, antworten: { get_call_status: { structuredContent: { ...kennung, ...anruf } } } };
}

for (const { fall, gezeigt, unten } of [
  { fall: "Beim Wählen steht unten links nur die Nummer", gezeigt: karte(440, WAEHLT), unten: "+49 211 555 01 42" },
  { fall: "Im Gespräch steht unten links die Nummer mit der Dauer", gezeigt: karte(440, IM_GESPRAECH), unten: "+49 211 555 01 42 · 0:06" },
  { fall: "Nach dem Gespräch steht unten links die Nummer mit der ganzen Dauer", gezeigt: karte(440, BEENDET), unten: "+49 211 555 01 42 · 12:34" },
  { fall: "Hat niemand abgenommen, steht unten links nur die Nummer", gezeigt: karte(440, NICHT_ANGENOMMEN), unten: "+49 211 555 01 42" },
  { fall: "Auf der schmalen Karte (379 px) steht beim Wählen die Nummer", gezeigt: karte(379, WAEHLT), unten: "+49 211 555 01 42" },
  { fall: "Auf der schmalen Karte (379 px) steht im Gespräch nur die Dauer", gezeigt: karte(379, IM_GESPRAECH), unten: "0:06" },
  { fall: "Auf der schmalen Karte (379 px) steht nach dem Gespräch nur die Dauer", gezeigt: karte(379, BEENDET), unten: "12:34" },
  { fall: "Hat niemand abgenommen, steht auf der schmalen Karte (379 px) die Nummer", gezeigt: karte(379, NICHT_ANGENOMMEN), unten: "+49 211 555 01 42" },
  { fall: "Ab 380 px passt auch eine lange Nummer mit Dauer neben „Cancel call“", gezeigt: karte(380, IM_GESPRAECH, LANGE_NUMMER), unten: "+49 151 234 567 89 39 · 0:06" },
]) {
  test(`Anrufkarte: ${fall}, in einer Zeile und ganz zu sehen`, IM_BROWSER, async () => {
    const [{ unten: gesehen, verdeckt, zeilen, linksVomKnopf }] = await zeigeKarten(chrome, [gezeigt], WAS_MAN_SIEHT);
    assert.deepEqual({ unten: gesehen, verdeckt, zeilen, linksVomKnopf }, { unten, verdeckt: [], zeilen: 1, linksVomKnopf: true });
  });
}

for (const [wann, anruf] of [["Beim Wählen", WAEHLT], ["Im Gespräch", IM_GESPRAECH], ["Nach dem Gespräch", BEENDET]]) {
  test(`Anrufkarte: ${wann} läuft die Linie bis zum rechten Rand, neben ihr steht keine Zeit mehr`, IM_BROWSER, async () => {
    const [{ nebenDerLinie, linieBisRand }] = await zeigeKarten(chrome, [karte(440, anruf)], WAS_MAN_SIEHT);
    assert.deepEqual({ nebenDerLinie, pixelBisZumRand: linieBisRand }, { nebenDerLinie: "", pixelBisZumRand: 0 });
  });
}

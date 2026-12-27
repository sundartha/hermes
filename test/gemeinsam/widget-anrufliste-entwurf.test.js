import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { LAUFENDE_ANIMATIONEN, OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const LISTE = (await ausgelieferteWidgets()).calls;
const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const ERGEBNIS = "ui/notifications/tool-result";

const anruf = (felder = {}) => ({ direction: "outbound", counterparty: "Praxis Lehmann", status: "completed", startedAt: "2026-12-10T13:30:00.000Z", result_summary: "Termin bestätigt.", ...felder });
const anrufe = (anzahl) => Array.from({ length: anzahl }, () => anruf());
const ergebnis = (calls, sprache = "en") => ({ _meta: anrufMeta(sprache), structuredContent: { calls } });
const danach = (params) => ({ method: ERGEBNIS, params });
const karte = (werkzeugergebnis, weiteres = {}) => ({ html: LISTE, breite: 420, bewegung: "reduce", werkzeugergebnis, ...weiteres });

const ZEILEN = `async (doc) => {
  const fenster = doc.defaultView;
  const pfeil = async (kreis) => {
    const bild = new Image();
    bild.src = /url\\("(.*)"\\)/.exec(fenster.getComputedStyle(kreis, "::before").maskImage)[1];
    await bild.decode();
    const flaeche = Object.assign(document.createElement("canvas"), { width: 56, height: 56 }).getContext("2d");
    flaeche.drawImage(bild, 0, 0, 56, 56);
    const tinte = (y) => flaeche.getImageData(0, y, 56, 28).data.reduce((summe, wert) => summe + wert, 0);
    return tinte(0) > tinte(28) ? "hinauf" : "hinab";
  };
  const zeilen = [];
  for (const zeile of doc.querySelectorAll(".liste > *")) {
    const kreise = [...zeile.querySelectorAll('[role="img"]')];
    const name = zeile.querySelector('[data-field="counterparty"]');
    const [kreis] = kreise;
    const stil = kreis && fenster.getComputedStyle(kreis);
    zeilen.push({
      kreise: kreise.length,
      vorgelesen: kreis?.getAttribute("aria-label"),
      pfeil: kreis && await pfeil(kreis),
      rand: stil?.borderTopStyle,
      gefuellt: stil && stil.backgroundColor !== "rgba(0, 0, 0, 0)",
      vorDemNamen: kreis && kreis.getBoundingClientRect().right <= name.getBoundingClientRect().left,
      name: name.innerText,
    });
  }
  return zeilen;
}`;

const UEBERSCHRIFT = `(doc) => doc.querySelector("h1").innerText.replace(/\\s+/g, " ").trim()`;

test("Anrufliste: jede Zeile hat vor dem Namen einen Kreis, der Richtung und Ergebnis zeigt und vorliest", OPTIONS, async () => {
  const calls = [
    anruf({ direction: "outbound", status: "completed" }),
    anruf({ direction: "inbound", status: "completed" }),
    anruf({ direction: "outbound", status: "failed" }),
    anruf({ direction: "inbound", status: "cancelled" }),
  ];
  const [zeilen] = await zeigeKarten(chrome, [karte(ergebnis(calls, "de"))], ZEILEN);
  assert.deepEqual(zeilen.map(({ kreise, vorgelesen, pfeil, vorDemNamen }) => ({ kreise, vorgelesen, pfeil, vorDemNamen })), [
    { kreise: 1, vorgelesen: "Ausgehend, Abgeschlossen", pfeil: "hinauf", vorDemNamen: true },
    { kreise: 1, vorgelesen: "Eingehend, Abgeschlossen", pfeil: "hinab", vorDemNamen: true },
    { kreise: 1, vorgelesen: "Ausgehend, Fehlgeschlagen", pfeil: "hinauf", vorDemNamen: true },
    { kreise: 1, vorgelesen: "Eingehend, Abgebrochen", pfeil: "hinab", vorDemNamen: true },
  ]);
  const [hinaus, herein, gescheitert, abgebrochen] = zeilen.map(({ rand, gefuellt }) => ({ rand, gefuellt }));
  assert.notDeepEqual(hinaus, herein, "ausgehend und eingehend sehen verschieden aus");
  assert.deepEqual(gescheitert, abgebrochen, "gescheitert und abgebrochen tragen dieselbe Kennzeichnung");
  assert.notDeepEqual(gescheitert, hinaus, "ein gescheiterter ausgehender Anruf fällt auf");
  assert.notDeepEqual(abgebrochen, herein, "ein abgebrochener eingehender Anruf fällt auf");
});

test("Anrufliste: ein zweites Ergebnis ersetzt das erste, keine Zeile und kein Kreis steht doppelt da", OPTIONS, async () => {
  const erste = ergebnis([anruf({ counterparty: "Praxis Lehmann" }), anruf({ counterparty: "Hotel Seeblick" })]);
  const zweite = ergebnis([anruf({ counterparty: "Hotel Seeblick" }), anruf({ counterparty: "Autohaus Nord" })]);
  const faelle = [karte(erste, { nachrichten: [danach(erste)] }), karte(erste, { nachrichten: [danach(zweite)] })];
  const gemessen = await zeigeKarten(chrome, faelle, ZEILEN);
  const gesehen = gemessen.map((zeilen) => zeilen.map(({ name, kreise }) => [name, kreise]));
  assert.deepEqual(gesehen, [
    [["Praxis Lehmann", 1], ["Hotel Seeblick", 1]],
    [["Hotel Seeblick", 1], ["Autohaus Nord", 1]],
  ]);
});

const VORHER = "Recent calls";
const UEBERSCHRIFTEN = [
  ["vor dem ersten Ergebnis", karte(null), VORHER],
  ["en, drei Anrufe", karte(ergebnis(anrufe(3))), "Hermes handled 3 calls recently."],
  ["en, ein Anruf", karte(ergebnis(anrufe(1))), "Hermes handled 1 call recently."],
  ["en, kein Anruf", karte(ergebnis([])), "Hermes has handled no calls yet."],
  ["de, zwei Anrufe", karte(ergebnis(anrufe(2), "de")), "Hermes hat zuletzt zwei Anrufe geführt."],
  ["de, ein Anruf", karte(ergebnis(anrufe(1), "de")), "Hermes hat zuletzt einen Anruf geführt."],
  ["de, kein Anruf", karte(ergebnis([], "de")), "Hermes hat noch keine Anrufe geführt."],
  ["fr, zwei Anrufe", karte(ergebnis(anrufe(2), "fr")), "Hermes a traité deux appels récemment."],
  ["fr, ein Anruf", karte(ergebnis(anrufe(1), "fr")), "Hermes a traité un appel récemment."],
  ["fr, kein Anruf", karte(ergebnis([], "fr")), "Hermes n'a traité aucun appel pour l'instant."],
  ["erst de mit zwei, dann fr mit drei Anrufen", karte(ergebnis(anrufe(2), "de"), { nachrichten: [danach(ergebnis(anrufe(3), "fr"))] }), "Hermes a traité trois appels récemment."],
  ["nach zwei Anrufen nur die Sprache fr", karte(ergebnis(anrufe(2), "de"), { nachrichten: [danach({ _meta: anrufMeta("fr") })] }), "Hermes a traité deux appels récemment."],
  ["Ergebnis ohne Anrufliste", karte({ structuredContent: { number: "+492115550142" } }), VORHER],
  ["Anrufliste ist keine Liste", karte({ structuredContent: { calls: "keine Liste" } }), VORHER],
  ["Ergebnis ohne Inhalt", karte({}), VORHER],
  ["Anrufliste in einer anderen Nachricht", karte(null, { nachrichten: [{ method: "andere/methode", params: ergebnis(anrufe(1)) }] }), VORHER],
];

test("Anrufliste: die Überschrift nennt die Anzahl der Anrufe in der Sprache des Kunden und ändert sich nur durch eine Anrufliste", OPTIONS, async () => {
  const gemessen = await zeigeKarten(chrome, UEBERSCHRIFTEN.map(([, fall]) => fall), UEBERSCHRIFT);
  const gesehen = Object.fromEntries(UEBERSCHRIFTEN.map(([name], i) => [name, gemessen[i]]));
  assert.deepEqual(gesehen, Object.fromEntries(UEBERSCHRIFTEN.map(([name, , erwartet]) => [name, erwartet])));
});

test("Anrufliste: ein Anruf ohne Namen heißt in der Sprache des Kunden unbekannte Nummer, ein vorhandener Name bleibt", OPTIONS, async () => {
  const calls = [anruf({ counterparty: "" }), anruf({ counterparty: null }), anruf()];
  const gemessen = await zeigeKarten(chrome, ["en", "de", "fr"].map((sprache) => karte(ergebnis(calls, sprache))), ZEILEN);
  assert.deepEqual(gemessen.map((zeilen) => zeilen.map(({ name }) => name)), [
    ["Unknown number", "Unknown number", "Praxis Lehmann"],
    ["Unbekannte Nummer", "Unbekannte Nummer", "Praxis Lehmann"],
    ["Numéro inconnu", "Numéro inconnu", "Praxis Lehmann"],
  ]);
});

test("Anrufliste: ohne Anrufe steht kein leeres Feld in der Karte, ohne Zusammenfassung keine leere Zeile", OPTIONS, async () => {
  const hoehen = `(doc) => ({ liste: doc.querySelector(".liste").getBoundingClientRect().height, zeilen: [...doc.querySelectorAll(".liste > *")].map((zeile) => zeile.getBoundingClientRect().height) })`;
  const [leer, zwei] = await zeigeKarten(chrome, [karte(ergebnis([])), karte(ergebnis([anruf(), anruf({ result_summary: null })]))], hoehen);
  assert.deepEqual(leer, { liste: 0, zeilen: [] });
  const [mitText, ohneText] = zwei.zeilen;
  assert.ok(ohneText > 0 && ohneText < mitText, `ohne Zusammenfassung ${ohneText} px, mit ${mitText} px`);
});

test("Anrufliste: wer reduzierte Bewegung eingestellt hat, sieht keine Animation", OPTIONS, async () => {
  const faelle = ["no-preference", "reduce"].map((bewegung) => karte(ergebnis(anrufe(2)), { bewegung }));
  const [normal, reduziert] = await zeigeKarten(chrome, faelle, LAUFENDE_ANIMATIONEN);
  assert.ok(normal.length > 0, "ohne die Einstellung bewegt sich die Karte, sonst misst dieser Fall nichts");
  assert.deepEqual(reduziert, []);
});

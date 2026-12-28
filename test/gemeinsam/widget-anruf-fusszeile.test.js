import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const chrome = findChrome();
const IM_BROWSER = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const KARTE = (await ausgelieferteWidgets()).call;
const KENNUNG = { call_id: "c1", to: "+492115550142" };
const MOBILNUMMER = { call_id: "c1", to: "+4915123456789" };
const LANGE_NUMMER = { call_id: "c1", to: "+491512345678939" };

const WAEHLT = { status: "dialing", answered_at: null, duration_s: 0 };
const IM_GESPRAECH = { status: "in_progress", duration_s: 6 };
const LANGE_IM_GESPRAECH = { status: "in_progress", duration_s: 754 };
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
  };
}`;

function karte(breite, anruf, { kennung = KENNUNG, sprache = "en" } = {}) {
  const gewaehlt = { structuredContent: { ...kennung, ...WAEHLT }, _meta: anrufMeta(sprache) };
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
  { fall: "Ab 380 px passt auch eine lange Nummer mit Dauer neben „Cancel call“", gezeigt: karte(380, IM_GESPRAECH, { kennung: LANGE_NUMMER }), unten: "+49 151 234 567 89 39 · 0:06" },
]) {
  test(`Anrufkarte: ${fall}, in einer Zeile und ganz zu sehen`, IM_BROWSER, async () => {
    const [{ unten: gesehen, verdeckt, zeilen, linksVomKnopf }] = await zeigeKarten(chrome, [gezeigt], WAS_MAN_SIEHT);
    assert.deepEqual({ unten: gesehen, verdeckt, zeilen, linksVomKnopf }, { unten, verdeckt: [], zeilen: 1, linksVomKnopf: true });
  });
}

for (const [wann, anruf] of [["Beim Wählen", WAEHLT], ["Im Gespräch", IM_GESPRAECH], ["Nach dem Gespräch", BEENDET]]) {
  test(`Anrufkarte: ${wann} steht neben der Linie keine Zeit mehr`, IM_BROWSER, async () => {
    const [{ nebenDerLinie }] = await zeigeKarten(chrome, [karte(440, anruf)], WAS_MAN_SIEHT);
    assert.equal(nebenDerLinie, "");
  });
}

const ABBRECHEN_KNOPF = `(doc) => {
  for (const lauf of doc.getAnimations()) if (Number.isFinite(lauf.effect.getComputedTiming().endTime)) lauf.finish();
  const fuss = doc.querySelector(".fuss").getBoundingClientRect();
  const knopf = doc.querySelector("[data-cancel]");
  const rand = knopf.getBoundingClientRect();
  const teile = [...doc.querySelectorAll("[data-number-display], [data-duration-display], [data-cancel]")];
  const nichtLesbar = [];
  for (const el of teile) {
    const text = doc.createRange();
    text.selectNodeContents(el);
    for (const k of text.getClientRects()) {
      if (k.width === 0) continue;
      const imFuss = k.left >= fuss.left - 0.5 && k.right <= fuss.right + 0.5 && k.top >= fuss.top - 0.5 && k.bottom <= fuss.bottom + 0.5;
      const mitte = (k.top + k.bottom) / 2;
      const frei = [k.left + 1, (k.left + k.right) / 2, k.right - 1].every((x) => doc.elementFromPoint(x, mitte) === el);
      if (!imFuss || !frei) nichtLesbar.push(el.textContent);
    }
  }
  return {
    knopf: knopf.textContent,
    nummer: doc.querySelector("[data-number-display]").textContent,
    dauer: doc.querySelector("[data-duration-display]").textContent,
    pixelUeberDenFussHinaus: Math.max(0, Math.round(rand.right - fuss.right)),
    nichtLesbar: [...new Set(nichtLesbar)],
    fussHoehe: Math.round(fuss.height),
  };
}`;

const ABBRECHEN_JE_SPRACHE = [
  { sprache: "en", knopf: "Cancel call" },
  { sprache: "de", knopf: "Anruf abbrechen" },
  { sprache: "fr", knopf: "Annuler l'appel" },
];
const FUSS_HOEHE_PX = 44;
const NUMMERN = [
  { kennung: KENNUNG, nummer: "+49 211 555 01 42" },
  { kennung: MOBILNUMMER, nummer: "+49 151 234 567 89" },
  { kennung: LANGE_NUMMER, nummer: "+49 151 234 567 89 39" },
];

for (const { sprache, knopf } of ABBRECHEN_JE_SPRACHE) {
  for (const { wann, anruf, dauer, breiten } of [
    { wann: "Beim Wählen", anruf: WAEHLT, dauer: "", breiten: [304, 320] },
    { wann: "Im Gespräch", anruf: LANGE_IM_GESPRAECH, dauer: "12:34", breiten: [380, 400] },
  ]) {
    test(`Anrufkarte: ${wann} bleibt der Knopf „${knopf}“ bei ${breiten.join(" und ")} px im Fuß, und alles darin ist ganz zu lesen`, IM_BROWSER, async () => {
      const faelle = breiten.flatMap((breite) => NUMMERN.map((n) => ({ breite, ...n })));
      const gesehen = await zeigeKarten(chrome, faelle.map(({ breite, kennung }) => karte(breite, anruf, { kennung, sprache })), ABBRECHEN_KNOPF);
      assert.deepEqual(
        gesehen.map((g, i) => ({ breite: faelle[i].breite, ...g })),
        faelle.map(({ breite, nummer }) => ({ breite, knopf, nummer, dauer, pixelUeberDenFussHinaus: 0, nichtLesbar: [], fussHoehe: FUSS_HOEHE_PX })),
      );
    });
  }
}

for (const { sprache, knopf } of ABBRECHEN_JE_SPRACHE) {
  test(`Anrufkarte: Beim Wählen stehen Festnetz- und Mobilnummer bei 304 und 320 px in einer Zeile links neben „${knopf}“`, IM_BROWSER, async () => {
    const faelle = [
      { breite: 304, kennung: KENNUNG, unten: "+49 211 555 01 42" },
      { breite: 320, kennung: KENNUNG, unten: "+49 211 555 01 42" },
      { breite: 304, kennung: MOBILNUMMER, unten: "+49 151 234 567 89" },
      { breite: 320, kennung: MOBILNUMMER, unten: "+49 151 234 567 89" },
    ];
    const gesehen = await zeigeKarten(chrome, faelle.map(({ breite, kennung }) => karte(breite, WAEHLT, { kennung, sprache })), WAS_MAN_SIEHT);
    assert.deepEqual(
      gesehen.map(({ unten, zeilen, verdeckt, linksVomKnopf }, i) => ({ breite: faelle[i].breite, unten, zeilen, verdeckt, linksVomKnopf })),
      faelle.map(({ breite, unten }) => ({ breite, unten, zeilen: 1, verdeckt: [], linksVomKnopf: true })),
    );
  });
}

const ANGERUFEN = { started_at: "2026-12-24T15:07:30.000Z" };
const NIE_ANGENOMMEN = { ...NICHT_ANGENOMMEN, ...ANGERUFEN };
const RECHTS_IM_FUSS = `(doc) => {
  const fuss = doc.querySelector(".fuss");
  const links = "[data-number-display], [data-duration-display], button";
  const texte = [...fuss.querySelectorAll("*")].filter((el) => el.childElementCount === 0 && el.checkVisibility() && el.textContent.trim() && !el.matches(links));
  return texte.map((el) => {
    const text = doc.createRange();
    text.selectNodeContents(el);
    return { text: el.textContent.replace(/\\s+/g, " ").trim(), pixelBisZumRechtenRand: Math.round(fuss.getBoundingClientRect().right - text.getBoundingClientRect().right) };
  });
}`;
const inBerlin = (breite, anruf, sprache) => ({ ...karte(breite, anruf, { sprache }), zeitzone: "Europe/Berlin" });

for (const { fall, gezeigt, uhrzeit } of [
  { fall: "Hat niemand abgenommen, steht auf der deutschen Karte unten rechts 16:07", gezeigt: inBerlin(440, NIE_ANGENOMMEN, "de"), uhrzeit: "16:07" },
  { fall: "Hat niemand abgenommen, steht auf der englischen Karte unten rechts 4:07 PM", gezeigt: inBerlin(440, NIE_ANGENOMMEN, "en"), uhrzeit: "4:07 PM" },
  { fall: "Hat niemand abgenommen, steht die Uhrzeit auch auf der schmalen Karte (304 px)", gezeigt: inBerlin(304, NIE_ANGENOMMEN, "de"), uhrzeit: "16:07" },
  { fall: "Wurde vor dem Abheben abgebrochen, steht unten rechts die Uhrzeit des Anrufs", gezeigt: inBerlin(440, { ...NIE_ANGENOMMEN, status: "cancelled", failure_reason: null }, "de"), uhrzeit: "16:07" },
]) {
  test(`Anrufkarte: ${fall}`, IM_BROWSER, async () => {
    const [rechts] = await zeigeKarten(chrome, [gezeigt], RECHTS_IM_FUSS);
    assert.deepEqual(rechts, [{ text: uhrzeit, pixelBisZumRechtenRand: 0 }]);
  });
}

test("Anrufkarte: Die Uhrzeit steht nur nach einem nie angenommenen Anruf im Fuß, nicht beim Wählen und nicht nach einem Gespräch", IM_BROWSER, async () => {
  const anrufe = [NIE_ANGENOMMEN, { ...WAEHLT, ...ANGERUFEN }, { ...BEENDET, ...ANGERUFEN }, { ...BEENDET, ...ANGERUFEN, status: "failed", failure_reason: "failed" }];
  const gesehen = await zeigeKarten(chrome, anrufe.map((anruf) => inBerlin(440, anruf, "de")), RECHTS_IM_FUSS);
  const [nieAngenommen, beimWaehlen, nachDemGespraech, nachAbgebrochenemGespraech] = gesehen.map((rechts) => rechts.map(({ text }) => text));
  assert.deepEqual({ nieAngenommen, beimWaehlen, nachDemGespraech, nachAbgebrochenemGespraech }, { nieAngenommen: ["16:07"], beimWaehlen: [], nachDemGespraech: [], nachAbgebrochenemGespraech: [] });
});

const SCHRITT = { who: "customer", what: "Karte mitbringen", until: null };
const NACH_DEM_ANRUF_IM_FUSS = `(doc) => {
  const fuss = doc.querySelector(".fuss").getBoundingClientRect();
  const teile = [...doc.querySelectorAll(".fuss *")].filter((el) => el.childElementCount === 0 && el.checkVisibility() && el.textContent.trim());
  const nichtLesbar = teile.filter((el) => {
    const text = doc.createRange();
    text.selectNodeContents(el);
    return [...text.getClientRects()].filter((k) => k.width > 0).some((k) => {
      const imFuss = k.left >= fuss.left - 0.5 && k.right <= fuss.right + 0.5 && k.top >= fuss.top - 0.5 && k.bottom <= fuss.bottom + 0.5;
      const mitte = (k.top + k.bottom) / 2;
      return !imFuss || [k.left + 1, (k.left + k.right) / 2, k.right - 1].some((x) => doc.elementFromPoint(x, mitte) !== el);
    });
  });
  return { rechts: teile.at(-1).textContent, nichtLesbar: nichtLesbar.map((el) => el.textContent) };
}`;

for (const { sprache, zwei, keine } of [
  { sprache: "en", zwei: "2 next steps", keine: "No next steps" },
  { sprache: "de", zwei: "2 nächste Schritte", keine: "Keine nächsten Schritte" },
  { sprache: "fr", zwei: "2 prochaines étapes", keine: "Aucune prochaine étape" },
]) {
  test(`Anrufkarte: Nach dem Anruf stehen Nummer oder Dauer und „${zwei}“ oder „${keine}“ bei 304 und 440 px ganz lesbar im Fuß`, IM_BROWSER, async () => {
    const faelle = [304, 440].flatMap((breite) => [BEENDET, NICHT_ANGENOMMEN].flatMap((ende) => [
      { breite, ende, schritte: { next_steps: [SCHRITT, SCHRITT], no_next_steps: false }, rechts: zwei },
      { breite, ende, schritte: { next_steps: [], no_next_steps: true }, rechts: keine },
    ]));
    const karten = faelle.map(({ breite, ende, schritte }) => {
      const { antworten, ...rest } = karte(breite, ende, { kennung: LANGE_NUMMER, sprache });
      return { ...rest, bewegung: "reduce", antworten: { ...antworten, get_call_result: { structuredContent: { call_id: "c1", result_summary: "Gebucht.", result_pending: false, reached: "person", ...schritte } } } };
    });
    const gesehen = await zeigeKarten(chrome, karten, NACH_DEM_ANRUF_IM_FUSS);
    const alsFall = ({ breite, ende }, werte) => ({ breite, ende: ende.status, ...werte });
    assert.deepEqual(gesehen.map((g, i) => alsFall(faelle[i], g)), faelle.map((fall) => alsFall(fall, { rechts: fall.rechts, nichtLesbar: [] })));
  });
}

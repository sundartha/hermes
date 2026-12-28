import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { LAUFENDE_ANIMATIONEN, OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const { calls: LISTE, call: ANRUFKARTE } = await ausgelieferteWidgets();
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

const EINGEHEND_MIT_RUECKRUF = {
  direction: "inbound",
  counterparty: "Salon Weber",
  result_summary: "Der Salon bittet um Rückruf.",
  result_pending: false,
  reached: "person",
  counterparty_answer: null,
  next_steps: [
    { who: "assistant", what: "Salon Weber zurückrufen", until: "2026-12-11" },
    { who: "customer", what: "Wunschtermin nennen", until: null },
    { who: null, what: "Gutschein mitbringen", until: null },
  ],
  no_next_steps: false,
};
const NICHTS_ZU_TUN = { result_summary: "Termin abgesagt.", result_pending: false, reached: "person", counterparty_answer: null, next_steps: [], no_next_steps: true };
const WIRD_AUSGEWERTET = { result_summary: null, result_pending: true, reached: null, counterparty_answer: null, next_steps: [], no_next_steps: false };
const OHNE_AUSWERTUNG = { ...WIRD_AUSGEWERTET, result_pending: false };

const UNTER_NAME_UND_ZEIT = `(doc) => [...doc.querySelectorAll(".liste > *")].map((zeile) => {
  const kasten = zeile.getBoundingClientRect();
  const name = zeile.querySelector('[data-field="counterparty"]').getBoundingClientRect();
  const zeit = zeile.querySelector('[data-field="startedAt"]');
  const texte = [...zeile.querySelectorAll("*")].filter((el) => el.childElementCount === 0 && el.checkVisibility() && el.textContent.trim() !== "");
  const unten = Math.max(...texte.map((el) => el.getBoundingClientRect().bottom));
  const darunter = texte.filter((el) => el !== zeit && el.getBoundingClientRect().top >= zeit.getBoundingClientRect().bottom - 1);
  return {
    texte: darunter.map((el) => el.textContent.trim()),
    nebenDemKreis: darunter.every((el) => el.getBoundingClientRect().left >= name.left - 1),
    leereZeile: kasten.bottom - unten - parseFloat(doc.defaultView.getComputedStyle(zeile).paddingBottom) > 10,
  };
})`;
const texteJeAnruf = (zeilen) => zeilen.map(({ texte }) => texte);

test("Anrufliste: bittet ein Anrufer um Rückruf, stehen unter der Zusammenfassung die nächsten Schritte mit Text, wer und bis wann, soweit bekannt", OPTIONS, async () => {
  const [[zeile]] = await zeigeKarten(chrome, [karte(ergebnis([anruf(EINGEHEND_MIT_RUECKRUF)], "de"))], UNTER_NAME_UND_ZEIT);
  assert.deepEqual(zeile.texte, [
    "Der Salon bittet um Rückruf.",
    "Nächste Schritte",
    "Salon Weber zurückrufen", "Dein Assistent", "11.12.2026",
    "Wunschtermin nennen", "Du",
    "Gutschein mitbringen",
  ]);
  assert.equal(zeile.nebenDemKreis, true, "die Schritte stehen in der Spalte des Namens, nicht unter dem Kreis");
});

test("Anrufliste und Anrufkarte zeigen für dasselbe Ergebnis dieselbe Zusammenfassung und dieselben nächsten Schritte", OPTIONS, async () => {
  const aufDerKarte = `(doc) => {
    const lies = (ort) => [...doc.querySelectorAll(ort + " *")].filter((el) => el.childElementCount === 0 && el.checkVisibility()).map((el) => el.textContent.trim()).filter(Boolean);
    const ergebnis = lies(".inhalt");
    const knopf = doc.querySelector(".fuss button[aria-expanded]");
    if (!knopf?.checkVisibility()) return [...ergebnis, "Nächste Schritte", ...lies(".fuss").filter((text) => /Schritte/.test(text))];
    knopf.click();
    return [...ergebnis, ...lies(".inhalt")];
  }`;
  const ergebnisse = [EINGEHEND_MIT_RUECKRUF, NICHTS_ZU_TUN];
  const karten = ergebnisse.map((felder) => ({
    ...karte({ _meta: anrufMeta("de"), structuredContent: { call_id: "c1", status: "completed", failure_reason: null, duration_s: 5, last_transcript_lines: [] } }),
    html: ANRUFKARTE,
    bewegung: "reduce",
    antworten: { get_call_result: { _meta: anrufMeta("de"), structuredContent: { call_id: "c1", failure_reason: null, ...felder } } },
  }));
  const [zeilen] = await zeigeKarten(chrome, [karte(ergebnis(ergebnisse.map(anruf), "de"))], UNTER_NAME_UND_ZEIT);
  const gezeigt = await zeigeKarten(chrome, karten, aufDerKarte);
  assert.deepEqual(texteJeAnruf(zeilen), gezeigt.map(([erreicht, ...texte]) => {
    assert.equal(erreicht, "Eine Person");
    return texte;
  }));
});

test("Der Titel „Nächste Schritte“ sieht in der Anrufliste genauso aus wie auf der Anrufkarte", OPTIONS, async () => {
  const titelDerSchritte = `(doc) => {
    doc.querySelector(".fuss button[aria-expanded]")?.click();
    const mitText = (text) => [...doc.querySelectorAll("*")].find((el) => el.childElementCount === 0 && el.checkVisibility() && el.textContent.trim() === text);
    const titel = mitText("Nächste Schritte");
    const ersterSchritt = mitText("Salon Weber zurückrufen");
    if (!titel || !ersterSchritt) return null;
    const { fontSize, color } = doc.defaultView.getComputedStyle(titel);
    return { schriftgroesse: fontSize, farbe: color, abstandZumErstenSchritt: ersterSchritt.getBoundingClientRect().top - titel.getBoundingClientRect().bottom };
  }`;
  const anrufkarte = {
    ...karte({ _meta: anrufMeta("de"), structuredContent: { call_id: "c1", status: "completed", failure_reason: null, duration_s: 5, last_transcript_lines: [] } }),
    html: ANRUFKARTE,
    bewegung: "reduce",
    antworten: { get_call_result: { _meta: anrufMeta("de"), structuredContent: { call_id: "c1", failure_reason: null, ...EINGEHEND_MIT_RUECKRUF } } },
  };
  const [inDerListe, aufDerKarte] = await zeigeKarten(chrome, [karte(ergebnis([anruf(EINGEHEND_MIT_RUECKRUF)], "de")), anrufkarte], titelDerSchritte);
  assert.ok(aufDerKarte, "die aufgeklappte Anrufkarte zeigt „Nächste Schritte“ und den ersten Schritt");
  assert.deepEqual(inDerListe, aufDerKarte);
});

for (const { fall, felder, erwartet } of [
  { fall: "bleibt nach der Auswertung nichts zu tun, steht das ausdrücklich da", felder: NICHTS_ZU_TUN, erwartet: ["Termin abgesagt.", "Nächste Schritte", "Keine nächsten Schritte"] },
  { fall: "solange ein Anruf ausgewertet wird, steht nur dieser Hinweis da", felder: WIRD_AUSGEWERTET, erwartet: ["Wird ausgewertet"] },
  { fall: "gab es keine Auswertung, steht nichts da", felder: OHNE_AUSWERTUNG, erwartet: [] },
  { fall: "sind die nächsten Schritte nicht bekannt, steht nur die Zusammenfassung da", felder: { ...NICHTS_ZU_TUN, no_next_steps: false }, erwartet: ["Termin abgesagt."] },
])
  test(`Anrufliste: ${fall}, und keine leere Zeile`, OPTIONS, async () => {
    const [[zeile]] = await zeigeKarten(chrome, [karte(ergebnis([anruf(felder)], "de"))], UNTER_NAME_UND_ZEIT);
    assert.deepEqual({ texte: zeile.texte, leereZeile: zeile.leereZeile }, { texte: erwartet, leereZeile: false });
  });

test("Anrufliste: ein weiteres Ergebnis ersetzt die Schritte des vorigen, jeder Anruf behält seine eigenen und nichts steht doppelt da", OPTIONS, async () => {
  const offen = anruf(WIRD_AUSGEWERTET);
  const fertig = anruf({ ...NICHTS_ZU_TUN, next_steps: [{ who: "counterparty", what: "Rechnung schicken", until: null }], no_next_steps: false });
  const nichtsZuTun = anruf(NICHTS_ZU_TUN);
  const erste = ergebnis([offen, nichtsZuTun], "de");
  const faelle = [erste, ergebnis([nichtsZuTun, fertig], "de")].map((zweite) => karte(erste, { nachrichten: [danach(zweite)] }));
  const [gleich, anders] = await zeigeKarten(chrome, faelle, UNTER_NAME_UND_ZEIT);
  const nichts = ["Termin abgesagt.", "Nächste Schritte", "Keine nächsten Schritte"];
  assert.deepEqual(texteJeAnruf(gleich), [["Wird ausgewertet"], nichts]);
  assert.deepEqual(texteJeAnruf(anders), [nichts, ["Termin abgesagt.", "Nächste Schritte", "Rechnung schicken", "Gegenüber"]]);
});

test("Anrufliste: wechselt danach nur die Sprache, wechseln auch die Beschriftungen der nächsten Schritte", OPTIONS, async () => {
  const calls = [anruf({ ...NICHTS_ZU_TUN, next_steps: [{ who: "customer", what: "Rechnung zahlen", until: null }], no_next_steps: false }), anruf(NICHTS_ZU_TUN), anruf(WIRD_AUSGEWERTET)];
  const [zeilen] = await zeigeKarten(chrome, [karte(ergebnis(calls, "de"), { nachrichten: [danach({ _meta: anrufMeta("fr") })] })], UNTER_NAME_UND_ZEIT);
  assert.deepEqual(texteJeAnruf(zeilen), [
    ["Termin abgesagt.", "Prochaines étapes", "Rechnung zahlen", "Vous"],
    ["Termin abgesagt.", "Prochaines étapes", "Aucune prochaine étape"],
    ["Évaluation en cours"],
  ]);
});

const LANGES_WORT = "Haftpflichtversicherungsvertragsänderungsbestätigung";
const LANGER_TEXT = `${LANGES_WORT} ${LANGES_WORT.repeat(4)}`;
const AM_ENDE_DER_LISTE = `(doc) => {
  const liste = doc.querySelector(".liste");
  liste.scrollTop = liste.scrollHeight;
  const rand = liste.getBoundingClientRect();
  const texte = [...liste.querySelectorAll("*")].filter((el) => el.checkVisibility() && el.textContent.trim() !== "");
  return {
    text: liste.innerText,
    ragtHeraus: texte.filter((el) => el.getBoundingClientRect().right > rand.right + 0.5 || el.scrollWidth > el.clientWidth + 1 && doc.defaultView.getComputedStyle(el).display !== "inline").map((el) => el.textContent.slice(0, 40)),
    seiteZuBreit: doc.documentElement.scrollWidth > doc.documentElement.clientWidth,
    hoehe: rand.height,
    scrollt: liste.scrollHeight > liste.clientHeight,
    endeLesbar: texte.at(-1).getBoundingClientRect().bottom <= rand.bottom,
    fremdeElemente: liste.querySelectorAll("b, i, img").length,
  };
}`;

test("Anrufliste: lange Schritte brechen bei 320 und 420 px um, die Liste bleibt höchstens 480 px hoch und ist bis zum letzten Schritt zu lesen, HTML bleibt Text", OPTIONS, async () => {
  const next_steps = [
    ...["assistant", "customer", "counterparty", null].map((who) => ({ who, what: LANGER_TEXT, until: "2026-12-11T14:00" })),
    { who: "customer", what: "<b>fett</b>", until: "<i>bald</i>" },
  ];
  const calls = [1, 2].map(() => anruf({ ...EINGEHEND_MIT_RUECKRUF, result_summary: `${LANGER_TEXT} <img src=x>`, next_steps }));
  const faelle = [320, 420].map((breite) => karte(ergebnis(calls, "de"), { breite }));
  for (const { text, hoehe, ...gemessen } of await zeigeKarten(chrome, faelle, AM_ENDE_DER_LISTE)) {
    assert.deepEqual(gemessen, { ragtHeraus: [], seiteZuBreit: false, scrollt: true, endeLesbar: true, fremdeElemente: 0 });
    assert.ok(hoehe <= 480, `die Liste ist ${hoehe} px hoch`);
    for (const teil of ["<img src=x>", "<b>fett</b>", "<i>bald</i>"]) assert.ok(text.includes(teil), `„${teil}“ steht als Text in der Liste`);
  }
});

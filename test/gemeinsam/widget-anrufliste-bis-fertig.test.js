import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const ABSTAND_S = 3;
const EINE_MINUTE_S = 60;

const WIRD_AUSGEWERTET = { result_summary: null, result_pending: true, reached: null, counterparty_answer: null, next_steps: [], no_next_steps: false };
const NIE_AUSGEWERTET = { ...WIRD_AUSGEWERTET, result_pending: false };
const RUECKRUF = {
  result_summary: "Der Salon bittet um Rückruf.",
  result_pending: false,
  reached: "person",
  counterparty_answer: null,
  next_steps: [{ who: "assistant", what: "Salon Weber zurückrufen", until: null }],
  no_next_steps: false,
};
const ABGESAGT = { result_summary: "Termin abgesagt.", result_pending: false, reached: "person", counterparty_answer: null, next_steps: [], no_next_steps: true };

const HINWEIS = ["Wird ausgewertet"];
const GESTOPPT = ["Nicht mehr aktualisiert"];
const RUECKRUF_TEXTE = ["Der Salon bittet um Rückruf.", "Nächste Schritte", "Salon Weber zurückrufen", "Dein Assistent"];
const ABGESAGT_TEXTE = ["Termin abgesagt.", "Nächste Schritte", "Keine nächsten Schritte"];

const FEHLER_DES_CHATS = { error: { code: -32000, message: "kaputt" } };
const FEHLER_DES_WERKZEUGS = { result: { isError: true, content: [{ type: "text", text: "kaputt" }] } };

const anruf = (id, felder) => ({ id, direction: "inbound", counterparty: `Anrufer ${id}`, status: "completed", startedAt: "2026-12-10T13:30:00.000Z", ...felder });
const liste = (...calls) => ({ _meta: anrufMeta("de"), structuredContent: { calls } });

const warte = (sekunden) => ({ art: "warte", sekunden });
const antworte = (id, antwort) => ({ art: "antworte", id, antwort });
const liefere = (id, felder, sprache = "de") => antworte(id, { result: { _meta: anrufMeta(sprache), structuredContent: { call_id: id, failure_reason: null, to: null, objective: null, ...felder } } });
const melde = (params) => ({ art: "melde", params });

const TESTUHR = `<script>(() => {
  let jetztMs = 0;
  let nummer = 0;
  const gestellt = new Map();
  const stelle = (wiederholt) => (rueckruf, ms = 0, ...weitere) => {
    nummer += 1;
    gestellt.set(nummer, { rufe: () => rueckruf(...weitere), faelligMs: jetztMs + ms, abstandMs: wiederholt ? ms : null });
    return nummer;
  };
  const loesche = (kennung) => { gestellt.delete(kennung); };
  Object.assign(window, { setTimeout: stelle(false), setInterval: stelle(true), clearTimeout: loesche, clearInterval: loesche });
  window.eineSekundeVergeht = () => {
    jetztMs += 1000;
    for (const [kennung, wecker] of [...gestellt]) {
      if (wecker.faelligMs > jetztMs || !gestellt.has(kennung)) continue;
      if (wecker.abstandMs === null) gestellt.delete(kennung);
      else wecker.faelligMs = jetztMs + wecker.abstandMs;
      wecker.rufe();
    }
  };
})();</script>`;
const LISTE = (await ausgelieferteWidgets()).calls.replace("<head>", () => `<head>${TESTUHR}`);

const ABLAUF = (schritte) => `async (doc) => {
  const karte = doc.defaultView;
  const anfragen = [];
  window.addEventListener("message", ({ data }) => {
    if (data?.method === "tools/call" && data.params.name === "get_call_result") anfragen.push({ id: data.id, anruf: data.params.arguments.call_id });
  });
  const zugestellt = (ziel) => new Promise((fertig) => {
    const marke = "zugestellt-" + String(Math.random());
    const hoerer = ({ data }) => {
      if (data !== marke) return;
      ziel.removeEventListener("message", hoerer);
      fertig();
    };
    ziel.addEventListener("message", hoerer);
    ziel.postMessage(marke, "*");
  });
  const sende = (nachricht) => karte.postMessage({ jsonrpc: "2.0", ...nachricht }, "*");
  const texteUnterDerZeit = (zeile) => {
    const unterkante = zeile.querySelector('[data-field="startedAt"]').getBoundingClientRect().bottom - 1;
    return [...zeile.querySelectorAll("*")]
      .filter((el) => el.childElementCount === 0 && el.checkVisibility() && el.getBoundingClientRect().top >= unterkante)
      .map((el) => el.textContent.trim());
  };
  const verlauf = [];
  for (const schritt of ${JSON.stringify(schritte)}) {
    const vorher = anfragen.length;
    if (schritt.art === "warte") for (let i = 0; i < schritt.sekunden; i += 1) karte.eineSekundeVergeht();
    if (schritt.art === "melde") sende({ method: "ui/notifications/tool-result", params: schritt.params });
    if (schritt.art === "antworte") {
      const anfrage = anfragen.findLast(({ anruf }) => anruf === schritt.id);
      if (anfrage) sende({ id: anfrage.id, ...schritt.antwort });
    }
    await zugestellt(karte);
    await zugestellt(window);
    verlauf.push({ gefragt: anfragen.slice(vorher).map(({ anruf }) => anruf), zeilen: [...doc.querySelectorAll(".liste > *")].map(texteUnterDerZeit) });
  }
  return verlauf;
}`;

async function ablauf(ersteListe, schritte) {
  const fall = { html: LISTE, breite: 420, bewegung: "reduce", werkzeugergebnis: ersteListe };
  const [verlauf] = await zeigeKarten(chrome, [fall], ABLAUF(schritte));
  return verlauf;
}

test("Wird die Auswertung eines Anrufs fertig, während die Anrufliste offen ist, erscheinen Zusammenfassung und nächste Schritte von selbst, die anderen Anrufe bleiben stehen und die Liste fragt nicht weiter", OPTIONS, async () => {
  const nochNicht = Array.from({ length: 10 }, () => [warte(ABSTAND_S), liefere("a", WIRD_AUSGEWERTET)]).flat();
  const verlauf = await ablauf(liste(anruf("a", WIRD_AUSGEWERTET), anruf("b", ABGESAGT)), [...nochNicht, warte(ABSTAND_S), liefere("a", RUECKRUF), warte(EINE_MINUTE_S)]);
  assert.deepEqual(verlauf, [
    ...nochNicht.map(({ art }) => ({ gefragt: art === "warte" ? ["a"] : [], zeilen: [HINWEIS, ABGESAGT_TEXTE] })),
    { gefragt: ["a"], zeilen: [HINWEIS, ABGESAGT_TEXTE] },
    { gefragt: [], zeilen: [RUECKRUF_TEXTE, ABGESAGT_TEXTE] },
    { gefragt: [], zeilen: [RUECKRUF_TEXTE, ABGESAGT_TEXTE] },
  ]);
});

test("Werden zwei Anrufe zugleich ausgewertet, bekommt jeder in der Anrufliste sein eigenes Ergebnis", OPTIONS, async () => {
  const verlauf = await ablauf(liste(anruf("a", WIRD_AUSGEWERTET), anruf("b", WIRD_AUSGEWERTET)), [warte(ABSTAND_S), liefere("b", ABGESAGT), liefere("a", RUECKRUF)]);
  assert.deepEqual(verlauf.map(({ zeilen }) => zeilen), [
    [HINWEIS, HINWEIS],
    [HINWEIS, ABGESAGT_TEXTE],
    [RUECKRUF_TEXTE, ABGESAGT_TEXTE],
  ]);
});

test("Ist kein Anruf der Anrufliste in Auswertung, fragt sie nie nach", OPTIONS, async () => {
  const [{ gefragt }] = await ablauf(liste(anruf("a", RUECKRUF), anruf("b", NIE_AUSGEWERTET)), [warte(EINE_MINUTE_S)]);
  assert.deepEqual(gefragt, []);
});

test("Scheitert die Auswertung eines Anrufs endgültig, verschwindet „Wird ausgewertet“ aus der Anrufliste und sie fragt nicht weiter", OPTIONS, async () => {
  const [gefragt, geliefert, danach] = await ablauf(liste(anruf("a", WIRD_AUSGEWERTET)), [warte(ABSTAND_S), liefere("a", NIE_AUSGEWERTET), warte(EINE_MINUTE_S)]);
  assert.deepEqual(gefragt, { gefragt: ["a"], zeilen: [HINWEIS] });
  assert.deepEqual(geliefert, { gefragt: [], zeilen: [[]] });
  assert.deepEqual(danach, { gefragt: [], zeilen: [[]] });
});

for (const { art, fehler } of [
  { art: "eine Fehlerantwort des Chat-Programms", fehler: FEHLER_DES_CHATS },
  { art: "ein Fehler des Werkzeugs (isError)", fehler: FEHLER_DES_WERKZEUGS },
])
  test(`Kommt dreimal in Folge ${art}, steht in der Anrufliste „Nicht mehr aktualisiert“ und sie fragt nicht weiter`, OPTIONS, async () => {
    const einFehler = [warte(ABSTAND_S), antworte("a", fehler)];
    const verlauf = await ablauf(liste(anruf("a", WIRD_AUSGEWERTET)), [...einFehler, ...einFehler, ...einFehler, warte(EINE_MINUTE_S)]);
    assert.deepEqual(verlauf, [
      { gefragt: ["a"], zeilen: [HINWEIS] },
      { gefragt: [], zeilen: [HINWEIS] },
      { gefragt: ["a"], zeilen: [HINWEIS] },
      { gefragt: [], zeilen: [HINWEIS] },
      { gefragt: ["a"], zeilen: [HINWEIS] },
      { gefragt: [], zeilen: [GESTOPPT] },
      { gefragt: [], zeilen: [GESTOPPT] },
    ]);
  });

test("Kommt nach zwei Fehlern eine gute Antwort, fragt die Anrufliste auch nach zwei weiteren Fehlern noch nach und zeigt das Ergebnis", OPTIONS, async () => {
  const einFehler = [warte(ABSTAND_S), antworte("a", FEHLER_DES_CHATS)];
  const verlauf = await ablauf(liste(anruf("a", WIRD_AUSGEWERTET)), [
    ...einFehler, ...einFehler, warte(ABSTAND_S), liefere("a", WIRD_AUSGEWERTET), ...einFehler, ...einFehler, warte(ABSTAND_S), liefere("a", RUECKRUF),
  ]);
  assert.deepEqual(verlauf.slice(-2), [
    { gefragt: ["a"], zeilen: [HINWEIS] },
    { gefragt: [], zeilen: [RUECKRUF_TEXTE] },
  ]);
});

test("Zeigt der Chat inzwischen eine andere Anrufliste, landet eine späte Antwort nicht in der Zeile eines anderen Anrufs", OPTIONS, async () => {
  const [, neueListe, spaeteAntwort, naechsteFrage, eigenesErgebnis] = await ablauf(liste(anruf("a", WIRD_AUSGEWERTET)), [
    warte(ABSTAND_S),
    melde(liste(anruf("c", WIRD_AUSGEWERTET))),
    liefere("a", RUECKRUF),
    warte(ABSTAND_S),
    liefere("c", ABGESAGT),
  ]);
  assert.deepEqual(neueListe.zeilen, [HINWEIS]);
  assert.deepEqual(spaeteAntwort.zeilen, [HINWEIS], "die Antwort zu Anruf a ändert die Zeile von Anruf c nicht");
  assert.deepEqual(naechsteFrage.gefragt, ["c"], "gefragt wird nur noch nach dem Anruf, der in der Liste steht");
  assert.deepEqual(eigenesErgebnis.zeilen, [ABGESAGT_TEXTE]);
});

test("Bringt eine neue Anrufliste das fertige Ergebnis mit, bleibt es trotz einer späten Antwort „wird ausgewertet“ stehen und die Liste fragt nicht weiter", OPTIONS, async () => {
  const verlauf = await ablauf(liste(anruf("a", WIRD_AUSGEWERTET)), [
    warte(ABSTAND_S),
    melde(liste(anruf("a", RUECKRUF))),
    liefere("a", WIRD_AUSGEWERTET),
    warte(EINE_MINUTE_S),
  ]);
  assert.deepEqual(verlauf, [
    { gefragt: ["a"], zeilen: [HINWEIS] },
    { gefragt: [], zeilen: [RUECKRUF_TEXTE] },
    { gefragt: [], zeilen: [RUECKRUF_TEXTE] },
    { gefragt: [], zeilen: [RUECKRUF_TEXTE] },
  ]);
});

test("Wechselt die Sprache, während ein Anruf ausgewertet wird, fragt die Anrufliste weiter nach und zeigt das Ergebnis in der neuen Sprache", OPTIONS, async () => {
  const verlauf = await ablauf(liste(anruf("a", WIRD_AUSGEWERTET)), [melde({ _meta: anrufMeta("fr") }), warte(ABSTAND_S), liefere("a", RUECKRUF, "fr")]);
  assert.deepEqual(verlauf, [
    { gefragt: [], zeilen: [["Évaluation en cours"]] },
    { gefragt: ["a"], zeilen: [["Évaluation en cours"]] },
    { gefragt: [], zeilen: [["Der Salon bittet um Rückruf.", "Prochaines étapes", "Salon Weber zurückrufen", "Votre assistant"]] },
  ]);
});

const DREI_FEHLER = [1, 2, 3].flatMap(() => [warte(ABSTAND_S), antworte("a", FEHLER_DES_CHATS)]);
for (const { fall, schritte, erwartet } of [
  { fall: "ein nachgeholtes Ergebnis", schritte: [warte(ABSTAND_S), liefere("a", ABGESAGT)], erwartet: ["Termin abgesagt.", "Prochaines étapes", "Aucune prochaine étape"] },
  { fall: "der Hinweis „Nicht mehr aktualisiert“", schritte: DREI_FEHLER, erwartet: ["Plus de mise à jour"] },
])
  test(`Wechselt danach die Sprache, bleibt in der Anrufliste ${fall} stehen, mit Beschriftungen in der neuen Sprache`, OPTIONS, async () => {
    const verlauf = await ablauf(liste(anruf("a", WIRD_AUSGEWERTET)), [...schritte, melde({ _meta: anrufMeta("fr") })]);
    assert.deepEqual(verlauf.at(-1).zeilen, [erwartet]);
  });

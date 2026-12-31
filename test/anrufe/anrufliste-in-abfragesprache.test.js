import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ausgelieferteWidgets } from "../gemeinsam/hilfe-7235-widgets.js";
import { findChrome } from "../gemeinsam/widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "../gemeinsam/widget-schmal-messen.mjs";
import { eintragInListe, ergebnisFelder, zeileZu } from "./ergebnis-ueber-werkzeuge.js";
import {
  DEUTSCH,
  ERGEBNIS_DEUTSCH,
  ERGEBNIS_ENGLISCH,
  VIER_TEXTE,
  abruf,
  deutschGespeichert,
  eingehenderAnruf,
  starteHermes,
  starteUebersetzer,
  unveraendert,
  werkzeug,
} from "./ergebnis-uebersetzer.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const WARTEZEIT_DER_LISTE_MS = 20_000;
const ENGLISCH = "call_englisch";
const DEUTSCHER = "call_deutsch";
const IN_AUSWERTUNG = "call_in_auswertung";
const VIER_TEXTE_DEUTSCH = Object.values(DEUTSCH);
const DREISSIG = Array.from({ length: 30 }, (_, nummer) => `call_viele_${String(nummer)}`);
const chrome = findChrome();

let modell;
let srv;
let modellFuerViele;
let srvMitVielen;

before(async () => {
  modell = await starteUebersetzer();
  srv = await starteHermes(modell, [
    eingehenderAnruf(ENGLISCH, { startedAt: "2026-12-24T09:00:00.000Z" }),
    deutschGespeichert(DEUTSCHER, { startedAt: "2026-12-24T08:00:00.000Z" }),
    eingehenderAnruf(IN_AUSWERTUNG, { startedAt: "2026-12-24T07:00:00.000Z", auswertung: "offen" }),
  ]);
  modellFuerViele = await starteUebersetzer();
  srvMitVielen = await starteHermes(modellFuerViele, DREISSIG.map((id) => eingehenderAnruf(id)));
}, START);

after(async () => {
  await srv?.stop();
  await srvMitVielen?.stop();
  await modell?.close();
  await modellFuerViele?.close();
});

const listeAuf = (language, hermes = srv) => werkzeug(hermes, "list_calls", { language });
const ergebnisIn = (liste, callId) => ergebnisFelder("list_calls", eintragInListe(liste, callId));
const alleErgebnisseIn = (liste) => DREISSIG.map((id) => ergebnisIn(liste, id));
const dreissigMal = (ergebnis) => DREISSIG.map(() => ergebnis);

const vomModell = (sprache, ergebnis) => ({
  ...ergebnis,
  result_summary: `«${sprache}» ${ergebnis.result_summary}`,
  counterparty_answer: { ...ergebnis.counterparty_answer, text: `«${sprache}» ${ergebnis.counterparty_answer.text}` },
  next_steps: ergebnis.next_steps.map((schritt) => ({ ...schritt, what: `«${sprache}» ${schritt.what}` })),
});

async function abgelegt(hermes, sprache) {
  const { rows } = await hermes.sql("SELECT call_id FROM zusammenfassung_uebersetzt WHERE sprache = $1 AND texte IS NOT NULL", [sprache]);
  return rows.length;
}

async function bisAngefragt(t, { hermes, uebersetzer, liste, anzahl }) {
  const wartend = () => uebersetzer.lage.gehalten.length;
  await Promise.race([liste, hermes.warteBis(t, () => wartend() >= anzahl, [uebersetzer.ereignisse])]);
  await werkzeug(hermes, "get_agent_number", { language: "en" });
  return wartend();
}

function halteAntwortenFest(t, uebersetzer, haeltFest = () => true) {
  Object.assign(uebersetzer.lage, { gehalten: [], haeltFest });
  t.after(() => uebersetzer.freigeben());
}

test("Fragt der Assistent auf Deutsch nach der Anrufliste, stehen der englisch und der deutsch gespeicherte Anruf ganz auf Deutsch darin, und nur der englische wird übersetzt", GRENZE, async () => {
  const liste = await listeAuf("de");
  for (const id of [ENGLISCH, DEUTSCHER]) {
    assert.deepEqual(ergebnisIn(liste, id), ERGEBNIS_DEUTSCH, id);
    const zeile = zeileZu(liste, id);
    assert.deepEqual(VIER_TEXTE_DEUTSCH.filter((text) => !zeile.includes(text)), [], `deutsche Texte, die in der Zeile fehlen: ${zeile}`);
    assert.deepEqual(ergebnisFelder("get_call_result", (await abruf(srv, id)).structuredContent), ERGEBNIS_DEUTSCH, `get_call_result ${id}`);
  }
  assert.deepEqual(modell.ergebnisAnfragenAuf("de").map(({ texte }) => texte), [VIER_TEXTE], "Anfragen an das Modell");
});

const ERGEBNISTEXTE_JE_ZEILE = `(doc) => [...doc.querySelectorAll(".liste > *")].map((zeile) =>
  [...zeile.querySelectorAll('[data-field="result_summary"], [data-next-steps] *')]
    .filter((el) => el.childElementCount === 0 && el.checkVisibility())
    .map((el) => el.textContent.trim()))`;

test("Die Anrufliste im Chat zeigt auf Deutsch die übersetzte Zusammenfassung und die übersetzten nächsten Schritte", { ...GRENZE, skip: chrome ? false : OHNE_CHROMIUM }, async () => {
  const { structuredContent, _meta } = await listeAuf("de");
  const html = (await ausgelieferteWidgets()).calls;
  const [zeilen] = await zeigeKarten(chrome, [{ html, breite: 420, bewegung: "reduce", werkzeugergebnis: { structuredContent, _meta } }], ERGEBNISTEXTE_JE_ZEILE);
  const uebersetzbar = new Set([...VIER_TEXTE, ...VIER_TEXTE_DEUTSCH]);
  const deutsch = ["Die Zahnarztpraxis hat den Termin auf Donnerstag verlegt.", "Den neuen Termin bestätigen.", "Eine Erinnerung per E-Mail schicken."];
  const fertigeAnrufe = zeilen.slice(0, 2);
  assert.deepEqual(fertigeAnrufe.map((texte) => texte.filter((text) => uebersetzbar.has(text))), [deutsch, deutsch]);
});

test("Jeder Anruf wird je Sprache nur einmal übersetzt, egal ob get_call_result oder list_calls zuerst danach fragt", GRENZE, async () => {
  await abruf(srv, ENGLISCH, "es");
  await listeAuf("es");
  const liste = await listeAuf("es");
  await abruf(srv, DEUTSCHER, "es");
  assert.deepEqual(ergebnisIn(liste, ENGLISCH), vomModell("es", ERGEBNIS_ENGLISCH));
  assert.deepEqual(ergebnisIn(liste, DEUTSCHER), vomModell("es", ERGEBNIS_DEUTSCH));
  assert.deepEqual(modell.ergebnisAnfragenAuf("es").map(({ texte }) => texte), [VIER_TEXTE, VIER_TEXTE_DEUTSCH], "Anfragen an das Modell");
});

test("Scheitert die Übersetzung eines Anrufs, steht er in der gespeicherten Sprache in der Liste und die übrigen in der Sprache der Anfrage", GRENZE, async (t) => {
  modell.lage.verforme = (paare) => (paare.some(({ original }) => original === DEUTSCH[VIER_TEXTE[0]]) ? [] : paare);
  t.after(() => {
    modell.lage.verforme = unveraendert;
  });
  const liste = await listeAuf("nl");
  assert.deepEqual(ergebnisIn(liste, ENGLISCH), vomModell("nl", ERGEBNIS_ENGLISCH), "die übrigen");
  assert.deepEqual(ergebnisIn(liste, DEUTSCHER), ERGEBNIS_DEUTSCH, "der gescheiterte");
});

test("get_agent_status und get_agent_number lösen keine Übersetzung von Ergebnissen aus", GRENZE, async () => {
  await werkzeug(srv, "get_agent_status", { language: "it" });
  await werkzeug(srv, "get_agent_number", { language: "it" });
  assert.equal(modell.ergebnisAnfragenAuf("it").length, 0, "Anfragen an das Modell");
});

test("Ein Anruf, der noch ausgewertet wird, steht ohne Ergebnis in der Liste und wird nicht übersetzt", GRENZE, async () => {
  const { result_pending: offen, result_summary: zusammenfassung } = ergebnisIn(await listeAuf("pt"), IN_AUSWERTUNG);
  assert.deepEqual({ offen, zusammenfassung }, { offen: true, zusammenfassung: null });
  assert.equal(modell.ergebnisAnfragenAuf("pt").length, 2, "Anfragen an das Modell, eine je fertigem Anruf");
});

test("Antwortet das Modell für einen Anruf nicht innerhalb von 20 Sekunden, kommt die Liste ohne diese Übersetzung, und der nächste Abruf zeigt sie ohne neue Anfrage", GRENZE, async (t) => {
  await srv.uhr.anhalten();
  halteAntwortenFest(t, modell, (texte) => texte.includes(DEUTSCH[VIER_TEXTE[0]]));
  const abfrage = listeAuf("da");
  assert.equal(await bisAngefragt(t, { hermes: srv, uebersetzer: modell, liste: abfrage, anzahl: 1 }), 1, "Anfragen, auf die das Modell nicht antwortet");
  await srv.warteBis(t, async () => (await abgelegt(srv, "da")) === 1, [modell.ereignisse]);

  await srv.uhr.vorstellen(WARTEZEIT_DER_LISTE_MS);
  const liste = await abfrage;
  assert.equal(modell.abgebrocheneAnfragen(), 0, "Anfragen, die schon abgebrochen waren, als die Liste kam");
  assert.deepEqual(ergebnisIn(liste, ENGLISCH), vomModell("da", ERGEBNIS_ENGLISCH), "der fertige Anruf");
  assert.deepEqual(ergebnisIn(liste, DEUTSCHER), ERGEBNIS_DEUTSCH, "der Anruf ohne Antwort des Modells");

  modell.freigeben();
  await srv.warteBis(t, async () => (await abgelegt(srv, "da")) === 2);
  assert.deepEqual(ergebnisIn(await listeAuf("da"), DEUTSCHER), vomModell("da", ERGEBNIS_DEUTSCH), "nach der späten Antwort");
  assert.equal(modell.ergebnisAnfragenAuf("da").length, 2, "Anfragen an das Modell, eine je Anruf");
});

test("Fragt der Assistent nach der Anrufliste, während get_call_result denselben Anruf noch übersetzt, bekommen beide die Übersetzung, und sie wird nur einmal bezahlt", GRENZE, async (t) => {
  await srv.uhr.anhalten();
  halteAntwortenFest(t, modell, (texte) => texte.includes(VIER_TEXTE[0]));
  const einzeln = abruf(srv, ENGLISCH, "fi");
  assert.equal(await bisAngefragt(t, { hermes: srv, uebersetzer: modell, liste: einzeln, anzahl: 1 }), 1, "festgehaltene Anfragen");
  const liste = listeAuf("fi");
  await srv.warteBis(t, async () => (await abgelegt(srv, "fi")) === 1, [modell.ereignisse]);

  modell.freigeben();
  assert.deepEqual(ergebnisFelder("get_call_result", (await einzeln).structuredContent), vomModell("fi", ERGEBNIS_ENGLISCH), "get_call_result");
  assert.deepEqual(ergebnisIn(await liste, ENGLISCH), vomModell("fi", ERGEBNIS_ENGLISCH), "list_calls");
  assert.deepEqual(modell.ergebnisAnfragenAuf("fi").map(({ texte }) => texte), [VIER_TEXTE, VIER_TEXTE_DEUTSCH], "Anfragen an das Modell, eine je Anruf");
});

test("Fragen zwei Assistenten zugleich in zwei Sprachen nach 30 Anrufen, laufen nie mehr als 10 Übersetzungen gleichzeitig, und beide bekommen alle 30 übersetzt", GRENZE, async (t) => {
  await srvMitVielen.uhr.anhalten();
  halteAntwortenFest(t, modellFuerViele);
  const listen = Promise.all([listeAuf("de", srvMitVielen), listeAuf("fr", srvMitVielen)]);
  for (const runde of [1, 2, 3, 4, 5, 6]) {
    const gleichzeitig = await bisAngefragt(t, { hermes: srvMitVielen, uebersetzer: modellFuerViele, liste: listen, anzahl: 10 });
    assert.equal(gleichzeitig, 10, `gleichzeitige Anfragen an das Modell in Runde ${String(runde)}`);
    modellFuerViele.beantworteWartende();
  }
  const [deutsch, franzoesisch] = await listen;
  assert.deepEqual(alleErgebnisseIn(deutsch), dreissigMal(ERGEBNIS_DEUTSCH));
  assert.deepEqual(alleErgebnisseIn(franzoesisch), dreissigMal(vomModell("fr", ERGEBNIS_ENGLISCH)));
});

test("Hält das Modell 10 von 30 Übersetzungen fest, kommt die Liste nach 20 Sekunden, die wartenden 20 starten nicht mehr, und der nächste Abruf übersetzt sie sofort", GRENZE, async (t) => {
  await srvMitVielen.uhr.anhalten();
  halteAntwortenFest(t, modellFuerViele);
  const abfrage = listeAuf("es", srvMitVielen);
  assert.equal(await bisAngefragt(t, { hermes: srvMitVielen, uebersetzer: modellFuerViele, liste: abfrage, anzahl: 10 }), 10, "festgehaltene Anfragen");

  await srvMitVielen.uhr.vorstellen(WARTEZEIT_DER_LISTE_MS);
  const liste = await abfrage;
  assert.equal(modellFuerViele.abgebrocheneAnfragen(), 0, "Anfragen, die schon abgebrochen waren, als die Liste kam");
  assert.deepEqual(alleErgebnisseIn(liste), dreissigMal(ERGEBNIS_ENGLISCH), "nach 20 Sekunden");

  modellFuerViele.freigeben();
  await srvMitVielen.warteBis(t, async () => (await abgelegt(srvMitVielen, "es")) >= 10);
  await werkzeug(srvMitVielen, "get_agent_number", { language: "en" });
  assert.equal(modellFuerViele.ergebnisAnfragenAuf("es").length, 10, "Anfragen, nachdem das Modell wieder antwortet");

  assert.deepEqual(alleErgebnisseIn(await listeAuf("es", srvMitVielen)), dreissigMal(vomModell("es", ERGEBNIS_ENGLISCH)), "der nächste Abruf");
  assert.equal(modellFuerViele.ergebnisAnfragenAuf("es").length, 30, "Anfragen insgesamt, eine je Anruf");
});

test("Hat eine andere Instanz die Übersetzungen gespeichert, während 20 von 30 Anrufen noch warten, kommt die Liste in diesem Wortlaut, und das Modell übersetzt die wartenden nicht noch einmal", GRENZE, async (t) => {
  await srvMitVielen.uhr.anhalten();
  halteAntwortenFest(t, modellFuerViele);
  const abfrage = listeAuf("pl", srvMitVielen);
  assert.equal(await bisAngefragt(t, { hermes: srvMitVielen, uebersetzer: modellFuerViele, liste: abfrage, anzahl: 10 }), 10, "festgehaltene Anfragen");

  await srvMitVielen.sql(
    "INSERT INTO zusammenfassung_uebersetzt (call_id, tenant_id, sprache, texte) SELECT id, tenant_id, 'pl', $2::jsonb FROM call WHERE id = ANY($1)",
    [DREISSIG, JSON.stringify(DEUTSCH)],
  );
  modellFuerViele.freigeben();
  assert.deepEqual(alleErgebnisseIn(await abfrage), dreissigMal(ERGEBNIS_DEUTSCH), "der Wortlaut der anderen Instanz");
  assert.equal(modellFuerViele.ergebnisAnfragenAuf("pl").length, 10, "Anfragen an das Modell, keine für die 20 wartenden Anrufe");
});

test("Fragt ein zweiter Assistent 10 Sekunden nach dem ersten dieselbe Liste ab, werden die wartenden Anrufe auch nach Ablauf der ersten Wartezeit noch für ihn übersetzt", GRENZE, async (t) => {
  await srvMitVielen.uhr.anhalten();
  halteAntwortenFest(t, modellFuerViele);
  const erste = listeAuf("sv", srvMitVielen);
  assert.equal(await bisAngefragt(t, { hermes: srvMitVielen, uebersetzer: modellFuerViele, liste: erste, anzahl: 10 }), 10, "festgehaltene Anfragen");

  await srvMitVielen.uhr.vorstellen(10_000);
  const zweite = listeAuf("sv", srvMitVielen);
  await werkzeug(srvMitVielen, "get_agent_number", { language: "en" });
  await srvMitVielen.uhr.vorstellen(10_000);
  assert.deepEqual(alleErgebnisseIn(await erste), dreissigMal(ERGEBNIS_ENGLISCH), "die erste Liste nach 20 Sekunden");

  modellFuerViele.freigeben();
  assert.deepEqual(alleErgebnisseIn(await zweite), dreissigMal(vomModell("sv", ERGEBNIS_ENGLISCH)), "die zweite Liste, 10 Sekunden nach ihrer Anfrage");
});

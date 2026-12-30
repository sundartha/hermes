import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ausgelieferteWidgets } from "../gemeinsam/hilfe-7235-widgets.js";
import { anrufkarte } from "../helpers/anrufkarte-ergebniszeile.js";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { ergebnisFelder } from "./ergebnis-ueber-werkzeuge.js";
import {
  DEUTSCH,
  ERGEBNIS_DEUTSCH,
  ERGEBNIS_ENGLISCH,
  VIER_TEXTE,
  WOERTERBUCH,
  ZUSAGE,
  abruf,
  eingehenderAnruf,
  ergebnisVon,
  starteHermes,
  starteUebersetzer,
  unveraendert,
  werkzeug,
} from "./ergebnis-uebersetzer.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const PAUSE_DER_SCHUTZSCHALTUNG_MS = 30_000;
const ZEHN_MINUTEN_MS = 600_000;
const REST_BIS_ZEHN_MINUTEN_MS = 570_000;
const KARTENNUMMER = "4111 1111 1111 1111";
const KARTE = (await ausgelieferteWidgets()).call;

const [ZUSAMMENFASSUNG] = VIER_TEXTE;

const ohneDenLetzten = (paare) => paare.slice(0, -1);
const letzterMit = (translation) => (paare) => [...ohneDenLetzten(paare), { original: VIER_TEXTE.at(-1), translation }];

const UNBRAUCHBAR = [
  { fall: "einen Eintrag zu wenig", id: "call_einer_fehlt", verforme: ohneDenLetzten },
  { fall: "einen Eintrag zu viel", id: "call_einer_zu_viel", verforme: (paare) => [...paare, { original: "One more sentence.", translation: "Noch ein Satz." }] },
  { fall: "einen Eintrag ohne Übersetzung", id: "call_einer_ohne", verforme: (paare) => [...ohneDenLetzten(paare), { original: VIER_TEXTE.at(-1) }] },
  { fall: "eine leere Übersetzung", id: "call_einer_leer", verforme: letzterMit(" ") },
  { fall: "eine Übersetzung mit 4001 Zeichen", id: "call_einer_zu_lang", verforme: letzterMit("x".repeat(4001)) },
];

let modell;
const lage = { srv: null };

before(async () => {
  modell = await starteUebersetzer();
  lage.srv = await starteHermes(modell, [
    ...["call_deutsch", "call_karte", "call_neustart", "call_alte_ablage", "call_lange_zusage"].map((id) => eingehenderAnruf(id)),
    ...UNBRAUCHBAR.map(({ id }) => eingehenderAnruf(id)),
    ...["call_teilweise_abgelegt", "call_andere_instanz", "call_gleichzeitig", "call_erfundene_sprache"].map((id) => eingehenderAnruf(id)),
    eingehenderAnruf("call_ohne_zusammenfassung", { summary: null }),
    eingehenderAnruf("call_kartennummer", { zusage: `They charge card ${KARTENNUMMER}.`, schritt: `Check card ${KARTENNUMMER}.` }),
  ]);
}, START);

after(async () => {
  await lage.srv?.stop();
  await modell?.close();
});

test("Fragt der Assistent auf Deutsch nach einem englisch gespeicherten Anruf, liefert get_call_result Zusammenfassung, Zusage und beide nächsten Schritte auf Deutsch", GRENZE, async () => {
  const { structuredContent, content } = await abruf(lage.srv, "call_deutsch");
  assert.deepEqual(ergebnisFelder("structuredContent", structuredContent), ERGEBNIS_DEUTSCH);
  assert.deepEqual(ergebnisFelder("Text", JSON.parse(content[0].text)), ERGEBNIS_DEUTSCH);
});

test("Die Anrufkarte zeigt auf Deutsch die übersetzte Zusammenfassung, darunter die übersetzte Zusage, und nach einem Klick auf den Knopf unten rechts die übersetzten nächsten Schritte", GRENZE, async () => {
  const { structuredContent, _meta } = await abruf(lage.srv, "call_karte");
  const karte = anrufkarte(KARTE);
  karte.melde({ _meta, structuredContent: { call_id: "anruf_karte", status: "completed" } });
  karte.melde({ _meta, structuredContent: { ...structuredContent, call_id: "anruf_karte" } });
  assert.deepEqual(karte.fach().slice(1), ["Die Zahnarztpraxis hat den Termin auf Donnerstag verlegt.", "Die Praxis hält den Platz um zehn Uhr frei."]);
  karte.schalteSchritteUm();
  assert.match(karte.text("[data-next-steps]"), /^Den neuen Termin bestätigen\..*Eine Erinnerung per E-Mail schicken\./s);
});

test("Ein übersetztes Ergebnis kommt beim zweiten Abruf und nach einem Neustart wieder, das Modell übersetzt es nur einmal", GRENZE, async () => {
  const vorher = modell.ergebnisAnfragen().length;
  assert.deepEqual(await ergebnisVon(lage.srv, "call_neustart"), ERGEBNIS_DEUTSCH);
  assert.deepEqual(await ergebnisVon(lage.srv, "call_neustart"), ERGEBNIS_DEUTSCH);
  lage.srv = await lage.srv.neustart();
  assert.deepEqual(await ergebnisVon(lage.srv, "call_neustart"), ERGEBNIS_DEUTSCH);
  assert.equal(modell.ergebnisAnfragen().length - vorher, 1, "Anfragen an das Modell");
});

for (const { fall, id, verforme } of UNBRAUCHBAR)
  test(`Liefert das Modell ${fall}, kommt das ganze Ergebnis in der gespeicherten Sprache, nie gemischt`, GRENZE, async (t) => {
    modell.lage.verforme = verforme;
    t.after(() => {
      modell.lage.verforme = unveraendert;
    });
    const ergebnis = await ergebnisVon(lage.srv, id);
    assert.deepEqual(modell.ergebnisAnfragen().at(-1).texte, VIER_TEXTE, "Vorbedingung: das Modell sollte alle vier Texte übersetzen");
    assert.deepEqual(ergebnis, ERGEBNIS_ENGLISCH);
  });

test("Gibt es zu einem Anruf nur eine früher gespeicherte Übersetzung der Zusammenfassung, kommt trotzdem das ganze Ergebnis auf Deutsch", GRENZE, async () => {
  await lage.srv.sql("INSERT INTO zusammenfassung_uebersetzt (call_id, tenant_id, sprache, text) VALUES ($1, $2, 'de', $3)", [
    "call_alte_ablage",
    BOOTSTRAP_TENANT_ID,
    "Termin verlegt.",
  ]);
  assert.deepEqual(await ergebnisVon(lage.srv, "call_alte_ablage"), ERGEBNIS_DEUTSCH);
});

const andereInstanzSpeichert = (callId, texte) =>
  lage.srv.sql("INSERT INTO zusammenfassung_uebersetzt (call_id, tenant_id, sprache, texte) VALUES ($1, $2, 'de', $3::jsonb)", [
    callId,
    BOOTSTRAP_TENANT_ID,
    JSON.stringify(texte),
  ]);

test("Ist nur ein Teil eines Ergebnisses auf Deutsch gespeichert, kommt das ganze Ergebnis auf Deutsch, nie gemischt", GRENZE, async () => {
  await andereInstanzSpeichert("call_teilweise_abgelegt", { [ZUSAMMENFASSUNG]: DEUTSCH[ZUSAMMENFASSUNG] });
  assert.deepEqual(await ergebnisVon(lage.srv, "call_teilweise_abgelegt"), ERGEBNIS_DEUTSCH);
});

test("Ist die Übersetzung hier gescheitert und hat eine andere Instanz sie inzwischen gespeichert, kommt das Ergebnis sofort auf Deutsch", GRENZE, async (t) => {
  modell.lage.ergebnisseScheitern = true;
  t.after(() => {
    modell.lage.ergebnisseScheitern = false;
  });
  assert.deepEqual(await ergebnisVon(lage.srv, "call_andere_instanz"), ERGEBNIS_ENGLISCH, "Vorbedingung: die Übersetzung scheitert");
  await andereInstanzSpeichert("call_andere_instanz", DEUTSCH);
  assert.deepEqual(await ergebnisVon(lage.srv, "call_andere_instanz"), ERGEBNIS_DEUTSCH);
});

test("Übersetzen zwei Instanzen dasselbe Ergebnis gleichzeitig, zeigt schon der erste Abruf den zuerst gespeicherten Wortlaut", GRENZE, async (t) => {
  const vorher = modell.ergebnisAnfragen().length;
  modell.lage.gehalten = [];
  t.after(() => modell.freigeben());
  const ergebnis = ergebnisVon(lage.srv, "call_gleichzeitig");
  await lage.srv.warteBis(t, () => modell.ergebnisAnfragen().length > vorher, [modell.ereignisse]);
  await andereInstanzSpeichert("call_gleichzeitig", { ...DEUTSCH, [ZUSAMMENFASSUNG]: "Der Termin ist jetzt am Donnerstag." });
  modell.freigeben();
  assert.deepEqual(await ergebnis, { ...ERGEBNIS_DEUTSCH, result_summary: "Der Termin ist jetzt am Donnerstag." });
});

test("Fragt der Assistent in einer Sprache, die es nicht gibt, kommt das Ergebnis in der gespeicherten Sprache, ohne das Modell zu bezahlen", GRENZE, async () => {
  const vorher = modell.ergebnisAnfragen().length;
  const { structuredContent } = await abruf(lage.srv, "call_erfundene_sprache", "xx");
  assert.deepEqual(ergebnisFelder("get_call_result", structuredContent), ERGEBNIS_ENGLISCH);
  assert.equal(modell.ergebnisAnfragen().length - vorher, 0, "Anfragen an das Modell");
});

test("Hat ein älteres Ergebnis keine Zusammenfassung, kommen Zusage und nächste Schritte trotzdem auf Deutsch", GRENZE, async () => {
  assert.deepEqual(await ergebnisVon(lage.srv, "call_ohne_zusammenfassung"), { ...ERGEBNIS_DEUTSCH, result_summary: null });
});

test("Eine Zusage, die übersetzt 260 Zeichen lang ist, kommt ungekürzt an", GRENZE, async (t) => {
  const langeZusage = `Die Praxis ${"hält frei ".repeat(24)}bis zehn.`;
  assert.equal(langeZusage.length, 260, "Vorbedingung: Länge der Übersetzung");
  modell.lage.woerterbuch = { de: { ...DEUTSCH, [ZUSAGE]: langeZusage } };
  t.after(() => {
    modell.lage.woerterbuch = WOERTERBUCH;
  });
  const { counterparty_answer: antwort } = await ergebnisVon(lage.srv, "call_lange_zusage");
  assert.deepEqual(antwort, { kind: "agreed", text: langeZusage });
});

test("Eine Kartennummer in der Zusage oder in einem Schritt geht nur maskiert an das Übersetzungsmodell", GRENZE, async () => {
  const { counterparty_answer: antwort, next_steps: schritte } = await ergebnisVon(lage.srv, "call_kartennummer");
  assert.equal(antwort.text, "«de» They charge card ****1111.");
  assert.equal(schritte[0].what, "«de» Check card ****1111.");
  assert.deepEqual(modell.anfragen.filter(({ body }) => body.includes(KARTENNUMMER)), [], "Anfragen mit der ganzen Kartennummer");
});

const ANTWORTDAUER_MS = 12_000;
const SDK_UHR_MELDUNG = "[test-sdk-uhr] vorgestellt";
const SDK_UHR = `
const echt = globalThis.setTimeout;
const fristen = [];
const gestellt = (fertig, ms, ...rest) => {
  if (new Error().stack.includes("@anthropic-ai/sdk")) fristen.push({ fertig, ms });
  return echt(fertig, ms, ...rest);
};
globalThis.setTimeout = Object.defineProperties(gestellt, Object.getOwnPropertyDescriptors(echt));
process.on("SIGUSR2", () => {
  for (const { fertig, ms } of fristen) if (ms <= ${ANTWORTDAUER_MS}) fertig();
  process.stdout.write("${SDK_UHR_MELDUNG} fristen=" + fristen.length + "\\n");
});`;

async function mitEigenemHermes(t, anrufe, env) {
  const eigenesModell = await starteUebersetzer();
  t.after(() => eigenesModell.close());
  const srv = await starteHermes(eigenesModell, anrufe, env);
  t.after(() => srv.stop());
  return { eigenesModell, srv };
}

test("Fehlt der Datenbank die alte Spalte text, kommt ein übersetztes Ergebnis trotzdem auf Deutsch und nach einem Neustart ohne neue Modellanfrage wieder", START, async (t) => {
  const { eigenesModell, srv } = await mitEigenemHermes(t, [eingehenderAnruf("call_ohne_alte_spalte")]);
  await srv.sql("ALTER TABLE zusammenfassung_uebersetzt DROP COLUMN IF EXISTS text");
  assert.deepEqual(await ergebnisVon(srv, "call_ohne_alte_spalte"), ERGEBNIS_DEUTSCH, "erster Abruf");
  const neuGestartet = await srv.neustart();
  t.after(() => neuGestartet.stop());
  assert.deepEqual(await ergebnisVon(neuGestartet, "call_ohne_alte_spalte"), ERGEBNIS_DEUTSCH, "nach dem Neustart");
  assert.equal(eigenesModell.ergebnisAnfragen().length, 1, "Anfragen an das Modell");
});

test("Braucht das Modell für ein großes Ergebnis 12 Sekunden, kommt es trotzdem übersetzt", START, async (t) => {
  const { eigenesModell, srv } = await mitEigenemHermes(t, [eingehenderAnruf("call_langsam")], {
    NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(SDK_UHR)}`,
  });
  await werkzeug(srv, "get_call_status", { call_id: "call_langsam", language: "de" });
  eigenesModell.lage.gehalten = [];
  t.after(() => eigenesModell.freigeben());
  const ergebnis = ergebnisVon(srv, "call_langsam");
  await srv.warteBis(t, () => eigenesModell.ergebnisAnfragen().length > 0, [eigenesModell.ereignisse]);
  srv.child.kill("SIGUSR2");
  await srv.warteBis(t, () => srv.stdout.includes(SDK_UHR_MELDUNG));
  assert.doesNotMatch(srv.stdout, /\[test-sdk-uhr\] vorgestellt fristen=0/, "Vorbedingung: die Frist der Modellanfrage läuft über die gestellte Uhr");
  eigenesModell.freigeben();
  assert.deepEqual(await ergebnis, ERGEBNIS_DEUTSCH);
});

const EIN_FEHLER_OEFFNET = Object.freeze({ LLM_BREAKER_THRESHOLD: "1", LLM_BREAKER_COOLDOWN_MS: String(PAUSE_DER_SCHUTZSCHALTUNG_MS) });

test("Scheitern Übersetzungen von Ergebnissen, bekommt ein Anruf in einer neuen Sprache seine festen Beschriftungen trotzdem", START, async (t) => {
  const { eigenesModell, srv } = await mitEigenemHermes(t, [eingehenderAnruf("call_gescheitert")], EIN_FEHLER_OEFFNET);
  await werkzeug(srv, "get_call_status", { call_id: "call_gescheitert", language: "de" });
  eigenesModell.lage.ergebnisseScheitern = true;
  assert.deepEqual(await ergebnisVon(srv, "call_gescheitert"), ERGEBNIS_ENGLISCH, "Vorbedingung: die Übersetzung des Ergebnisses scheitert");
  const { _meta } = await werkzeug(srv, "get_call_status", { call_id: "call_gescheitert", language: "pt" });
  assert.equal(_meta["hermes/labels"]?.["Recent calls"], "«pt» Recent calls");
});

test("Nach der Pause der Schutzschaltung kommt ein noch nie angefragter Anruf übersetzt, der wirklich gescheiterte erst nach 10 Minuten", START, async (t) => {
  const { eigenesModell, srv } = await mitEigenemHermes(t, [eingehenderAnruf("call_gescheitert"), eingehenderAnruf("call_nie_angefragt")], EIN_FEHLER_OEFFNET);
  await werkzeug(srv, "get_call_status", { call_id: "call_gescheitert", language: "de" });
  await srv.uhr.anhalten();
  eigenesModell.lage.ergebnisseScheitern = true;
  assert.deepEqual(await ergebnisVon(srv, "call_gescheitert"), ERGEBNIS_ENGLISCH, "das Modell scheitert");
  eigenesModell.lage.ergebnisseScheitern = false;
  assert.deepEqual(await ergebnisVon(srv, "call_nie_angefragt"), ERGEBNIS_ENGLISCH, "die Schutzschaltung ist offen");

  await srv.uhr.vorstellen(PAUSE_DER_SCHUTZSCHALTUNG_MS);
  assert.deepEqual(await ergebnisVon(srv, "call_nie_angefragt"), ERGEBNIS_DEUTSCH, "nie angefragt, nach 30 Sekunden");
  assert.deepEqual(await ergebnisVon(srv, "call_gescheitert"), ERGEBNIS_ENGLISCH, "gescheitert, nach 30 Sekunden");

  await srv.uhr.vorstellen(REST_BIS_ZEHN_MINUTEN_MS);
  assert.deepEqual(await ergebnisVon(srv, "call_gescheitert"), ERGEBNIS_DEUTSCH, "gescheitert, nach 10 Minuten");
});

test("Fehlt in der Antwort des Modells eine Übersetzung, wird nichts gespeichert: Nach 10 Minuten übersetzt das Modell neu, und das Ergebnis kommt auf Deutsch", START, async (t) => {
  const { eigenesModell, srv } = await mitEigenemHermes(t, [eingehenderAnruf("call_unvollstaendig")]);
  await srv.uhr.anhalten();
  eigenesModell.lage.verforme = ohneDenLetzten;
  assert.deepEqual(await ergebnisVon(srv, "call_unvollstaendig"), ERGEBNIS_ENGLISCH, "eine Übersetzung fehlt");

  eigenesModell.lage.verforme = unveraendert;
  await srv.uhr.vorstellen(ZEHN_MINUTEN_MS);
  assert.deepEqual(await ergebnisVon(srv, "call_unvollstaendig"), ERGEBNIS_DEUTSCH, "nach 10 Minuten, das Modell antwortet vollständig");
});

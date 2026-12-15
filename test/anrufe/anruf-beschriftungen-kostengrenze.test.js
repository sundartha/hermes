import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import {
  DEPLOY_TOKEN,
  MANDANT_OHNE_FREIGABE,
  anrufBeenden,
  beendeterAnruf,
  mitBeschriftungsServer,
  ohneBeschriftungen,
  pruefeBeschriftungen,
} from "../helpers/beschriftungen-server.js";
import { ANTWORT } from "../helpers/uebersetzungsmodell-attrappe.js";

const ABRUFE_KURZ_NACH_DEM_FEHLSCHLAG = 5;
const SPERRFENSTER_SICHER_VORBEI_MS = 30 * 60 * 1000;
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;

let zielZaehler = 0;
async function gespeicherteAnrufe(srv) {
  const { calls } = await srv.leseSpeicher();
  return calls;
}

const naechstesZiel = () => `+4915112342${String(100 + zielZaehler++)}`;

const placeCall = (werkzeug, language) =>
  werkzeug("place_call", { to: naechstesZiel(), objective: `Termin vereinbaren (${language})`, opening_sentence: "Es geht um einen Termin.", language });

async function angelegterAnruf({ lage, werkzeug }, language) {
  const ergebnis = await placeCall(werkzeug, language);
  assert.notEqual(ergebnis.isError, true, `der Anruf laeuft trotz gescheiterter Texterzeugung: ${JSON.stringify(ergebnis)}`);
  const callId = ergebnis.structuredContent.call_id;
  const gespeichert = (await gespeicherteAnrufe(lage.srv)).find((call) => call.id === callId);
  assert.equal(gespeichert?.language, language, "der Anruf ist angelegt");
  return { ergebnis, callId };
}

async function setzeAnrufpause(srv, an) {
  const res = await abrufMitFrist(`${srv.localUrl}/intern/anrufpause`, {
    method: "POST",
    headers: { Authorization: `Bearer ${DEPLOY_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ an }),
  });
  assert.equal(res.status, HTTP_OK, `Anrufpause ${String(an)} gesetzt`);
}

test("Kriterium 10: fehlt ein Schluessel in der Antwort, wird nichts gespeichert, der Anruf laeuft, fuenf Abrufe danach fragen nicht erneut, der erste Abruf nach dem Sperrfenster fragt genau einmal und zeigt die Texte", async () => {
  await mitBeschriftungsServer([], async (umgebung) => {
    const { lage, modell, werkzeug } = umgebung;
    modell.antworteMit(ANTWORT.SCHLUESSEL_FEHLT);
    const { ergebnis, callId } = await angelegterAnruf(umgebung, "es");
    assert.ok(ohneBeschriftungen(ergebnis), "eine unvollstaendige Antwort liefert kein hermes/labels");
    const nachFehlschlag = modell.anfragen();
    assert.ok(nachFehlschlag >= 1, "nach dem Anlegen wird das Uebersetzungsmodell fuer es gefragt");

    for (let abruf = 1; abruf <= ABRUFE_KURZ_NACH_DEM_FEHLSCHLAG; abruf += 1) {
      const status = await werkzeug("get_call_status", { call_id: callId, language: "es" });
      assert.notEqual(status.isError, true, JSON.stringify(status));
      assert.ok(ohneBeschriftungen(status), `Abruf ${String(abruf)} im Sperrfenster liefert kein hermes/labels`);
    }
    assert.equal(modell.anfragen(), nachFehlschlag, "im Sperrfenster wird das Uebersetzungsmodell fuer es nicht erneut gefragt");

    modell.antworteMit(ANTWORT.GUELTIG);
    await lage.srv.uhr.vorstellen(SPERRFENSTER_SICHER_VORBEI_MS);
    pruefeBeschriftungen(await werkzeug("get_call_status", { call_id: callId, language: "es" }), modell, "erster Abruf nach dem Sperrfenster");
    assert.equal(modell.anfragen(), nachFehlschlag + 1, "der erste Abruf nach dem Sperrfenster fragt genau einmal");
    pruefeBeschriftungen(await werkzeug("get_call_status", { call_id: callId, language: "es" }), modell, "Abruf nach der gelungenen Erzeugung");
    assert.equal(modell.anfragen(), nachFehlschlag + 1, "die gespeicherten Texte werden gelesen, nicht neu erzeugt");
  });
});

const UNBRAUCHBARE_ANTWORTEN = [
  { art: ANTWORT.PLATZHALTER_FEHLT, sprache: "pt", wie: "ein Platzhalter fehlt" },
  { art: ANTWORT.KEIN_TEXT, sprache: "el", wie: "ein Wert ist leer" },
  { art: ANTWORT.FEHLER, sprache: "ja", wie: "das Modell antwortet mit Fehler" },
  { art: ANTWORT.SCHWEIGT, sprache: "ko", wie: "das Modell antwortet nicht in der Frist" },
];

test("Kriterium 10: ohne Platzhalter, mit leerem Text, mit Fehler oder ohne Antwort in der Frist laeuft der Anruf ohne hermes/labels, und der naechste Abruf fragt im Sperrfenster nicht erneut", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitBeschriftungsServer([], async (umgebung) => {
    const { modell, werkzeug } = umgebung;
    for (const { art, sprache, wie } of UNBRAUCHBARE_ANTWORTEN) {
      modell.antworteMit(art);
      const vorher = modell.anfragen();
      const { ergebnis, callId } = await angelegterAnruf(umgebung, sprache);
      assert.ok(ohneBeschriftungen(ergebnis), `${wie}: place_call liefert kein hermes/labels`);
      const nachFehlschlag = modell.anfragen();
      assert.ok(nachFehlschlag > vorher, `${wie}: das Uebersetzungsmodell wird fuer ${sprache} gefragt`);
      const status = await werkzeug("get_call_status", { call_id: callId, language: sprache });
      assert.ok(ohneBeschriftungen(status), `${wie}: nichts gespeichert, get_call_status liefert kein hermes/labels`);
      assert.equal(modell.anfragen(), nachFehlschlag, `${wie}: im Sperrfenster keine weitere Anfrage fuer ${sprache}`);
      await anrufBeenden(t, umgebung.lage.srv, callId);
    }
  });
});

test("Kriterium 11: ein abgelehnter place_call und der Abruf eines fremden oder unbekannten Anrufs fragen das Uebersetzungsmodell nie, der eigene Anruf schon", async () => {
  const fremd = beendeterAnruf({ id: "call_fremd_es", tenantId: MANDANT_OHNE_FREIGABE.id, language: "es" });
  const eigen = beendeterAnruf({ id: "call_eigen_el", language: "el" });
  await mitBeschriftungsServer([fremd, eigen], async ({ lage, modell, werkzeug, werkzeugFuer }) => {
    const anzahl = async () => (await gespeicherteAnrufe(lage.srv)).length;
    const angelegt = await anzahl();

    await setzeAnrufpause(lage.srv, true);
    const pausiert = await placeCall(werkzeug, "ja");
    assert.equal(pausiert.isError, true, `die Anrufpause lehnt ab: ${JSON.stringify(pausiert)}`);
    await setzeAnrufpause(lage.srv, false);

    const ohneFreigabe = await placeCall(werkzeugFuer(MANDANT_OHNE_FREIGABE.sub), "ko");
    assert.equal(ohneFreigabe.isError, true, `ohne Freigabe lehnt das Gate ab: ${JSON.stringify(ohneFreigabe)}`);
    assert.equal(await anzahl(), angelegt, "kein Anruf angelegt");

    await werkzeug("get_call_status", { call_id: fremd.id, language: "es" });
    await werkzeug("get_call_result", { call_id: fremd.id, language: "es" });
    await werkzeug("get_call_status", { call_id: "call_gibt_es_nicht", language: "en" });
    assert.equal(modell.anfragen(), 0, "abgelehnte Anrufe und fremde oder unbekannte Anrufe fragen das Uebersetzungsmodell nie");

    pruefeBeschriftungen(await werkzeug("get_call_status", { call_id: eigen.id, language: "el" }), modell, "get_call_status des eigenen Anrufs in el");
    assert.equal(modell.anfragen(), 1, "der eigene Anruf in el fragt das Uebersetzungsmodell genau einmal");
  });
});

const UNGUELTIGE_FORMEN = [
  { art: ANTWORT.NUR_LEERZEICHEN, sprache: "sv", wie: "ein Wert besteht nur aus Leerzeichen" },
  { art: ANTWORT.ZU_LANG, sprache: "da", wie: "ein Wert ist laenger als die Hoechstlaenge" },
  { art: ANTWORT.KEIN_STRING, sprache: "fi", wie: "ein Wert ist kein Text" },
  { art: ANTWORT.KEIN_OBJEKT, sprache: "pl", wie: "die Antwort ist kein Objekt" },
  { art: ANTWORT.LANGER_PLATZHALTER_FEHLT, sprache: "cs", wie: "der Platzhalter {name} fehlt" },
  { art: ANTWORT.LANGER_PLATZHALTER_UMBENANNT, sprache: "tr", wie: "der Platzhalter {name} ist umbenannt" },
  { art: ANTWORT.PLATZHALTER_DAZU, sprache: "hu", wie: "ein Platzhalter ist dazugekommen" },
];

test("Kriterium 10: jede unbrauchbare Form der Antwort wird verworfen, nichts gespeichert, und im Sperrfenster wird nicht erneut gefragt", async () => {
  const anrufe = UNGUELTIGE_FORMEN.map(({ sprache }) => beendeterAnruf({ id: `call_ungueltig_${sprache}`, language: sprache }));
  await mitBeschriftungsServer(anrufe, async ({ modell, werkzeug }) => {
    for (const [stelle, { art, wie }] of UNGUELTIGE_FORMEN.entries()) {
      modell.antworteMit(art);
      const vorher = modell.anfragen();
      const status = await werkzeug("get_call_status", { call_id: anrufe[stelle].id, language: anrufe[stelle].language });
      assert.notEqual(status.isError, true, `${wie}: ${JSON.stringify(status)}`);
      assert.ok(ohneBeschriftungen(status), `${wie}: die Antwort wird verworfen, kein hermes/labels`);
      assert.equal(modell.anfragen(), vorher + 1, `${wie}: das Uebersetzungsmodell wird genau einmal gefragt`);
      modell.antworteMit(ANTWORT.GUELTIG);
      assert.ok(ohneBeschriftungen(await werkzeug("get_call_status", { call_id: anrufe[stelle].id, language: anrufe[stelle].language })), `${wie}: nichts gespeichert`);
      assert.equal(modell.anfragen(), vorher + 1, `${wie}: im Sperrfenster keine weitere Anfrage`);
    }
  });
});

test("Kriterium 10: das Sperrfenster gilt bis zu seinem letzten Augenblick, mit seinem Ablauf fragt der naechste Abruf genau einmal", async () => {
  const anruf = beendeterAnruf({ id: "call_sperrfenster_ro", language: "ro" });
  const sperrfensterMs = config.llm.texteSperrfensterMs;
  await mitBeschriftungsServer([anruf], async ({ lage, modell, werkzeug }) => {
    const status = () => werkzeug("get_call_status", { call_id: anruf.id, language: "ro" });
    await lage.srv.uhr.anhalten();
    modell.antworteMit(ANTWORT.FEHLER);
    assert.ok(ohneBeschriftungen(await status()), "nach dem Fehler kein hermes/labels");
    assert.equal(modell.anfragen(), 1, "das Uebersetzungsmodell wird einmal gefragt");

    modell.antworteMit(ANTWORT.GUELTIG);
    await lage.srv.uhr.vorstellen(sperrfensterMs - 1);
    assert.ok(ohneBeschriftungen(await status()), "eine Millisekunde vor Ablauf des Sperrfensters kein hermes/labels");
    assert.equal(modell.anfragen(), 1, "eine Millisekunde vor Ablauf des Sperrfensters keine weitere Anfrage");

    await lage.srv.uhr.vorstellen(1);
    pruefeBeschriftungen(await status(), modell, "Abruf mit Ablauf des Sperrfensters");
    assert.equal(modell.anfragen(), 2, "mit Ablauf des Sperrfensters wird genau einmal gefragt");
  });
});

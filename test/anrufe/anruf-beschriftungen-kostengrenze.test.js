import assert from "node:assert/strict";
import { test } from "node:test";

import { pruefeUebersetzung } from "../../src/anrufe/eingang.ts";
import { config } from "../../src/config.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import {
  DEPLOY_TOKEN,
  MANDANT_OHNE_FREIGABE,
  beendeterAnruf,
  mitBeschriftungsServer,
  ohneBeschriftungen,
  pruefeBeschriftungen,
} from "../helpers/beschriftungen-server.js";
import { ANTWORT } from "../helpers/uebersetzungsmodell-attrappe.js";

const ABRUFE_KURZ_NACH_DEM_FEHLSCHLAG = 5;
const SPERRFENSTER_SICHER_VORBEI_MS = 30 * 60 * 1000;
const HTTP_OK = 200;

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

const BESTAND = ["Calling", "Hermes is calling {name}.", "{n} calls"];
const BRAUCHBAR = { Calling: "Llamando", "Hermes is calling {name}.": "Hermes llama a {name}.", "{n} calls": "{n} llamadas" };

const ANTWORTEN = [
  { wie: "alle Texte sind da, die Platzhalter unverändert", antwort: BRAUCHBAR, texte: BRAUCHBAR },
  { wie: "ein Text hat genau 200 Zeichen", antwort: { ...BRAUCHBAR, Calling: "x".repeat(200) }, texte: { ...BRAUCHBAR, Calling: "x".repeat(200) } },
  { wie: "ein Text hat 201 Zeichen", antwort: { ...BRAUCHBAR, Calling: "x".repeat(201) }, texte: null },
  { wie: "ein Text fehlt", antwort: { ...BRAUCHBAR, Calling: undefined }, texte: null },
  { wie: "ein Text ist leer", antwort: { ...BRAUCHBAR, Calling: "" }, texte: null },
  { wie: "ein Text besteht nur aus Leerzeichen", antwort: { ...BRAUCHBAR, Calling: "   " }, texte: null },
  { wie: "statt eines Texts steht eine Zahl", antwort: { ...BRAUCHBAR, Calling: 3 }, texte: null },
  { wie: "die Antwort ist ein Text statt eines Objekts", antwort: "Llamando", texte: null },
  { wie: "die Antwort ist null", antwort: null, texte: null },
  { wie: "der Platzhalter {n} fehlt", antwort: { ...BRAUCHBAR, "{n} calls": "llamadas" }, texte: null },
  { wie: "der Platzhalter {name} fehlt", antwort: { ...BRAUCHBAR, "Hermes is calling {name}.": "Hermes llama." }, texte: null },
  { wie: "der Platzhalter {name} ist umbenannt", antwort: { ...BRAUCHBAR, "Hermes is calling {name}.": "Hermes llama a {nombre}." }, texte: null },
  { wie: "ein Platzhalter ist dazugekommen", antwort: { ...BRAUCHBAR, Calling: "Llamando {n}" }, texte: null },
];

for (const { wie, antwort, texte } of ANTWORTEN)
  test(`Übersetzte Beschriftungen werden ${texte ? "übernommen" : "verworfen"}: ${wie}`, () => {
    assert.deepEqual(pruefeUebersetzung(BESTAND, antwort), texte);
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

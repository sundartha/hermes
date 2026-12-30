import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { labelNamen, messungenVon, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import { zaehlerWirft } from "../gemeinsam/messung-wirft.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { exportNachJetzt, messwerteUmgebung } from "../gemeinsam/wartezeit-export.js";
import { alleUhrenAnhalten } from "../helpers/test-uhr.js";
import { neueAnrufNummer, starteAnruf } from "./el-bein-attrappe.js";
import { FERTIG, ZUSAMMENFASSUNG, letzteZeile, meldeLeitungAufgelegt, werkzeug } from "./gespraech-nach-auflegen.js";
import { calleeVon, elVon } from "./leitung-nachfrage-attrappe.js";
import { ERSTER_ABRUF_NACH_MS, bewertungBegonnen, erwarteErgebnisAusGanzemGespraech, starteWelt, verbunden } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const ANTWORTZEIT_MS = 300;
const MIT_BRIEFING = { PRECALL_BRIEFING_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true" };

let empfaenger;
let welt;

const holeDeutscheKartentexte = ({ srv }) => werkzeug(srv, "list_calls", { language: "de" });

before(async () => {
  empfaenger = await startEmpfaenger();
  welt = await starteWelt({ env: { ...messwerteUmgebung(empfaenger), ...MIT_BRIEFING } });
  await holeDeutscheKartentexte(welt);
  await alleUhrenAnhalten(welt.srv);
}, START);

after(async () => {
  await welt?.stop();
  await empfaenger?.stop();
});

async function modellaufrufe(t) {
  const punkte = zaehlerPunkte([await exportNachJetzt(t, empfaenger)]).filter(({ anbieter }) => anbieter === "anthropic");
  return Object.fromEntries(punkte.map(({ vorgang, ergebnis, wert }) => [`${vorgang} ${ergebnis}`, wert]));
}

async function neueModellaufrufe(t, vorher) {
  const jetzt = Object.entries(await modellaufrufe(t));
  return Object.fromEntries(jetzt.map(([reihe, wert]) => [reihe, wert - (vorher[reihe] ?? 0)]).filter(([, wert]) => wert !== 0));
}

async function nacheinanderAufgelegt({ srv, signer, jetztMs }, callId) {
  await verbunden({ srv, jetztMs }, callId);
  for (const leitung of [calleeVon(callId), elVon(callId)])
    assert.equal(await meldeLeitungAufgelegt(srv, { callId, leitung, signer, jetztMs }), 200, `Antwort auf das Ende von ${leitung}`);
}

async function zusammengefasst(t, eigene, id) {
  eigene.anbieter.gespraechIst(id, FERTIG);
  await nacheinanderAufgelegt(eigene, id);
  await eigene.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, eigene, { callId: id });
}

test("Braucht das Modell 300 ms für die Zusammenfassung eines Gesprächs, meldet Hermes einen gelungenen Aufruf bei Anthropic mit mindestens 300 ms, ohne Gespräch und Anruf", GRENZE, async (t) => {
  const id = "call_modell_zusammenfassung";
  const vorher = await modellaufrufe(t);
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.halteFest(id);
  await nacheinanderAufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await bewertungBegonnen(t, welt, { callId: id, aufrufe: 1 });

  await welt.srv.uhr.messuhrVorstellen(ANTWORTZEIT_MS);
  await welt.vergehen(ANTWORTZEIT_MS);
  welt.modell.antworteWieder(id);
  welt.modell.gibFrei();
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });

  assert.deepEqual(await neueModellaufrufe(t, vorher), { "zusammenfassung ok": 1 });
  const danach = [await exportNachJetzt(t, empfaenger)];
  const { dauern, dauerMs } = messungenVon(danach, { anbieter: "anthropic", vorgang: "zusammenfassung" });
  assert.equal(dauern, 1, "gemeldete Dauern");
  assert.ok(dauerMs >= ANTWORTZEIT_MS, `gemeldete Dauer in ms: ${dauerMs}, mindestens erwartet: ${ANTWORTZEIT_MS}`);
  assert.deepEqual(labelNamen(danach), { aufrufe: ["anbieter", "ergebnis", "vorgang"], dauer: ["anbieter", "vorgang"] });
  const roh = JSON.stringify(empfaenger.exporte);
  assert.deepEqual([id, letzteZeile(id), ZUSAMMENFASSUNG].filter((text) => roh.includes(text)), [], "Texte, die im Export stehen");
});

test("Fragt ein Kunde ein deutsches Ergebnis auf Englisch ab, zählt der Modellaufruf als Übersetzung", GRENZE, async (t) => {
  const id = "call_modell_uebersetzung";
  await zusammengefasst(t, welt, id);
  const vorher = await modellaufrufe(t);

  const ergebnis = await werkzeug(welt.srv, "get_call_result", { call_id: id, language: "en" });

  assert.equal(ergebnis.result_summary, `übersetzt: ${ZUSAMMENFASSUNG}`, "Vorbedingung: das Modell hat das Ergebnis übersetzt");
  assert.deepEqual(await neueModellaufrufe(t, vorher), { "uebersetzung ok": 1 });
});

test("Fragt ein Kunde den Stand auf Portugiesisch ab, zählt der Modellaufruf für die festen Texte als Oberflächentexte", GRENZE, async (t) => {
  const vorher = await modellaufrufe(t);

  const { permissions } = await werkzeug(welt.srv, "get_agent_status", { language: "pt" });

  assert.match(permissions, /^übersetzt: /, "Vorbedingung: das Modell hat den festen Text übersetzt");
  assert.deepEqual(await neueModellaufrufe(t, vorher), { "oberflaechentexte ok": 1 });
});

test("Bereitet das Modell vor dem Wählen den Hintergrund eines Anrufs vor, zählt der Aufruf als Briefing", GRENZE, async (t) => {
  const vorher = await modellaufrufe(t);

  const { status, koerper } = await starteAnruf(welt.srv, neueAnrufNummer(0), { language: "de" });

  assert.equal(status, 200, JSON.stringify(koerper));
  assert.deepEqual(await neueModellaufrufe(t, vorher), { "briefing ok": 1 });
});

test("Scheitert das Messen des Modellaufrufs, bekommt der Kunde trotzdem seine Zusammenfassung und genau eine Meldung", START, async (t) => {
  const messung = zaehlerWirft("hermes.anbieter.aufrufe", { vorgang: "zusammenfassung" });
  const eigenerEmpfaenger = await startEmpfaenger();
  t.after(() => eigenerEmpfaenger.stop());
  const eigene = await starteWelt({ env: { ...messwerteUmgebung(eigenerEmpfaenger), ...messung.umgebung } });
  t.after(() => eigene.stop());

  await zusammengefasst(t, eigene, "call_modell_messung_wirft");

  assert.equal(messung.gescheitert(eigene.srv), 1, "Vorbedingung: das Messen dieses Modellaufrufs ist einmal gescheitert");
});

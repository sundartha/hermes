import assert from "node:assert/strict";
import { test } from "node:test";

import { zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import { histogrammWirft } from "../gemeinsam/messung-wirft.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { exportNachJetzt, messwerteUmgebung } from "../gemeinsam/wartezeit-export.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { EIGENE_KENNUNG, NEUER_WEG, starteHermes } from "./elevenlabs-waehlt-hermes.js";

const GRENZE = { timeout: 120_000 };
const ZIEL = "+4915112997433";
const GESPRAECH = "conv_1";

async function starteGemessen(t, { env, ...angaben } = {}) {
  const empfaenger = await startEmpfaenger();
  t.after(() => empfaenger.stop());
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, ...messwerteUmgebung(empfaenger), ...env }, ...angaben });
  return { ...hermes, letzterExport: () => exportNachJetzt(t, empfaenger) };
}

const elevenLabsAufrufe = (export_) => {
  const punkte = zaehlerPunkte([export_]).filter(({ anbieter }) => anbieter === "elevenlabs");
  return Object.fromEntries(punkte.map(({ vorgang, ergebnis, wert }) => [`${vorgang} ${ergebnis}`, wert]));
};

test("Startet ein Kunde einen Anruf, sieht der Betreiber bei ElevenLabs eine Abfrage der Absendernummer und einen Anrufauftrag, ohne Kennung und Nummer", GRENZE, async (t) => {
  const { srv, letzterExport } = await starteGemessen(t);

  const { status, koerper } = await starteAnruf(srv, ZIEL);

  assert.equal(status, 200, JSON.stringify(koerper));
  const export_ = await letzterExport();
  assert.partialDeepStrictEqual(elevenLabsAufrufe(export_), { "nummer-abfragen ok": 1, "anruf-beauftragen ok": 1 });
  const roh = JSON.stringify(export_);
  assert.deepEqual([EIGENE_KENNUNG, GESPRAECH, ZIEL, koerper.callId].filter((kennung) => roh.includes(kennung)), [], "Kennungen, die im Export stehen");
});

const GESCHEITERTE_AUFTRAEGE = [
  { fall: "Lehnt ElevenLabs den Anrufauftrag mit 200 und success false ab", koerper: { success: false, message: "Call rejected", conversation_id: null, sip_call_id: null }, kunde: { status: 502, fehler: "provider_rejected" } },
  { fall: "Nennt ElevenLabs auf den Anrufauftrag mit 200 keine Gesprächskennung", koerper: { success: true, message: "Success", conversation_id: null, sip_call_id: null }, kunde: { status: 500, fehler: "call_start_failed" } },
];

for (const { fall, koerper: antwort, kunde } of GESCHEITERTE_AUFTRAEGE)
  test(`${fall}, zählt er als Fehler und nicht als gelungen`, GRENZE, async (t) => {
    const { srv, letzterExport } = await starteGemessen(t, { startantwort: async () => ({ status: 200, koerper: antwort }) });

    const { status, koerper } = await starteAnruf(srv, ZIEL);

    assert.deepEqual({ status, fehler: koerper.error }, kunde, "was der Kunde bekommt");
    const auftraege = Object.entries(elevenLabsAufrufe(await letzterExport())).filter(([reihe]) => reihe.startsWith("anruf-beauftragen"));
    assert.deepEqual(auftraege, [["anruf-beauftragen fehler", 1]]);
  });

test("Scheitert das Messen der Aufrufe bei ElevenLabs, kommt der Anruf des Kunden trotzdem zustande", GRENZE, async (t) => {
  const messung = histogrammWirft("hermes.anbieter.dauer", { anbieter: "elevenlabs" });
  const { srv, anbieter, letzterExport } = await starteGemessen(t, { env: messung.umgebung });

  const { status, koerper } = await starteAnruf(srv, ZIEL);

  assert.equal(status, 200, JSON.stringify(koerper));
  assert.equal(anbieter.elevenLabsAuftraege().length, 1, "Aufträge an ElevenLabs");
  await letzterExport();
  assert.ok(messung.gescheitert(srv) >= 2, `Vorbedingung: das Messen von Nummernabfrage und Anrufauftrag ist gescheitert, gescheiterte Messungen: ${messung.gescheitert(srv)}`);
});

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { mandantenTokenFuer } from "../gemeinsam/mandanten-token.js";
import { histogrammWirft } from "../gemeinsam/messung-wirft.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { exportNachJetzt, messwerteUmgebung } from "../gemeinsam/wartezeit-export.js";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { ALLE_PLAETZE_BELEGEN_SQL, alleLeitungenFrei, AUFTRAG_SCHON_ERTEILT_SQL, AUFTRAG_WIEDER_OFFEN_SQL, EIGENE_KENNUNG, JE_AUFTRAG_EINE_EIGENE, NEUER_WEG, starteHermes, WERKZEUG_GEHEIMNIS } from "./elevenlabs-waehlt-hermes.js";

const GRENZE = { timeout: 120_000 };
const ZIEL_DER_SUCHE = "+4915112997436";
const GESUCHTES_GESPRAECH = "conv_gesucht";

async function starteGemessen(t, { env, ...angaben } = {}) {
  const empfaenger = await startEmpfaenger();
  t.after(() => empfaenger.stop());
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, ...messwerteUmgebung(empfaenger), ...env }, gespraechskennung: JE_AUFTRAG_EINE_EIGENE, ...angaben });
  return { ...hermes, empfaenger };
}

const elevenLabsAufrufe = (export_) => {
  const punkte = zaehlerPunkte([export_]).filter(({ anbieter }) => anbieter === "elevenlabs");
  return Object.fromEntries(punkte.map(({ vorgang, ergebnis, wert }) => [`${vorgang} ${ergebnis}`, wert]));
};

const naechsteAuftragsantworten = [];
const { srv, anbieter, empfaenger } = await starteGemessen(dateiKontext(), {
  startantwort: async () => naechsteAuftragsantworten.shift(),
  gespraeche: { [GESUCHTES_GESPRAECH]: { callee: ZIEL_DER_SUCHE, tenant_token: mandantenTokenFuer({ geheimnis: WERKZEUG_GEHEIMNIS, mandant: BOOTSTRAP_TENANT_ID }) } },
});

beforeEach(() => alleLeitungenFrei(srv));

const gespeichert = async (callId) => (await srv.leseSpeicher()).calls.find(({ id }) => id === callId);

function neueAufrufeSeit(vorher, danach) {
  const bisher = elevenLabsAufrufe(vorher);
  const zuwachs = Object.entries(elevenLabsAufrufe(danach)).map(([reihe, anzahl]) => [reihe, anzahl - (bisher[reihe] ?? 0)]);
  return Object.fromEntries(zuwachs.filter(([, anzahl]) => anzahl > 0));
}

test("Startet ein Kunde einen Anruf, sieht der Betreiber bei ElevenLabs eine Abfrage der Absendernummer und einen Anrufauftrag, ohne Kennung und Nummer", GRENZE, async (t) => {
  const ziel = "+4915112997433";
  const vorher = await exportNachJetzt(t, empfaenger);

  const { status, koerper } = await starteAnruf(srv, ziel);

  assert.equal(status, 200, JSON.stringify(koerper));
  const export_ = await exportNachJetzt(t, empfaenger);
  assert.partialDeepStrictEqual(neueAufrufeSeit(vorher, export_), { "nummer-abfragen ok": 1, "anruf-beauftragen ok": 1 });
  const roh = JSON.stringify(export_);
  const { elevenlabsConversationId: gespraech } = await gespeichert(koerper.callId);
  assert.deepEqual([EIGENE_KENNUNG, gespraech, ziel, koerper.callId].filter((kennung) => roh.includes(kennung)), [], "Kennungen, die im Export stehen");
});

const GESCHEITERTE_AUFTRAEGE = [
  { ziel: "+4915112997434", fall: "Lehnt ElevenLabs den Anrufauftrag mit 200 und success false ab", koerper: { success: false, message: "Call rejected", conversation_id: null, sip_call_id: null }, kunde: { status: 502, fehler: "provider_rejected" } },
  { ziel: "+4915112997435", fall: "Nennt ElevenLabs auf den Anrufauftrag mit 200 keine Gesprächskennung", koerper: { success: true, message: "Success", conversation_id: null, sip_call_id: null }, kunde: { status: 500, fehler: "call_start_failed" } },
];

for (const { ziel, fall, koerper: antwort, kunde } of GESCHEITERTE_AUFTRAEGE)
  test(`${fall}, zählt er als Fehler und nicht als gelungen`, GRENZE, async (t) => {
    const vorher = await exportNachJetzt(t, empfaenger);
    naechsteAuftragsantworten.push({ status: 200, koerper: antwort });

    const { status, koerper } = await starteAnruf(srv, ziel);

    assert.deepEqual({ status, fehler: koerper.error }, kunde, "was der Kunde bekommt");
    const auftraege = Object.entries(neueAufrufeSeit(vorher, await exportNachJetzt(t, empfaenger))).filter(([reihe]) => reihe.startsWith("anruf-beauftragen"));
    assert.deepEqual(auftraege, [["anruf-beauftragen fehler", 1]]);
  });

test("Sucht Hermes zu einem schon erteilten Auftrag das Gespräch bei ElevenLabs, sieht der Betreiber genau eine Suche unter dem Namen gespraeche-auflisten", GRENZE, async (t) => {
  const vorher = await exportNachJetzt(t, empfaenger);
  t.after(async () => {
    for (const anweisung of AUFTRAG_WIEDER_OFFEN_SQL) await srv.sql(anweisung);
  });
  for (const anweisung of AUFTRAG_SCHON_ERTEILT_SQL) await srv.sql(anweisung);
  await srv.sql(ALLE_PLAETZE_BELEGEN_SQL);

  const { status, koerper } = await starteAnruf(srv, ZIEL_DER_SUCHE);

  assert.equal(status, 200, JSON.stringify(koerper));
  const uebernommen = async () => (await gespeichert(koerper.callId)).elevenlabsConversationId === GESUCHTES_GESPRAECH;
  await srv.warteBis(t, uebernommen, [anbieter.ereignisse]);
  assert.partialDeepStrictEqual(neueAufrufeSeit(vorher, await exportNachJetzt(t, empfaenger)), { "gespraeche-auflisten ok": 1 });
});

test("Scheitert das Messen der Aufrufe bei ElevenLabs, kommt der Anruf des Kunden trotzdem zustande", GRENZE, async (t) => {
  const messung = histogrammWirft("hermes.anbieter.dauer", { anbieter: "elevenlabs" });
  const mitWerfenderMessung = await starteGemessen(t, { env: messung.umgebung });

  const { status, koerper } = await starteAnruf(mitWerfenderMessung.srv, "+4915112997437");

  assert.equal(status, 200, JSON.stringify(koerper));
  assert.equal(mitWerfenderMessung.anbieter.elevenLabsAuftraege().length, 1, "Aufträge an ElevenLabs");
  await exportNachJetzt(t, mitWerfenderMessung.empfaenger);
  assert.ok(messung.gescheitert(mitWerfenderMessung.srv) >= 2, `Vorbedingung: das Messen von Nummernabfrage und Anrufauftrag ist gescheitert, gescheiterte Messungen: ${messung.gescheitert(mitWerfenderMessung.srv)}`);
});

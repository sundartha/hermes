import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { gespraechGemeldet, sendeMeldung, signaturkopf } from "../anrufe/elevenlabs-meldung-senden.js";
import { FERTIG, folgenVon, meldeRueckfall } from "../anrufe/gespraech-nach-auflegen.js";
import { MINUTE_MS } from "../anrufe/transkript-lauf-hilfen.js";
import {
  LETZTER_ABRUF_NACH_MS, SEKUNDE_MS,
  aufgelegt, eingehend, endstatus, ergebnisVon, legeAuf, starteWelt, verbunden,
} from "../anrufe/welt-nach-auflegen.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { ELEVENLABS_MELDUNGEN_GEHEIMNIS, OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { exporteAbJetzt, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { ersterKostenstand } from "./fehlende-kosten.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const LOESCHEN_FAELLIG_NACH_MS = 3 * MINUTE_MS;

const BETRAG_SQL = "SELECT elevenlabs_mikro_usd::float8 AS betrag FROM anruf_kosten_gesamt WHERE call_id = $1";
const NICHT_ANGENOMMEN_SQL = "UPDATE call SET answered_at = NULL, bridged_at = NULL WHERE id = $1";

const mitMetadaten = (metadaten) => (callId) => {
  const { status, rumpf } = FERTIG(callId);
  return { status, rumpf: { ...rumpf, metadata: { ...rumpf.metadata, ...metadaten } } };
};
const NICHT_LOESCHEN = mitMetadaten({ deletion_settings: { delete_transcript_and_pii: false } });
const OHNE_BETRAG = mitMetadaten({ cost_fiat: null });

let welt;
let empfaenger;

before(async () => {
  empfaenger = await startEmpfaenger();
  welt = await starteWelt({
    env: { ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS, METRIKEN_OTLP_URL: empfaenger.url, METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN, METRIKEN_INTERVALL_MS: "50" },
  });
  await welt.srv.hintergrund.anhalten();
}, START);

after(async () => {
  await welt?.stop();
  await empfaenger?.stop();
}, START);

async function mitFehlersatzBeendet(id) {
  await eingehend(welt, id);
  assert.equal(await meldeRueckfall(welt.srv, { callId: id, signer: welt.signer, jetztMs: welt.jetztMs }), 200, "Hermes spricht den Fehlersatz");
  assert.equal(await endstatus(welt, id), 200, "der Anruf endet");
  await welt.srv.hintergrund.abwarten();
}

async function nichtAngenommen(id) {
  await verbunden(welt, id);
  await welt.srv.sql(NICHT_ANGENOMMEN_SQL, [id]);
  await legeAuf(welt, id);
  await welt.srv.hintergrund.abwarten();
}

async function wartezeitAbgelaufen(id) {
  await aufgelegt(welt, id);
  await welt.srv.hintergrund.abwarten();
  await welt.vergehen(LETZTER_ABRUF_NACH_MS);
  await welt.srv.hintergrund.starte("fristen");
  await welt.srv.hintergrund.abwarten();
}

async function melde(callId, antwort = FERTIG) {
  const rohtext = JSON.stringify(gespraechGemeldet(callId, antwort));
  const { status } = await sendeMeldung(welt.srv, rohtext, signaturkopf(rohtext, { jetztS: Math.floor(welt.jetztMs / SEKUNDE_MS) }));
  return status;
}

async function betragVon(callId) {
  const { rows: [{ betrag }] } = await welt.srv.sql(BETRAG_SQL, [callId]);
  return betrag;
}

async function kundeSieht(callId) {
  const { result_pending: kommtNoch, result_summary: zusammenfassung } = await ergebnisVon(welt, callId);
  const { meldungen, zeilen } = await folgenVon(welt.srv.sql, callId);
  return { kommtNoch, zusammenfassung, benachrichtigungen: meldungen.length, transkriptzeilen: zeilen, bewertungen: welt.modell.aufrufe(callId).length };
}

async function naechsterFaelligerMinutenlauf() {
  await welt.vergehen(LOESCHEN_FAELLIG_NACH_MS);
  await welt.srv.hintergrund.starte("anrufkosten");
  await welt.srv.hintergrund.abwarten();
}

async function gezaehltAlsFehlend(t) {
  const danachErfasste = exporteAbJetzt(empfaenger);
  return (await welt.srv.warteBis(t, () => ersterKostenstand(danachErfasste()), [empfaenger.ereignisse])).elevenlabs;
}

const OHNE_AUSWERTUNG = [
  { fall: "eines eingehenden Anrufs, bei dem Hermes nur den Fehlersatz sprach", kennung: "fehlersatz", beende: mitFehlersatzBeendet, benachrichtigungen: 0, abrufe: 0 },
  { fall: "eines ausgehenden Anrufs, den niemand angenommen hat", kennung: "nicht_angenommen", beende: nichtAngenommen, benachrichtigungen: 1, abrufe: 0 },
  { fall: "erst, nachdem Hermes die Auswertung aufgegeben hat", kennung: "aufgegeben", beende: wartezeitAbgelaufen, benachrichtigungen: 0, abrufe: 1 },
];

for (const { fall, kennung, beende, benachrichtigungen } of OHNE_AUSWERTUNG)
  test(`Meldet ElevenLabs das fertige Gespräch ${fall}, steht der gemeldete Betrag da, und der Kunde bekommt weder Ergebnis noch Benachrichtigung dazu`, GRENZE, async () => {
    const id = `call_nur_betrag_${kennung}`;
    const ohneAuswertung = { kommtNoch: false, zusammenfassung: null, benachrichtigungen, transkriptzeilen: 0, bewertungen: 0 };
    await beende(id);
    assert.deepEqual(await kundeSieht(id), ohneAuswertung, "Vorbedingung: der Anruf ist beendet und erwartet keine Auswertung");

    assert.equal(await melde(id), 200);

    assert.deepEqual({ betrag: await betragVon(id), ...(await kundeSieht(id)) }, { betrag: 120_000, ...ohneAuswertung });
  });

for (const { fall, kennung, beende, abrufe } of OHNE_AUSWERTUNG)
  test(`Meldet ElevenLabs das fertige Gespräch ${fall}, und verlangt das Löschen, löscht der nächste fällige Minutenlauf es dort, ohne es nach der Meldung noch zu lesen`, GRENZE, async () => {
    const id = `call_wird_geloescht_${kennung}`;
    await beende(id);
    assert.equal(await melde(id), 200);

    await naechsterFaelligerMinutenlauf();

    assert.deepEqual({ geloescht: welt.anbieter.geloescht(id), abrufe: welt.anbieter.gefragt(id) }, { geloescht: 1, abrufe });
  });

test("Verlangt ElevenLabs zum Gespräch eines Anrufs mit Fehlersatz kein Löschen, steht der Betrag da, und das Gespräch bleibt dort liegen", GRENZE, async () => {
  const id = "call_bleibt_liegen";
  await mitFehlersatzBeendet(id);
  assert.equal(await melde(id, NICHT_LOESCHEN), 200);

  await naechsterFaelligerMinutenlauf();

  assert.deepEqual({ betrag: await betragVon(id), geloescht: welt.anbieter.geloescht(id) }, { betrag: 120_000, geloescht: 0 });
});

test("Kommt die Meldung zu einem Anruf mit Fehlersatz zweimal und nach dem Löschen noch einmal, bekommt sie jedes Mal 200, und es bleibt bei einem Betrag und einem Löschen", GRENZE, async () => {
  const id = "call_mehrfach_gemeldet";
  await mitFehlersatzBeendet(id);

  const antworten = [await melde(id), await melde(id)];
  await naechsterFaelligerMinutenlauf();
  antworten.push(await melde(id));
  await naechsterFaelligerMinutenlauf();

  assert.deepEqual(
    { antworten, betrag: await betragVon(id), geloescht: welt.anbieter.geloescht(id) },
    { antworten: [200, 200, 200], betrag: 120_000, geloescht: 1 },
  );
});

test("Lässt sich der Betrag eines Anrufs mit Fehlersatz nicht speichern, bekommt ElevenLabs 503, und die wiederholte Meldung holt ihn nach", GRENZE, async (t) => {
  const id = "call_betrag_gestoert";
  await mitFehlersatzBeendet(id);
  const ausfall = await stoereDatenbank(t, welt.srv.sql, { tabelle: "anruf_kosten", bei: "INSERT", wenn: `NEW.call_id = '${id}'` });
  assert.equal(await melde(id), 503);
  await ausfall.beheben();

  assert.equal(await melde(id), 200);

  assert.equal(await betragVon(id), 120_000);
});

test("Nennt ElevenLabs zum Gespräch eines Anrufs mit Fehlersatz keinen Betrag, gilt er auch nach zwei Meldungen genau einmal als fehlend, und das Gespräch bleibt dort liegen", GRENZE, async (t) => {
  const id = "call_kein_betrag";
  await mitFehlersatzBeendet(id);
  const vorher = await gezaehltAlsFehlend(t);

  const antworten = [await melde(id, OHNE_BETRAG), await melde(id, OHNE_BETRAG)];
  await naechsterFaelligerMinutenlauf();

  assert.deepEqual(
    { antworten, betrag: await betragVon(id), alsFehlendGezaehlt: (await gezaehltAlsFehlend(t)) - vorher, geloescht: welt.anbieter.geloescht(id) },
    { antworten: [200, 200], betrag: null, alsFehlendGezaehlt: 1, geloescht: 0 },
  );
});

test("Hat ElevenLabs den Betrag eines Anrufs mit Fehlersatz schon genannt und fehlt er in einer weiteren Meldung, gilt er nicht als fehlend und bleibt stehen", GRENZE, async (t) => {
  const id = "call_betrag_schon_da";
  await mitFehlersatzBeendet(id);
  const vorher = await gezaehltAlsFehlend(t);

  const antworten = [await melde(id), await melde(id, OHNE_BETRAG)];

  assert.deepEqual(
    { antworten, betrag: await betragVon(id), alsFehlendGezaehlt: (await gezaehltAlsFehlend(t)) - vorher },
    { antworten: [200, 200], betrag: 120_000, alsFehlendGezaehlt: 0 },
  );
});

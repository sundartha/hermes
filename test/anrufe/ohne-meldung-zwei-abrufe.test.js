import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ELEVENLABS_MELDUNGEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { gespraechKommtAn } from "./elevenlabs-meldung-senden.js";
import { EIGENE_NUMMER, NEUER_WEG, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { FERTIG, LAEUFT_NOCH, ZUSAMMENFASSUNG, werkzeug } from "./gespraech-nach-auflegen.js";
import { leitungsmeldung, NACH_GESPRAECH_AUFGELEGT, stelleMeldungZu } from "./telnyx-leitung-melden.js";
import { SEKUNDE_MS, aufgelegt, eingehend, eingehendAufgelegt, starteWelt, verbunden, warte } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const ZIEL = "+4915112997488";
const BETRAG_MIKRO_USD = 120_000;
const BETRAG_SQL = "SELECT elevenlabs_mikro_usd::float8 AS betrag FROM anruf_kosten_gesamt WHERE call_id = $1";
const BEGINN_SQL = "SELECT started_at FROM call WHERE id = $1";
const ENDE_NICHT_LESBAR_SQL = "UPDATE call SET ended_at = 'gestern' WHERE id = $1";
const MIT_GEHEIMNIS = { ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS };
const ENDET_OHNE_ABZUWARTEN = { SHUTDOWN_DRAIN_TIMEOUT_MS: "0" };
const RICHTUNGEN = [
  { richtung: "ausgehenden", kennung: "aus", lege: verbunden, legeUndBeende: aufgelegt },
  { richtung: "eingehenden", kennung: "ein", lege: eingehend, legeUndBeende: eingehendAufgelegt },
];

let welt;

async function starteOhneEigenenTakt(env = {}) {
  const neu = await starteWelt({ env: { ...MIT_GEHEIMNIS, ...env } });
  await neu.srv.hintergrund.anhalten();
  return neu;
}

before(async () => {
  welt = await starteOhneEigenenTakt();
}, START);

after(() => welt?.stop());

async function fristenLauf(srv) {
  await srv.hintergrund.starte("fristen");
  await srv.hintergrund.abwarten();
}

async function sekundenVergehen(eine, sekunden) {
  await eine.vergehen(sekunden * SEKUNDE_MS);
  await fristenLauf(eine.srv);
}

async function standVon({ srv, anbieter }, callId) {
  const { result_pending: stehtAus, result_summary: ergebnis } = await werkzeug(srv, "get_call_result", { call_id: callId });
  const { rows } = await srv.sql(BETRAG_SQL, [callId]);
  return { abrufe: anbieter.gefragt(callId), stehtAus, ergebnis, betrag: rows[0]?.betrag ?? null };
}

const wartet = (abrufe) => ({ abrufe, stehtAus: true, ergebnis: null, betrag: null });
const ergebnisDa = (abrufe) => ({ abrufe, stehtAus: false, ergebnis: ZUSAMMENFASSUNG, betrag: BETRAG_MIKRO_USD });
const keineAuswertung = (abrufe) => ({ abrufe, stehtAus: false, ergebnis: null, betrag: null });

for (const { richtung, kennung, lege, legeUndBeende } of RICHTUNGEN) {
  test(`Kommt zu einem ${richtung} Anruf keine Meldung, liest Hermes das fertige Gespräch 60 Sekunden nach dem Auflegen zum ersten Mal, und Ergebnis und Betrag stehen da`, GRENZE, async () => {
    const id = `call_ohne_meldung_${kennung}`;
    welt.anbieter.gespraechIst(id, FERTIG);
    await legeUndBeende(welt, id);

    await fristenLauf(welt.srv);
    await sekundenVergehen(welt, 59);
    assert.deepEqual(await standVon(welt, id), wartet(0), "59 Sekunden nach dem Auflegen");

    await sekundenVergehen(welt, 1);
    assert.deepEqual(await standVon(welt, id), ergebnisDa(1), "60 Sekunden nach dem Auflegen");
  });

  test(`Ist ElevenLabs mit einem ${richtung} Gespräch schon vor dem Auflegen fertig, steht das Ergebnis mit dem Ende des Anrufs da, ohne einen weiteren Abruf`, GRENZE, async () => {
    const id = await lege(welt, `call_vor_dem_auflegen_fertig_${kennung}`);
    welt.anbieter.gespraechIst(id, FERTIG);
    await setzeFrist(welt.srv.sql, { callId: id, art: "abfrage", um: new Date(welt.jetztMs).toISOString() });

    await fristenLauf(welt.srv);
    assert.deepEqual(await standVon(welt, id), ergebnisDa(1), "gleich nach dem Ende");

    await sekundenVergehen(welt, 600);
    assert.deepEqual(await standVon(welt, id), ergebnisDa(1), "nach dem Ende der Wartezeit");
  });
}

for (const { fall, name, antwort, ausgang } of [
  { fall: "ist es dann fertig, steht das Ergebnis da", name: "fertig", antwort: FERTIG, ausgang: ergebnisDa(2) },
  { fall: "ist es auch dann nicht fertig, ist keine Auswertung möglich", name: "nie_fertig", antwort: LAEUFT_NOCH, ausgang: keineAuswertung(2) },
])
  test(`Ist das Gespräch eines ausgehenden Anrufs nach 60 Sekunden nicht fertig, liest Hermes es erst 10 Minuten nach dem Auflegen wieder, und zum letzten Mal; ${fall}`, GRENZE, async () => {
    const id = `call_zweiter_abruf_${name}`;
    await aufgelegt(welt, id);

    await sekundenVergehen(welt, 60);
    assert.deepEqual(await standVon(welt, id), wartet(1), "60 Sekunden nach dem Auflegen");
    await sekundenVergehen(welt, 60);
    await sekundenVergehen(welt, 479);
    assert.deepEqual(await standVon(welt, id), wartet(1), "599 Sekunden nach dem Auflegen");

    welt.anbieter.gespraechIst(id, antwort);
    await sekundenVergehen(welt, 1);
    assert.deepEqual(await standVon(welt, id), ausgang, "600 Sekunden nach dem Auflegen");
    await sekundenVergehen(welt, 600);
    assert.deepEqual(await standVon(welt, id), ausgang, "20 Minuten nach dem Auflegen");
  });

for (const { fall, name, laeufeNachS, abrufe } of [
  { fall: "10 Sekunden nach dem Auflegen, steht das Ergebnis sofort da, und Hermes liest das Gespräch nie", name: "10_s", laeufeNachS: [10], abrufe: 0 },
  { fall: "5 Minuten nach dem Auflegen, steht das Ergebnis sofort da, und es bleibt bei dem einen Abruf nach 60 Sekunden", name: "5_min", laeufeNachS: [60, 240], abrufe: 1 },
])
  test(`Kommt die Meldung zu einem ausgehenden Anruf ${fall}`, GRENZE, async () => {
    const id = `call_meldung_nach_${name}`;
    await aufgelegt(welt, id);
    for (const sekunden of laeufeNachS) await sekundenVergehen(welt, sekunden);
    assert.deepEqual(await standVon(welt, id), wartet(abrufe), "kurz vor der Meldung");

    await gespraechKommtAn(welt, id);
    assert.deepEqual(await standVon(welt, id), ergebnisDa(abrufe), "gleich nach der Meldung");

    await sekundenVergehen(welt, 600);
    assert.deepEqual(await standVon(welt, id), ergebnisDa(abrufe), "nach dem Ende der Wartezeit");
  });

for (const { fall, name, antwort, ausgang } of [
  { fall: "ist das Gespräch fertig, steht das Ergebnis da", name: "fertig", antwort: FERTIG, ausgang: ergebnisDa(1) },
  { fall: "ist das Gespräch nicht fertig, ist keine Auswertung möglich, statt dass der Kunde ewig wartet", name: "nie_fertig", antwort: LAEUFT_NOCH, ausgang: keineAuswertung(1) },
])
  test(`Ist das gespeicherte Ende eines Anrufs nicht lesbar, liest Hermes das Gespräch nur einmal; ${fall}`, GRENZE, async () => {
    const id = await aufgelegt(welt, `call_ende_nicht_lesbar_${name}`);
    await welt.srv.sql(ENDE_NICHT_LESBAR_SQL, [id]);
    welt.anbieter.gespraechIst(id, antwort);

    await sekundenVergehen(welt, 60);
    assert.deepEqual(await standVon(welt, id), ausgang, "nach dem ersten Abruf");
    await sekundenVergehen(welt, 600);
    assert.deepEqual(await standVon(welt, id), ausgang, "10 Minuten später");
  });

test("Startet Hermes neu, während es das Gespräch gerade bei ElevenLabs liest, steht das Ergebnis eine Minute später trotzdem da", START, async (t) => {
  const eigene = await starteOhneEigenenTakt(ENDET_OHNE_ABZUWARTEN);
  t.after(() => eigene.stop());
  const id = "call_neustart_im_abruf";
  const antwort = Promise.withResolvers();
  t.after(() => antwort.resolve(FERTIG(id)));
  await aufgelegt(eigene, id);
  await sekundenVergehen(eigene, 59);
  assert.deepEqual(await standVon(eigene, id), wartet(0), "59 Sekunden nach dem Auflegen");
  eigene.anbieter.gespraechIst(id, () => antwort.promise);
  await eigene.vergehen(SEKUNDE_MS);
  Promise.allSettled([eigene.srv.hintergrund.starte("fristen")]);
  await warte(t, eigene, { worauf: `Hermes liest ${id} bei ElevenLabs`, bis: () => eigene.anbieter.gefragt(id) === 1 });

  eigene.srv = await eigene.srv.neustart();
  await eigene.srv.hintergrund.anhalten();
  eigene.anbieter.gespraechIst(id, FERTIG);
  await sekundenVergehen(eigene, 60);

  assert.deepEqual(await standVon(eigene, id), ergebnisDa(2));
});

const GESPRAECH_FERTIG = {
  status: "done",
  transcript: [
    { role: "agent", message: "Hallo, hier ist Hermes, der KI-Assistent von Jonas Beispiel." },
    { role: "user", message: "Dienstag um 14 Uhr passt gut." },
  ],
  metadata: { call_duration_secs: 1, error: null },
};

async function aufgelegtVorDerKennung(t) {
  const modell = await starteGelingendesZusammenfassungsModell(ZUSAMMENFASSUNG);
  t.after(() => modell.close());
  const elevenLabs = Promise.withResolvers();
  t.after(() => elevenLabs.resolve());
  const { srv, anbieter, signer } = await starteHermes(t, {
    env: { ...NEUER_WEG, ANTHROPIC_BASE_URL: modell.url },
    startantwort: () => elevenLabs.promise,
    fertigeGespraeche: { conv_1: GESPRAECH_FERTIG },
  });
  await uhrAnhalten(srv);
  await srv.hintergrund.anhalten();
  const start = starteAnruf(srv, ZIEL);
  await srv.warteBis(t, () => anbieter.elevenLabsAuftraege().length === 1, [anbieter.ereignisse]);
  const { id } = (await srv.leseSpeicher()).calls.find(({ to }) => to === ZIEL);
  const { rows: [{ started_at: beginn }] } = await srv.sql(BEGINN_SQL, [id]);
  const melde = async (typ, sekunden, ursache) => {
    const um = new Date(Date.parse(beginn) + sekunden * SEKUNDE_MS).toISOString();
    assert.equal(await stelleMeldungZu(srv, leitungsmeldung(signer, { typ, um, ursache, leitung: "leitung_1", von: EIGENE_NUMMER, an: ZIEL })), 200, typ);
  };
  await uhrVorstellen(srv, 3 * SEKUNDE_MS);
  await melde("call.answered", 2);
  await melde("call.hangup", 3, NACH_GESPRAECH_AUFGELEGT);
  return {
    id,
    sql: srv.sql,
    kennungKommt: async () => {
      elevenLabs.resolve();
      const { status } = await start;
      await fristenLauf(srv);
      return status;
    },
    vergehen: async (sekunden) => {
      await uhrVorstellen(srv, sekunden * SEKUNDE_MS);
      await fristenLauf(srv);
    },
    stand: async () => {
      const { result_pending: stehtAus, result_summary: ergebnis } = await werkzeug(srv, "get_call_result", { call_id: id });
      return { abrufe: anbieter.gespraechsabfragen("conv_1"), stehtAus, ergebnis };
    },
  };
}

test("Erfährt Hermes die Gesprächskennung erst 10 Sekunden nach dem Auflegen, liest es das Gespräch trotzdem erst 60 Sekunden nach dem Auflegen", START, async (t) => {
  const anruf = await aufgelegtVorDerKennung(t);
  await anruf.vergehen(10);

  await anruf.kennungKommt();
  assert.deepEqual(await anruf.stand(), { abrufe: 0, stehtAus: true, ergebnis: null }, "10 Sekunden nach dem Auflegen");
  await anruf.vergehen(49);
  assert.deepEqual(await anruf.stand(), { abrufe: 0, stehtAus: true, ergebnis: null }, "59 Sekunden nach dem Auflegen");
  await anruf.vergehen(1);
  assert.deepEqual(await anruf.stand(), { abrufe: 1, stehtAus: false, ergebnis: ZUSAMMENFASSUNG }, "60 Sekunden nach dem Auflegen");
});

test("Kann Hermes nach dem Auflegen den Abruf des Ergebnisses nicht einplanen, gilt der Anruf trotzdem als gestartet, und das Ergebnis kommt noch", START, async (t) => {
  const anruf = await aufgelegtVorDerKennung(t);
  await anruf.vergehen(10);
  const stoerung = await stoereDatenbank(t, anruf.sql, { tabelle: "anruf_frist", bei: "UPDATE", wenn: `NEW.call_id = '${anruf.id}' AND NEW.art = 'abfrage'`, hoechstens: 1 });

  const antwort = await anruf.kennungKommt();
  await stoerung.beheben();
  await anruf.vergehen(600);

  const { stehtAus, ergebnis } = await anruf.stand();
  assert.deepEqual({ antwort, stehtAus, ergebnis }, { antwort: 200, stehtAus: false, ergebnis: ZUSAMMENFASSUNG });
});

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { halteDatenbankAn } from "../gemeinsam/datenbank-stoerung.js";
import { ELEVENLABS_MELDUNGEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { gespraechGemeldet, sendeMeldung, signaturkopf, stelleMeldungZu } from "./elevenlabs-meldung-senden.js";
import { AUFGABE, FERTIG, folgenVon, letzteZeile } from "./gespraech-nach-auflegen.js";
import {
  DRITTER_VERSUCH_NACH_MS, ERSTER_ABRUF_NACH_MS, SEKUNDE_MS, ZWEITER_VERSUCH_NACH_MS,
  aufgelegt, bewertungBegonnen, bewertungGescheitert, erwarteErgebnisAusGanzemGespraech, erwarteNochOffen, wartetAufNaechstenAbruf, kostenzeilen, starteWelt, warte,
} from "./welt-nach-auflegen.js";
import { auflegenAnBeidenInstanzen, bisGemeldet, mitZweiInstanzen } from "./zwei-instanzen-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const ZWEI_SERVER = { timeout: 180_000 };
const KURZ_VOR_DEM_ERSTEN_ABRUF_MS = 59 * SEKUNDE_MS;
const MIT_GEHEIMNIS = { ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS };
const ANRUFE = Array.from({ length: 10 }, (_leer, nr) => `call_meldung_zwei_server_${nr}_ende`);
const KOSTENZEILEN_SQL = "SELECT count(*)::int AS anzahl FROM anruf_kosten WHERE call_id = $1";

let welt;

before(async () => {
  welt = await starteWelt({ env: MIT_GEHEIMNIS });
}, START);

after(() => welt?.stop());

const zustellung = (callId, jetztS) => {
  const rohtext = JSON.stringify(gespraechGemeldet(callId));
  return [rohtext, signaturkopf(rohtext, { jetztS })];
};
const jetztInDerWelt = () => Math.floor(welt.jetztMs / SEKUNDE_MS);
const meldeUndWarte = async (callId) => (await sendeMeldung(welt.srv, ...zustellung(callId, jetztInDerWelt()))).status;
const melde = async (callId) => (await stelleMeldungZu(welt.srv, ...zustellung(callId, jetztInDerWelt()))).status;

const wieOftBewertet = (aufrufe, callId) => aufrufe.map((aufruf) => aufruf.split(letzteZeile(callId)).length - 1);

test("Kommt die Meldung, während der Takt das Gespräch gerade bei ElevenLabs liest, bekommt sie 503; aus dem Abruf entsteht ein Ergebnis, und die wiederholte Meldung bekommt 200", GRENZE, async (t) => {
  const id = "call_takt_liest_gerade";
  const elevenLabs = Promise.withResolvers();
  welt.anbieter.gespraechIst(id, () => elevenLabs.promise);
  try {
    await aufgelegt(welt, id);
    await welt.vergehen(ERSTER_ABRUF_NACH_MS);
    await warte(t, welt, { worauf: `der Takt liest ${id} bei ElevenLabs`, bis: () => welt.anbieter.gefragt(id) > 0 });

    assert.equal(await melde(id), 503);
  } finally {
    elevenLabs.resolve(FERTIG(id));
  }

  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
  assert.equal(await meldeUndWarte(id), 200);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
  assert.equal(await kostenzeilen(welt.srv, id), 1);
});

test("Speichert Hermes gerade das gemeldete Gespräch, bekommt dieselbe Meldung ein zweites Mal 503, und der Takt liest nicht noch einmal; es entsteht genau ein Ergebnis", GRENZE, async (t) => {
  const id = "call_meldung_speichert_gerade";
  const zugleichBeendet = "call_zugleich_beendet";
  for (const callId of [id, zugleichBeendet]) await aufgelegt(welt, callId);
  await welt.vergehen(KURZ_VOR_DEM_ERSTEN_ABRUF_MS);
  const halt = await halteDatenbankAn(t, welt.srv, { tabelle: "anruf_kosten", bei: "INSERT", wenn: `NEW.call_id = '${id}'` });
  const erste = melde(id);
  await Promise.race([halt.erreicht(t), erste.then((status) => assert.fail(`Hermes antwortete mit ${status}, bevor das Gespräch gespeichert war`))]);

  assert.equal(await melde(id), 503);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS - KURZ_VOR_DEM_ERSTEN_ABRUF_MS);
  await wartetAufNaechstenAbruf(t, welt, zugleichBeendet);
  assert.deepEqual([welt.anbieter.gefragt(zugleichBeendet), welt.anbieter.gefragt(id)], [1, 0], "60 Sekunden nach dem Auflegen liest der Takt den anderen Anruf einmal und diesen nicht");

  await halt.beheben();
  assert.equal(await erste, 200);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
  assert.deepEqual(wieOftBewertet(welt.modell.aufrufe(id), id), [1], "jede Zeile steht einmal in der Bewertung");
  assert.equal(await kostenzeilen(welt.srv, id), 1);
});

test("Kommt die Meldung während des dritten und letzten Bewertungsversuchs noch einmal, bekommt sie 200, und das Ergebnis dieses Versuchs geht nicht verloren", GRENZE, async (t) => {
  const id = "call_meldung_im_dritten_versuch";
  welt.modell.stoere(id);
  await aufgelegt(welt, id);
  await wartetAufNaechstenAbruf(t, welt, id);
  assert.equal(await meldeUndWarte(id), 200);
  assert.equal(welt.modell.aufrufe(id).length, 1, "die Meldung löst die erste Bewertung aus");
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 1 });
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 2 });
  welt.modell.behebe(id);
  welt.modell.halteFest(id);
  await welt.vergehen(DRITTER_VERSUCH_NACH_MS);
  await bewertungBegonnen(t, welt, { callId: id, aufrufe: 3 });

  assert.equal(await melde(id), 200);
  await erwarteNochOffen(welt, id);

  welt.modell.antworteWieder(id);
  welt.modell.gibFrei();
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, modellaufrufe: 3 });
});

test("Bekommen zwei Server dieselben Meldungen zugleich, während beide Takte laufen, gibt es je Anruf eine Bewertung, einen Betrag und eine Benachrichtigung; die Wiederholung bekommt 200", ZWEI_SERVER, (t) =>
  mitZweiInstanzen(t, async (server) => {
    const { instanzen, sql, anbieter, modell } = server;
    const meldeAn = async (instanz, callId) => (await stelleMeldungZu(instanz, ...zustellung(callId))).status;
    const meldeAnBeide = (callId) => Promise.all(instanzen.map((instanz) => meldeAn(instanz, callId)));
    for (const callId of ANRUFE) assert.deepEqual(await meldeAnBeide(callId), [200, 200], `Vorbedingung: ${callId} ist noch unbekannt`);
    for (const callId of ANRUFE) anbieter.gespraechIst(callId, FERTIG);

    await auflegenAnBeidenInstanzen(server, ANRUFE);
    await server.vergehen(ERSTER_ABRUF_NACH_MS);
    const erste = (await Promise.all(ANRUFE.map(meldeAnBeide))).flat();
    assert.deepEqual(erste.filter((status) => status !== 200 && status !== 503), [], "Antworten außer 200 und 503");
    await bisGemeldet(server, ANRUFE);

    for (const callId of ANRUFE) {
      assert.deepEqual(await meldeAnBeide(callId), [200, 200], `${callId}: Antworten auf die Wiederholung`);
      const { meldungen, aufgaben, zeilen } = await folgenVon(sql, callId);
      const { rows: [{ anzahl: betraege }] } = await sql(KOSTENZEILEN_SQL, [callId]);
      assert.deepEqual(
        { bewertungen: wieOftBewertet(modell.aufrufe(callId), callId), meldungen: meldungen.length, aufgaben, zeilen, betraege },
        { bewertungen: [1], meldungen: 1, aufgaben: [AUFGABE], zeilen: 0, betraege: 1 },
        callId,
      );
    }
  }, [MIT_GEHEIMNIS, MIT_GEHEIMNIS]),
);

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ELEVENLABS_MELDUNGEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { messwerteUmgebung, wartezeitenBisJetzt } from "../gemeinsam/wartezeit-export.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { calleeAdresse, calleeVon, elVon, hebeAb, meldeAbgehoben, meldeAnAdresse, meldePfad, neueAnrufNummer, starteAnruf } from "./el-bein-attrappe.js";
import { gespraechKommtAn } from "./elevenlabs-meldung-senden.js";
import { FERTIG } from "./gespraech-nach-auflegen.js";
import { gewaehlt, legeAuf, neuGemessen, starteVorspannWelt } from "./vorspann-gemessen.js";
import { SEKUNDE_MS, erwarteErgebnisAusGanzemGespraech, legeAuf as beideLeitungenLegenAuf, starteWelt } from "./welt-nach-auflegen.js";

const ZEITGRENZE = { timeout: 120_000 };
const STRECKE = "abheben_bis_erstes_wort";
const GESPRAECH_BINDEN_SQL = "UPDATE call SET elevenlabs_conversation_id = $2 WHERE id = $1";
const AUFTRAG_UM_SQL = "SELECT started_at FROM call WHERE id = $1";

const meldeAdresse = (callId, leitung) => `https://agent.test${meldePfad(callId, leitung)}`;

let welt;

before(async () => {
  welt = await starteVorspannWelt();
}, ZEITGRENZE);

after(() => welt?.stop());

const gemessen = (t) => wartezeitenBisJetzt(t, welt.empfaenger, STRECKE);

async function abgehobenUndAnsageNach(t, callId, { sekunden, gemeldetUm }) {
  const { srv, telnyx } = welt;
  const wiedergabe = telnyx.halteZurueck((pfad) => pfad === `/v2/calls/${calleeVon(callId)}/actions/playback_start`);
  const abgehoben = meldeAbgehoben(welt, callId, { gemeldetUm });
  await srv.warteBis(t, () => wiedergabe.angekommen.length > 0, [telnyx.ereignisse]);
  await uhrVorstellen(srv, sekunden * 1_000);
  wiedergabe.gibFrei();
  assert.equal((await abgehoben).status, 200);
  await srv.hintergrund.abwarten();
}

test("Startet die Ansage 1 Sekunde nach dem Abheben und dauert 6 Sekunden, misst Hermes genau eine Wartezeit von 1 Sekunde, auch wenn Telnyx das Abheben doppelt meldet", ZEITGRENZE, async (t) => {
  const { srv, telnyx, signer } = welt;
  const vorher = await gemessen(t);
  const callId = await gewaehlt(welt, neueAnrufNummer(0));

  await abgehobenUndAnsageNach(t, callId, { sekunden: 1 });
  await uhrVorstellen(srv, 6_000);
  assert.equal((await hebeAb(srv, signer, callId)).status, 200);
  await meldeAnAdresse(welt, calleeAdresse(telnyx, callId), { typ: "call.playback.ended", leitung: calleeVon(callId), status: "completed" });
  await legeAuf(welt, callId, [calleeVon(callId), elVon(callId)]);

  assert.deepEqual(await neuGemessen(t, welt, { strecke: STRECKE, vorher }), { werte: 1, sekunden: 1 });
});

async function sekundenNachAuftrag(callId, sekunden) {
  const { rows } = await welt.srv.sql(AUFTRAG_UM_SQL, [callId]);
  const auftragMs = Number(new Date(rows[0].started_at));
  return new Date(auftragMs + sekunden * SEKUNDE_MS).toISOString();
}

for (const { fall, ziel, abgehobenNach, gemeldetNach, ansageNach, wartezeit } of [
  { fall: "Erfährt Hermes erst 3 Sekunden später vom Abheben und startet die Ansage 1 Sekunde danach, misst es 4 Sekunden", ziel: neueAnrufNummer(5), abgehobenNach: 5, gemeldetNach: 8, ansageNach: 1, wartezeit: 4 },
  { fall: "Geht die Uhr von Telnyx 10 Sekunden vor und startet die Ansage 1 Sekunde nach der Meldung, misst Hermes 1 Sekunde", ziel: neueAnrufNummer(6), abgehobenNach: 15, gemeldetNach: 5, ansageNach: 1, wartezeit: 1 },
])
  test(fall, ZEITGRENZE, async (t) => {
    const vorher = await gemessen(t);
    const callId = await gewaehlt(welt, ziel);

    const gemeldetUm = await sekundenNachAuftrag(callId, abgehobenNach);
    await uhrVorstellen(welt.srv, gemeldetNach * SEKUNDE_MS);
    await abgehobenUndAnsageNach(t, callId, { sekunden: ansageNach, gemeldetUm });
    await legeAuf(welt, callId, [calleeVon(callId), elVon(callId)]);

    assert.deepEqual(await neuGemessen(t, welt, { strecke: STRECKE, vorher }), { werte: 1, sekunden: wartezeit });
  });

async function niemandHebtAb(callId) {
  await legeAuf(welt, callId, [calleeVon(callId)]);
}

async function ansageAbgelehnt(callId) {
  welt.telnyx.lehneWiedergabeAb(callId);
  assert.equal((await hebeAb(welt.srv, welt.signer, callId)).status, 200);
  await legeAuf(welt, callId, [calleeVon(callId), elVon(callId)]);
}

for (const { fall, ohneAnsage, ziel, danach } of [
  { fall: "Hebt niemand ab", ohneAnsage: niemandHebtAb, ziel: neueAnrufNummer(1), danach: neueAnrufNummer(2) },
  { fall: "Lehnt Telnyx das Abspielen der Ansage ab", ohneAnsage: ansageAbgelehnt, ziel: neueAnrufNummer(3), danach: neueAnrufNummer(4) },
])
  test(`${fall}, misst Hermes keine Wartezeit bis zum ersten Wort; der nächste Anruf mit 2 Sekunden ist der einzige Wert`, ZEITGRENZE, async (t) => {
    const vorher = await gemessen(t);

    await ohneAnsage(await gewaehlt(welt, ziel));
    const naechster = await gewaehlt(welt, danach);
    await abgehobenUndAnsageNach(t, naechster, { sekunden: 2 });
    await legeAuf(welt, naechster, [calleeVon(naechster), elVon(naechster)]);

    assert.deepEqual(await neuGemessen(t, welt, { strecke: STRECKE, vorher }), { werte: 1, sekunden: 2 });
  });

function fertigMitZeiten(callId, beginnMs) {
  const { status, rumpf } = FERTIG(callId);
  const zeilen = rumpf.transcript.map((zeile, nr) => ({ ...zeile, time_in_call_secs: 5 + nr }));
  return { status, rumpf: { ...rumpf, transcript: zeilen, metadata: { ...rumpf.metadata, start_time_unix_secs: beginnMs / SEKUNDE_MS } } };
}

test("Ein Anruf vom Auftrag bis zum Ergebnis hat je Strecke genau eine Wartezeit, auch wenn ElevenLabs danach eigene Zeiten für das erste Wort nennt", ZEITGRENZE, async (t) => {
  const empfaenger = await startEmpfaenger();
  t.after(() => empfaenger.stop());
  const eigene = await starteWelt({ env: { ...messwerteUmgebung(empfaenger), ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS } });
  t.after(() => eigene.stop());

  const { status, koerper } = await starteAnruf(eigene.srv, neueAnrufNummer(0), { language: "de" });
  assert.equal(status, 200, JSON.stringify(koerper));
  const { callId } = koerper;
  const abgehobenMs = eigene.jetztMs;
  assert.equal((await hebeAb(eigene.srv, eigene.signer, callId)).status, 200);
  await eigene.srv.hintergrund.abwarten();
  await eigene.srv.sql(GESPRAECH_BINDEN_SQL, [callId, `conv_${callId}`]);
  await meldeAnAdresse(eigene, meldeAdresse(callId, calleeVon(callId)), { typ: "call.playback.ended", leitung: calleeVon(callId), status: "completed" });
  await meldeAnAdresse(eigene, meldeAdresse(callId, elVon(callId)), { typ: "call.answered", leitung: elVon(callId) });
  await eigene.srv.hintergrund.abwarten();
  await eigene.vergehen(60 * SEKUNDE_MS);
  await beideLeitungenLegenAuf(eigene, callId);
  await eigene.vergehen(4 * SEKUNDE_MS);
  await gespraechKommtAn(eigene, callId, () => fertigMitZeiten(callId, abgehobenMs));
  await erwarteErgebnisAusGanzemGespraech(t, eigene, { callId });

  const jeStrecke = {
    auftrag_bis_gewaehlt: await wartezeitenBisJetzt(t, empfaenger, "auftrag_bis_gewaehlt"),
    abheben_bis_erstes_wort: await wartezeitenBisJetzt(t, empfaenger, "abheben_bis_erstes_wort"),
    auflegen_bis_ergebnis: await wartezeitenBisJetzt(t, empfaenger, "auflegen_bis_ergebnis"),
  };
  assert.deepEqual(jeStrecke, {
    auftrag_bis_gewaehlt: { werte: 1, sekunden: 0 },
    abheben_bis_erstes_wort: { werte: 1, sekunden: 0 },
    auflegen_bis_ergebnis: { werte: 1, sekunden: 4 },
  });
});

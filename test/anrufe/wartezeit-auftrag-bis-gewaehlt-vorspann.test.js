import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { halteDatenbankAn } from "../gemeinsam/datenbank-stoerung.js";
import { wartezeitenBisJetzt } from "../gemeinsam/wartezeit-export.js";
import { WERFENDE_WARTEZEIT_UMGEBUNG, gescheiterteMessungen } from "../gemeinsam/wartezeit-wirft.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { calleeVon, elVon, hebeAb, neueAnrufNummer, starteAnruf } from "./el-bein-attrappe.js";
import { eingehend, endstatus } from "./welt-nach-auflegen.js";
import { werkzeug } from "./gespraech-nach-auflegen.js";
import { gewaehlt, legeAuf, neuGemessen, starteVorspannWelt } from "./vorspann-gemessen.js";

const ZEITGRENZE = { timeout: 120_000 };
const STRECKE = "auftrag_bis_gewaehlt";
const GESPERRTE_NUMMER = "+4990090012345";
const LEITUNG_MERKEN = { tabelle: "vorspann_zustand", bei: "UPDATE", wenn: "OLD.callee_id IS NULL AND NEW.callee_id IS NOT NULL" };
const ANSAGE_PFAD = "/v1/text-to-speech/";

function telnyxLehntAb(_welt, res) {
  res.writeHead(422, { "content-type": "application/json" });
  res.end(JSON.stringify({ errors: [{ code: "10015", title: "abgelehnt" }] }));
}

let welt;

before(async () => {
  welt = await starteVorspannWelt();
}, ZEITGRENZE);

after(() => welt?.stop());

const gemessen = (t) => wartezeitenBisJetzt(t, welt.empfaenger, STRECKE);

test("Bestätigt Telnyx die Wahl 2 Sekunden nach dem Auftrag, misst Hermes bis zum Ende des Anrufs genau eine Wartezeit von 2 Sekunden", ZEITGRENZE, async (t) => {
  const vorher = await gemessen(t);

  const callId = await gewaehlt(welt, neueAnrufNummer(0), 2);
  assert.equal((await hebeAb(welt.srv, welt.signer, callId)).status, 200);
  await legeAuf(welt, callId, [calleeVon(callId), elVon(callId)]);

  assert.deepEqual(await neuGemessen(t, welt, { strecke: STRECKE, vorher }), { werte: 1, sekunden: 2 });
});

test("Stockt die Datenbank 3 Sekunden, nachdem Telnyx die Wahl nach 2 Sekunden bestätigt hat, misst Hermes 2 Sekunden und nicht 5", ZEITGRENZE, async (t) => {
  const { srv } = welt;
  const vorher = await gemessen(t);
  const stockung = await halteDatenbankAn(t, srv, LEITUNG_MERKEN);

  const auftrag = gewaehlt(welt, neueAnrufNummer(7), 2);
  await stockung.erreicht(t);
  await uhrVorstellen(srv, 3_000);
  await stockung.beheben();
  const callId = await auftrag;
  await legeAuf(welt, callId, [calleeVon(callId)]);

  assert.deepEqual(await neuGemessen(t, welt, { strecke: STRECKE, vorher }), { werte: 1, sekunden: 2 });
});

async function gesperrt() {
  assert.equal((await starteAnruf(welt.srv, GESPERRTE_NUMMER)).status, 403);
}

async function abgelehnt() {
  welt.beimWaehlen = telnyxLehntAb;
  assert.equal((await starteAnruf(welt.srv, neueAnrufNummer(1))).status, 502);
}

async function abgebrochen(t) {
  const { srv, telnyx } = welt;
  const ziel = neueAnrufNummer(2);
  const ansage = telnyx.halteZurueck((pfad) => pfad.startsWith(ANSAGE_PFAD));
  const auftrag = starteAnruf(srv, ziel);
  await srv.warteBis(t, () => ansage.angekommen.length > 0, [telnyx.ereignisse]);
  const { id } = (await srv.leseSpeicher()).calls.find(({ to }) => to === ziel);
  assert.equal((await abrufMitFrist(`${srv.localUrl}/api/calls/${id}/cancel`, { method: "POST" })).status, 200);
  ansage.gibFrei();
  await auftrag;
  assert.ok(!telnyx.waehlbefehle.includes(`vorspann-${id}`), "Vorbedingung: Telnyx hat keinen Auftrag zum Wählen bekommen");
}

async function eingehenderAnruf() {
  await eingehend(welt, "call_wartezeit_eingehend");
  assert.equal(await endstatus(welt, "call_wartezeit_eingehend"), 200);
}

for (const { fall, ohneWahl, danach } of [
  { fall: "Steht die Nummer auf der Sperrliste", ohneWahl: gesperrt, danach: neueAnrufNummer(3) },
  { fall: "Lehnt Telnyx die Wahl ab", ohneWahl: abgelehnt, danach: neueAnrufNummer(4) },
  { fall: "Bricht der Kunde vor der Wahl ab", ohneWahl: abgebrochen, danach: neueAnrufNummer(5) },
  { fall: "Ruft jemand bei Hermes an", ohneWahl: eingehenderAnruf, danach: neueAnrufNummer(6) },
])
  test(`${fall}, misst Hermes keine Wartezeit bis zur Wahl; der nächste ausgehende Anruf mit 4 Sekunden ist der einzige Wert`, ZEITGRENZE, async (t) => {
    const vorher = await gemessen(t);

    await ohneWahl(t);
    const callId = await gewaehlt(welt, danach, 4);
    await legeAuf(welt, callId, [calleeVon(callId)]);

    assert.deepEqual(await neuGemessen(t, welt, { strecke: STRECKE, vorher }), { werte: 1, sekunden: 4 });
  });

test("Scheitert das Messen der Wartezeit, wird der Anruf trotzdem gewählt, und das Gespräch läuft nach dem Abheben", ZEITGRENZE, async (t) => {
  const eigene = await starteVorspannWelt(WERFENDE_WARTEZEIT_UMGEBUNG);
  t.after(() => eigene.stop());

  const { status, koerper } = await starteAnruf(eigene.srv, neueAnrufNummer(0));
  assert.equal(status, 200, JSON.stringify(koerper));
  assert.equal((await hebeAb(eigene.srv, eigene.signer, koerper.callId)).status, 200);
  await eigene.srv.hintergrund.abwarten();

  assert.equal((await werkzeug(eigene.srv, "get_call_status", { call_id: koerper.callId })).status, "in_progress");
  assert.deepEqual(eigene.telnyx.pfade.filter((pfad) => pfad.endsWith("/actions/hangup")), [], "Hermes legt nicht auf");
  await wartezeitenBisJetzt(t, eigene.empfaenger, STRECKE);
  assert.equal(gescheiterteMessungen(eigene.srv), 2, "Vorbedingung: das Messen ist bei der Wahl und beim ersten Wort gescheitert");
});

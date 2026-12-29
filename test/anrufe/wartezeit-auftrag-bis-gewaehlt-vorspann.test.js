import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { messwerteUmgebung, wartezeitenBisJetzt } from "../gemeinsam/wartezeit-export.js";
import { WERFENDE_WARTEZEIT_UMGEBUNG, gescheiterteMessungen } from "../gemeinsam/wartezeit-wirft.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { TELNYX_TEST_OWNER_NUMBER, nowSeconds } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { calleeVon, elVon, hebeAb, makeTelnyxSigner, neueAnrufNummer, starteAnruf, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";
import { eingehend, endstatus } from "./welt-nach-auflegen.js";
import { meldeLeitungAufgelegt, werkzeug } from "./gespraech-nach-auflegen.js";

const ZEITGRENZE = { timeout: 120_000 };
const STRECKE = "auftrag_bis_gewaehlt";
const GESPERRTE_NUMMER = "+4990090012345";
const ANSAGE_PFAD = "/v1/text-to-speech/";

const gewaehltNach = (ms) => (welt) => uhrVorstellen(welt.srv, ms);

function telnyxLehntAb(_welt, res) {
  res.writeHead(422, { "content-type": "application/json" });
  res.end(JSON.stringify({ errors: [{ code: "10015", title: "abgelehnt" }] }));
}

async function starteWelt(zusatz = {}) {
  const empfaenger = await startEmpfaenger();
  const welt = { empfaenger, signer: makeTelnyxSigner(), jetztMs: nowSeconds() * 1_000, beimWaehlen: gewaehltNach(0) };
  welt.telnyx = await starteAttrappe(undefined, null, (_callId, res) => welt.beimWaehlen(welt, res));
  welt.stop = async () => {
    await welt.srv?.stop();
    await welt.telnyx.close();
    await empfaenger.stop();
  };
  welt.srv = await starteHermesAufPglite({
    env: {
      ...vorspannUmgebung({ attrappe: welt.telnyx, signer: welt.signer, publicUrl: "https://agent.test", kennung: "10112" }),
      ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
      ...messwerteUmgebung(empfaenger),
      ...zusatz,
    },
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  await uhrAnhalten(welt.srv);
  return welt;
}

let welt;

before(async () => {
  welt = await starteWelt();
}, ZEITGRENZE);

after(() => welt?.stop());

const gemessen = (t) => wartezeitenBisJetzt(t, welt.empfaenger, STRECKE);

async function neuGemessen(t, vorher) {
  const jetzt = await gemessen(t);
  return { werte: jetzt.werte - vorher.werte, sekunden: jetzt.sekunden - vorher.sekunden };
}

async function gewaehlt(ziel, sekunden) {
  welt.beimWaehlen = gewaehltNach(sekunden * 1_000);
  const { status, koerper } = await starteAnruf(welt.srv, ziel);
  assert.equal(status, 200, JSON.stringify(koerper));
  return koerper.callId;
}

async function legeAuf(callId, leitungen) {
  for (const leitung of leitungen)
    assert.equal(await meldeLeitungAufgelegt(welt.srv, { callId, leitung, signer: welt.signer, jetztMs: nowSeconds() * 1_000 }), 200);
  await welt.srv.hintergrund.abwarten();
}

test("Bestätigt Telnyx die Wahl 2 Sekunden nach dem Auftrag, misst Hermes bis zum Ende des Anrufs genau eine Wartezeit von 2 Sekunden", ZEITGRENZE, async (t) => {
  const vorher = await gemessen(t);

  const callId = await gewaehlt(neueAnrufNummer(0), 2);
  assert.equal((await hebeAb(welt.srv, welt.signer, callId)).status, 200);
  await legeAuf(callId, [calleeVon(callId), elVon(callId)]);

  assert.deepEqual(await neuGemessen(t, vorher), { werte: 1, sekunden: 2 });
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
    const callId = await gewaehlt(danach, 4);
    await legeAuf(callId, [calleeVon(callId)]);

    assert.deepEqual(await neuGemessen(t, vorher), { werte: 1, sekunden: 4 });
  });

test("Scheitert das Messen der Wartezeit, wird der Anruf trotzdem gewählt, und das Gespräch läuft nach dem Abheben", ZEITGRENZE, async (t) => {
  const eigene = await starteWelt(WERFENDE_WARTEZEIT_UMGEBUNG);
  t.after(() => eigene.stop());

  const { status, koerper } = await starteAnruf(eigene.srv, neueAnrufNummer(0));
  assert.equal(status, 200, JSON.stringify(koerper));
  assert.equal((await hebeAb(eigene.srv, eigene.signer, koerper.callId)).status, 200);

  assert.equal((await werkzeug(eigene.srv, "get_call_status", { call_id: koerper.callId })).status, "in_progress");
  await wartezeitenBisJetzt(t, eigene.empfaenger, STRECKE);
  assert.equal(gescheiterteMessungen(eigene.srv), 1, "Vorbedingung: das Messen der Wartezeit ist bei diesem Anruf einmal gescheitert");
});

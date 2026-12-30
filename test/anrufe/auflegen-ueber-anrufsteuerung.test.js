import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAufzeichnendeAttrappe } from "../helpers/aufzeichnende-attrappe.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_NICHT_VERARBEITBAR = 422;
const HTTP_SERVER_FEHLER = 500;
const ZEITGRENZE_MS = 120_000;
const FRISTEN_TAKT_MS = 40;
const LANG_VERGANGEN = "2020-01-01T00:00:00.000Z";
const KURZE_HOECHSTDAUER_S = 60;
const LANGE_HOECHSTDAUER_S = 180;
const TEXML_PFAD = "/v2/texml/";

const anrufIm = (stand, id) => stand.calls.find((anruf) => anruf.id === id);

const abfragePfad = (callControlId) => `/v2/calls/${callControlId}`;
const hangupPfad = (callControlId) => `/v2/calls/${callControlId}/actions/hangup`;

function legtNurUeberAnrufsteuerungAuf(anfragen, callControlId) {
  assert.deepEqual(
    anfragen.map(({ pfad }) => pfad).filter((pfad) => pfad.startsWith("/v2/calls/") && pfad !== abfragePfad(callControlId)),
    [hangupPfad(callControlId)],
  );
  assert.ok(
    !anfragen.some(({ pfad }) => pfad.startsWith(TEXML_PFAD)),
    "ein Call-Control-Anruf wird nie ueber die TeXML-Schnittstelle beendet",
  );
}

const auflegefehlerImLog = (srv) => srv.stdout.split("\n").filter((zeile) => /\[cancel\]|\[auflegen\]|endCallViaCallControl fehlgeschlagen/.test(zeile));

const AUFGELEGT = { status: HTTP_OK, koerper: { data: { result: "ok" } } };
const AUFLEGEN_GESCHEITERT = { status: HTTP_SERVER_FEHLER, koerper: { errors: [{ code: "99", title: "Fehler" }] } };
const LEITUNG_SCHON_BEENDET = {
  status: HTTP_NICHT_VERARBEITBAR,
  koerper: { errors: [{ code: "90018", title: "Call has already ended" }] },
};
const AUFLEGEN_ABGELEHNT = {
  status: HTTP_NICHT_VERARBEITBAR,
  koerper: { errors: [{ code: "90014", title: "Invalid parameter" }] },
};

async function mitTelnyxAttrappe(anrufe, ablauf, antwortFuer = () => AUFGELEGT) {
  const anfragenQuelle = new EventEmitter();
  const attrappe = await starteAufzeichnendeAttrappe((pfad) => {
    anfragenQuelle.emit("aenderung");
    return antwortFuer(pfad);
  });
  const srv = await starteHermesAufTestdatenbank({
    env: {
      TELNYX_API_KEY: "KEYtest-secret",
      TELNYX_CONNECTION_ID: "conn_test",
      TELNYX_ACCOUNT_SID: "acct_test",
      TELNYX_API_BASE: attrappe.url,
      FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS),
    },
    seed: seedState({ calls: anrufe }),
  });
  try {
    await ablauf(srv, attrappe.anfragen, anfragenQuelle);
  } finally {
    await srv.stop();
    await attrappe.schliesse();
  }
}

const aktiverCallControlAnruf = ({ id, callControlId, answeredAt, maxDurationS }) =>
  seedCall({
    id,
    status: "active",
    provider: "telnyx",
    twilioSid: null,
    callControlId,
    answeredAt,
    startedAt: answeredAt,
    maxDurationS,
  });

test("T6/Wiring: Boot-Re-Arm kappt einen ueberfaelligen Call-Control-Anruf und legt genau einmal ueber die Anrufsteuerung auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = aktiverCallControlAnruf({
    id: "zombie_cc",
    callControlId: "cc_zombie",
    answeredAt: LANG_VERGANGEN,
    maxDurationS: KURZE_HOECHSTDAUER_S,
  });
  await mitTelnyxAttrappe([anruf], async (srv, anfragen, anfragenQuelle) => {
    await srv.warteBis(t, () => anfragen.some(({ pfad }) => pfad === hangupPfad("cc_zombie")), [anfragenQuelle]);
    const stand = await srv.warteBis(t, async () => {
      const gelesen = await srv.leseSpeicher();
      return anrufIm(gelesen, "zombie_cc")?.status === "failed" && gelesen;
    });
    assert.equal(anrufIm(stand, "zombie_cc").status, "failed");
    legtNurUeberAnrufsteuerungAuf(anfragen, "cc_zombie");
  });
});

test("T7: cancel_call legt einen Call-Control-Anruf genau einmal ueber die Anrufsteuerung auf", async () => {
  const anruf = aktiverCallControlAnruf({
    id: "live_cc",
    callControlId: "cc_live",
    answeredAt: new Date().toISOString(),
    maxDurationS: LANGE_HOECHSTDAUER_S,
  });
  await mitTelnyxAttrappe([anruf], async (srv, anfragen) => {
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/live_cc/cancel`, { method: "POST" });
    assert.equal(antwort.status, HTTP_OK);
    assert.deepEqual(await antwort.json(), { status: "cancelled" });
    await srv.hintergrund.abwarten();
    legtNurUeberAnrufsteuerungAuf(anfragen, "cc_live");
    assert.equal(anrufIm(await srv.leseSpeicher(), "live_cc").status, "cancelled");
  });
});

for (const [name, gescheitertesBein] of [
  ["ersten", "cc_zwei_beine"],
  ["zweiten", "cc_zwei_beine_el"],
]) {
  test(`7219-K1: scheitert beim Abbrechen das Auflegen des ${name} Beins mit 500, wird jedes Bein genau einmal aufgelegt und der Anruf ist cancelled`, { timeout: ZEITGRENZE_MS }, async () => {
    const anruf = {
      ...aktiverCallControlAnruf({
        id: "zwei_beine",
        callControlId: "cc_zwei_beine",
        answeredAt: new Date().toISOString(),
        maxDurationS: LANGE_HOECHSTDAUER_S,
      }),
      elCallControlId: "cc_zwei_beine_el",
    };
    const antwortFuer = (pfad) => (pfad === hangupPfad(gescheitertesBein) ? AUFLEGEN_GESCHEITERT : AUFGELEGT);
    await mitTelnyxAttrappe([anruf], async (srv, anfragen) => {
      const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/zwei_beine/cancel`, { method: "POST" });
      assert.equal(antwort.status, HTTP_OK);
      assert.deepEqual(await antwort.json(), { status: "cancelled" });
      await srv.hintergrund.abwarten();
      assert.deepEqual(
        anfragen.map(({ pfad }) => pfad).filter((pfad) => pfad.endsWith("/actions/hangup")).sort(),
        [hangupPfad("cc_zwei_beine"), hangupPfad("cc_zwei_beine_el")],
      );
      assert.equal(anrufIm(await srv.leseSpeicher(), "zwei_beine").status, "cancelled");
      assert.notDeepEqual(auflegefehlerImLog(srv), [], "der Fehler des Anbieters steht im Log");
    }, antwortFuer);
  });
}

for (const { fall, antwort, fehlerImLog } of [
  { fall: "die Leitung sei schon beendet (422, Code 90018), steht kein Fehler im Log", antwort: LEITUNG_SCHON_BEENDET, fehlerImLog: false },
  { fall: "der Befehl sei ungueltig (422, anderer Code), steht der Fehler im Log", antwort: AUFLEGEN_ABGELEHNT, fehlerImLog: true },
]) {
  test(`8783: meldet Telnyx beim Abbrechen, ${fall} und der Anruf ist cancelled`, { timeout: ZEITGRENZE_MS }, async () => {
    const anruf = aktiverCallControlAnruf({
      id: "abbruch_422",
      callControlId: "cc_abbruch_422",
      answeredAt: new Date().toISOString(),
      maxDurationS: LANGE_HOECHSTDAUER_S,
    });
    await mitTelnyxAttrappe([anruf], async (srv, anfragen) => {
      const abbruch = await abrufMitFrist(`${srv.localUrl}/api/calls/abbruch_422/cancel`, { method: "POST" });
      assert.equal(abbruch.status, HTTP_OK);
      assert.deepEqual(await abbruch.json(), { status: "cancelled" });
      await srv.hintergrund.abwarten();
      legtNurUeberAnrufsteuerungAuf(anfragen, "cc_abbruch_422");
      assert.equal(anrufIm(await srv.leseSpeicher(), "abbruch_422").status, "cancelled");
      const fehlerzeilen = auflegefehlerImLog(srv);
      assert.equal(fehlerzeilen.length > 0, fehlerImLog, `Zeilen ueber gescheitertes Auflegen: ${JSON.stringify(fehlerzeilen)}`);
    }, () => antwort);
  });
}

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { after, before, test } from "node:test";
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
const TEXML_PFAD = "/v2/texml/";

const AUFGELEGT = { status: HTTP_OK, koerper: { data: { result: "ok" } } };
const AUFLEGEN_GESCHEITERT = { status: HTTP_SERVER_FEHLER, koerper: { errors: [{ code: "99", title: "Fehler" }] } };
const LEITUNG_SCHON_BEENDET = {
  status: HTTP_NICHT_VERARBEITBAR,
  koerper: { errors: [{ code: "90018", title: "Call has already ended" }] },
};

const hangupPfad = (callControlId) => `/v2/calls/${callControlId}/actions/hangup`;
const ANTWORTEN = new Map([
  [hangupPfad("cc_erstes_scheitert"), AUFLEGEN_GESCHEITERT],
  [hangupPfad("cc_zweites_scheitert_el"), AUFLEGEN_GESCHEITERT],
  [hangupPfad("cc_schon_beendet"), LEITUNG_SCHON_BEENDET],
]);

const laufend = (id, felder) => {
  const jetzt = new Date().toISOString();
  return seedCall({ id, status: "active", provider: "telnyx", twilioSid: null, answeredAt: jetzt, startedAt: jetzt, maxDurationS: 180, ...felder });
};

const telnyxEreignisse = new EventEmitter();
let telnyx;
let srv;

before(async () => {
  telnyx = await starteAufzeichnendeAttrappe((pfad) => {
    telnyxEreignisse.emit("aenderung", "telnyx");
    return ANTWORTEN.get(pfad) ?? AUFGELEGT;
  });
  srv = await starteHermesAufTestdatenbank({
    env: {
      TELNYX_API_KEY: "KEYtest-secret",
      TELNYX_CONNECTION_ID: "conn_test",
      TELNYX_ACCOUNT_SID: "acct_test",
      TELNYX_API_BASE: telnyx.url,
      FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS),
    },
    seed: seedState({
      calls: [
        laufend("ueberfaellig", { callControlId: "cc_ueberfaellig", answeredAt: LANG_VERGANGEN, startedAt: LANG_VERGANGEN, maxDurationS: 60 }),
        laufend("erstes_scheitert", { callControlId: "cc_erstes_scheitert", elCallControlId: "cc_erstes_scheitert_el" }),
        laufend("zweites_scheitert", { callControlId: "cc_zweites_scheitert", elCallControlId: "cc_zweites_scheitert_el" }),
        laufend("schon_beendet", { callControlId: "cc_schon_beendet" }),
      ],
    }),
  });
});

after(async () => {
  await srv?.stop();
  await telnyx?.schliesse();
});

async function statusVon(id) {
  const { calls } = await srv.leseSpeicher();
  return calls.find((anruf) => anruf.id === id).status;
}
const gerufenePfade = () => telnyx.anfragen.map(({ pfad }) => pfad);
function aufgelegt(...callControlIds) {
  const erwartete = callControlIds.map(hangupPfad);
  const pfade = gerufenePfade().filter((pfad) => erwartete.includes(pfad));
  return pfade.sort();
}
const ueberTexml = () => gerufenePfade().filter((pfad) => pfad.startsWith(TEXML_PFAD));

async function brichAb(id) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${id}/cancel`, { method: "POST" });
  assert.equal(antwort.status, HTTP_OK);
  assert.deepEqual(await antwort.json(), { status: "cancelled" });
  await srv.hintergrund.abwarten();
  assert.equal(await statusVon(id), "cancelled");
}

test("T6: ist die Hoechstdauer eines Anrufs beim Start von Hermes schon um, endet er als failed und wird genau einmal ueber die Anrufsteuerung aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  await srv.warteBis(t, async () => aufgelegt("cc_ueberfaellig").length > 0 && (await statusVon("ueberfaellig")) !== "active", [telnyxEreignisse]);
  await srv.hintergrund.abwarten();
  assert.equal(await statusVon("ueberfaellig"), "failed");
  assert.deepEqual(aufgelegt("cc_ueberfaellig"), [hangupPfad("cc_ueberfaellig")]);
  assert.deepEqual(ueberTexml(), [], "ein Call-Control-Anruf wird nie ueber die TeXML-Schnittstelle beendet");
});

for (const { bein, id, callControlIds } of [
  { bein: "ersten", id: "erstes_scheitert", callControlIds: ["cc_erstes_scheitert", "cc_erstes_scheitert_el"] },
  { bein: "zweiten", id: "zweites_scheitert", callControlIds: ["cc_zweites_scheitert", "cc_zweites_scheitert_el"] },
])
  test(`7219-K1: scheitert beim Abbrechen das Auflegen des ${bein} Beins mit 500, wird jedes Bein genau einmal aufgelegt und der Anruf ist cancelled`, async () => {
    await brichAb(id);
    assert.deepEqual(aufgelegt(...callControlIds), callControlIds.map(hangupPfad));
  });

test("8783: meldet Telnyx beim Abbrechen, die Leitung sei schon beendet, bleibt es bei einem Versuch ueber die Anrufsteuerung, und der Anruf ist cancelled", async () => {
  await brichAb("schon_beendet");
  assert.deepEqual(aufgelegt("cc_schon_beendet"), [hangupPfad("cc_schon_beendet")]);
  assert.deepEqual(ueberTexml(), [], "ein Call-Control-Anruf wird nie ueber die TeXML-Schnittstelle beendet");
});

import { test } from "node:test";
import assert from "node:assert/strict";

import { BASE_ENV, EL_INBOUND_ACCESS_BOOT_ENV, seedCall, seedState, startTelnyxProvisioningMock } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { BRIDGE_STATE, bridgeStateOf, uebergabeGescheitert } from "../../src/begriffe/inbound-bridge-state.ts";
import { AUSFALL_KLASSE } from "../../src/anrufe/outage-classes.ts";
import { outageWindow } from "../../src/anrufe/outage-detection.ts";

const OUTBOUND_EL = "telnyx_outbound_el_convai";
const INBOUND_EL = "telnyx_inbound_el_convai";
const ABGEHOBEN = "2026-11-07T10:00:00.000Z";
const ENDE = "2026-11-07T10:01:00.000Z";
const JETZT_MS = Date.parse("2026-11-07T10:02:00.000Z");
const FENSTER_MS = 600000;
const KONV_ID = "conv_3303";

const BRUECKENZUSTAND = [
  { fall: "ausgehend klingelt (ohne answeredAt)", call: { costProfile: OUTBOUND_EL }, soll: BRIDGE_STATE.KEIN_EL_INBOUND, gescheitert: false },
  { fall: "ausgehend abgehoben, ungebunden", call: { costProfile: OUTBOUND_EL, answeredAt: ABGEHOBEN }, soll: BRIDGE_STATE.WARTET, gescheitert: true },
  { fall: "ausgehend abgehoben, gebunden", call: { costProfile: OUTBOUND_EL, answeredAt: ABGEHOBEN, elevenlabsConversationId: KONV_ID }, soll: BRIDGE_STATE.GEBUNDEN, gescheitert: false },
  { fall: "ausgehend abgehoben, Rueckfall", call: { costProfile: OUTBOUND_EL, answeredAt: ABGEHOBEN, elFallbackAt: ENDE }, soll: BRIDGE_STATE.RUECKFALL, gescheitert: true },
  { fall: "Gegenfall inbound ohne answeredAt bleibt WARTET", call: { costProfile: INBOUND_EL }, soll: BRIDGE_STATE.WARTET, gescheitert: true },
  { fall: "Gegenfall inbound gebunden", call: { costProfile: INBOUND_EL, elevenlabsConversationId: KONV_ID }, soll: BRIDGE_STATE.GEBUNDEN, gescheitert: false },
];

for (const { fall, call, soll, gescheitert } of BRUECKENZUSTAND) {
  test(`3303-K6: bridgeStateOf/uebergabeGescheitert | ${fall}`, () => {
    assert.equal(bridgeStateOf(call), soll);
    assert.equal(uebergabeGescheitert(call), gescheitert);
  });
}

const KLINGELT_ID = "call_3303_klingelt";
const ABGEHOBEN_ID = "call_3303_abgehoben";
const ZEITGRENZE_MS = 120_000;
const ABGEHOBEN_VOR_S = 35;
const MAX_DAUER_S = 600;
const KLINGELT_SID = "v3:klingelt";
const ABGEHOBEN_SID = "v3:abgehoben";

function zweiAusgehendeAnrufe() {
  const abgehobenUm = isoVor(ABGEHOBEN_VOR_S);
  const gemeinsam = { direction: "outbound", provider: "telnyx", maxDurationS: MAX_DAUER_S, costProfile: OUTBOUND_EL, startedAt: abgehobenUm };
  return seedState({
    settings: { allowSummaries: false },
    calls: [
      seedCall({ ...gemeinsam, id: KLINGELT_ID, twilioSid: KLINGELT_SID, answeredAt: null }),
      seedCall({ ...gemeinsam, id: ABGEHOBEN_ID, twilioSid: ABGEHOBEN_SID, answeredAt: abgehobenUm }),
    ],
  });
}

async function setzeUebergabeFristen(srv, inZeit) {
  for (const callId of [KLINGELT_ID, ABGEHOBEN_ID]) await setzeFrist(srv.sql, { callId, art: "uebergabe", inZeit });
}

async function fristenLauf(srv) {
  await srv.hintergrund.starte("fristen");
  await srv.hintergrund.abwarten();
}

const befehleAnTelnyx = (telnyx) =>
  telnyx.requests
    .filter(({ method }) => method === "POST")
    .map(({ path, body }) => ({ leitung: decodeURIComponent(path.split("/").at(-1)), ziel: new URLSearchParams(body).get("Url") }));

test("3303-K6: laeuft die Uebergabe-Frist ab, leitet Hermes den abgehobenen ausgehenden Anruf um, der klingelnde klingelt weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const telnyx = await startTelnyxProvisioningMock();
  t.after(() => telnyx.close());
  const srv = await starteHermesAufTestdatenbank({
    env: {
      TELNYX_API_BASE: telnyx.url,
      TELNYX_API_KEY: "KEYtest-3303",
      TELNYX_ACCOUNT_SID: "acct_3303",
      ELEVENLABS_INBOUND_ENABLED: "true",
      ELEVENLABS_INBOUND_TENANT_IDS: "t_3303",
      ...EL_INBOUND_ACCESS_BOOT_ENV,
    },
    seed: zweiAusgehendeAnrufe(),
  });
  t.after(() => srv.stop());
  await srv.hintergrund.anhalten();

  await setzeUebergabeFristen(srv, "1 hour");
  await fristenLauf(srv);
  assert.deepEqual(befehleAnTelnyx(telnyx), [], "vor Ablauf der Frist geht kein Befehl an Telnyx");

  await setzeUebergabeFristen(srv, "-1 second");
  await fristenLauf(srv);

  assert.deepEqual(befehleAnTelnyx(telnyx), [
    { leitung: ABGEHOBEN_SID, ziel: `${BASE_ENV.PUBLIC_URL}/voice/el-rueckfall?callId=${ABGEHOBEN_ID}&quelle=frist` },
  ]);
  const klingelnder = (await srv.leseSpeicher()).calls.find(({ id }) => id === KLINGELT_ID);
  assert.deepEqual(
    { status: klingelnder.status, abgehobenUm: klingelnder.answeredAt ?? null, beendetUm: klingelnder.endedAt ?? null, rueckfallUm: klingelnder.elFallbackAt ?? null },
    { status: "active", abgehobenUm: null, beendetUm: null, rueckfallUm: null },
    "der klingelnde Anruf bleibt unberuehrt",
  );
});

function beendet(call) {
  return { tenantId: "t1", endedAt: ENDE, ...call };
}

const AUSFALLZAEHLUNG = [
  { fall: "ausgehend, Rueckfall: weder Versuch noch Fehler", call: { direction: "outbound", costProfile: OUTBOUND_EL, answeredAt: ABGEHOBEN, elFallbackAt: ENDE }, soll: { versuche: 0, fehler: 0, erfolge: 0 } },
  { fall: "ausgehend, gebunden: kein Versuch", call: { direction: "outbound", costProfile: OUTBOUND_EL, answeredAt: ABGEHOBEN, elevenlabsConversationId: KONV_ID }, soll: { versuche: 0, fehler: 0, erfolge: 0 } },
  { fall: "Richtung outbound schlaegt jedes EL-Profil: kein Versuch", call: { direction: "outbound", costProfile: INBOUND_EL, elFallbackAt: ENDE }, soll: { versuche: 0, fehler: 0, erfolge: 0 } },
  { fall: "Gegenfall inbound, Rueckfall: Versuch und Fehler", call: { direction: "inbound", costProfile: INBOUND_EL, elFallbackAt: ENDE }, soll: { versuche: 1, fehler: 1, erfolge: 0 } },
  { fall: "Gegenfall inbound, gebunden: Versuch und Erfolg", call: { direction: "inbound", costProfile: INBOUND_EL, elevenlabsConversationId: KONV_ID }, soll: { versuche: 1, fehler: 0, erfolge: 1 } },
];

for (const { fall, call, soll } of AUSFALLZAEHLUNG) {
  test(`3303-K7: Inbound-Ausfallzaehlung | ${fall}`, () => {
    const zahlen = outageWindow([beendet(call)], {
      nowMs: JETZT_MS,
      windowMs: FENSTER_MS,
      bucket: "egal",
      zaehlweise: AUSFALL_KLASSE.INBOUND_EL.zaehlweise,
    });
    assert.deepEqual({ versuche: zahlen.versuche, fehler: zahlen.fehler, erfolge: zahlen.erfolge }, soll);
  });
}

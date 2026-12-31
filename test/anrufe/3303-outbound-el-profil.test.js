import { test } from "node:test";
import assert from "node:assert/strict";

import { BASE_ENV, EL_INBOUND_ACCESS_BOOT_ENV, seedCall, seedState, startTelnyxProvisioningMock } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";

const OUTBOUND_EL = "telnyx_outbound_el_convai";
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

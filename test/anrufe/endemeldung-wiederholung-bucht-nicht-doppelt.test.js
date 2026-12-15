import { test } from "node:test";
import assert from "node:assert/strict";
import {
  seedState,
  seedCall,
  makeTelnyxSigner,
  nowSeconds,
  DOMESTIC_TEST_NUMBER,
} from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const speicherStand = (t, srv, genug) =>
  srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    return genug(stand) ? stand : null;
  });

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const ANGENOMMEN_UM = "2026-01-01T00:00:00.000Z";
const BEENDET_UM = "2026-01-01T00:05:00.000Z";
const KURZ_BEENDET_UM = "2026-01-01T00:01:00.000Z";
const GEBUCHT = "wdh_gebucht";
const MARKE = "wdh_marke";

const signer = makeTelnyxSigner();

function meldeCompleted(srv, callId) {
  const body = new URLSearchParams({ CallStatus: "completed" }).toString();
  const zeit = String(nowSeconds());
  const headers = {
    "Content-Type": "application/x-www-form-urlencoded",
    "telnyx-timestamp": zeit,
    "telnyx-signature-ed25519": signer.sign(zeit, body),
  };
  return abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    headers,
    body,
  });
}

const anrufVon = (stand, id) => stand.calls.find((c) => c.id === id);

const nutzungVon = (stand) => stand.usage[BOOTSTRAP_TENANT_ID];

const buchungsstand = (stand) => {
  const call = anrufVon(stand, GEBUCHT);
  return {
    billedAt: call.billedAt,
    estimatedCostCents: call.estimatedCostCents,
    tenantCostCents: nutzungVon(stand).costCents,
  };
};

const beendeterAnruf = (id, endedAt) =>
  seedCall({
    id,
    from: DOMESTIC_TEST_NUMBER.e164,
    to: "+4915112345678",
    status: "completed",
    answeredAt: ANGENOMMEN_UM,
    endedAt,
    transcript: [{ role: "caller", text: "Guten Tag", at: ANGENOMMEN_UM }],
    summary: "Termin steht.",
  });

test(
  "wiederholte signierte Endemeldung nach Neustart laesst Buchung, Anrufkosten und Tenant-Nutzung unveraendert",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const umgebung = {
      VOICE_TARIFF_DOMESTIC_CENTS: "20",
      VOICE_TARIFF_DEFAULT_CENTS: "30",
      SKIP_TWILIO_SIGNATURE_CHECK: "false",
      TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    };
    const seed = seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas" }],
      numbers: [
        {
          id: "num_wdh",
          e164: DOMESTIC_TEST_NUMBER.e164,
          tenantId: BOOTSTRAP_TENANT_ID,
          provider: "telnyx",
          status: "active",
          providerNumberId: null,
        },
      ],
      calls: [beendeterAnruf(GEBUCHT, BEENDET_UM), beendeterAnruf(MARKE, KURZ_BEENDET_UM)],
    });
    const srv = await starteHermesAufPglite({ seed, env: umgebung });
    let davor;
    let neu;
    try {
      assert.equal((await meldeCompleted(srv, GEBUCHT)).status, HTTP_OK);
      davor = buchungsstand(await speicherStand(t, srv, (stand) => buchungsstand(stand).billedAt));
      assert.equal(davor.estimatedCostCents, 100);
      assert.equal(davor.tenantCostCents, 100);
      neu = await srv.neustart();
    } finally {
      if (!neu) await srv.stop();
    }
    try {
      assert.equal((await meldeCompleted(neu, GEBUCHT)).status, HTTP_OK);
      assert.equal((await meldeCompleted(neu, MARKE)).status, HTTP_OK);
      const nachher = await speicherStand(t, neu, (stand) => anrufVon(stand, MARKE).billedAt);
      assert.deepEqual(
        {
          ...buchungsstand(nachher),
          tenantCostCents:
            buchungsstand(nachher).tenantCostCents - anrufVon(nachher, MARKE).estimatedCostCents,
        },
        davor,
      );
    } finally {
      await neu.stop();
    }
  },
);

import { test } from "node:test";
import assert from "node:assert/strict";
import { isoVor } from "../_iel-inbound-harness.js";
import {
  seedState,
  seedLaufenderAnruf,
  makeTelnyxSigner,
  nowSeconds,
  DOMESTIC_TEST_NUMBER,
} from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const speicherStand = (t, srv, genug) =>
  srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    return genug(stand) ? stand : null;
  });

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const ANGENOMMEN_UM = "2026-01-01T00:00:00.000Z";
const VIEREINHALB_MINUTEN_S = 270;
const ABGEHOBEN_SQL = "UPDATE call SET answered_at = $2 WHERE id = $1";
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

const MINUTEN_SQL = "SELECT quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";
const GEBUCHTE_MINUTEN = 5;
const KEINE_CENT = 0;

const buchungsstand = async (srv, stand) => ({
  billedAt: anrufVon(stand, GEBUCHT).billedAt,
  minuten: (await srv.sql(MINUTEN_SQL, [GEBUCHT])).rows.map((zeile) => zeile.minuten),
  tenantCostCents: nutzungVon(stand).costCents,
});

const laufenderAnruf = (id) =>
  seedLaufenderAnruf({
    id,
    from: DOMESTIC_TEST_NUMBER.e164,
    to: "+4915112345678",
    transcript: [{ role: "caller", text: "Guten Tag", at: ANGENOMMEN_UM }],
    summary: "Termin steht.",
  });

test(
  "wiederholte signierte Endemeldung nach Neustart laesst Buchung, Sprachminuten und Tenant-Nutzung unveraendert",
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
      calls: [laufenderAnruf(GEBUCHT), laufenderAnruf(MARKE)],
    });
    const srv = await starteHermesAufTestdatenbank({ seed, env: umgebung });
    let davor;
    let neu;
    try {
      await srv.sql(ABGEHOBEN_SQL, [GEBUCHT, isoVor(VIEREINHALB_MINUTEN_S)]);
      assert.equal((await meldeCompleted(srv, GEBUCHT)).status, HTTP_OK);
      davor = await buchungsstand(srv, await speicherStand(t, srv, (stand) => anrufVon(stand, GEBUCHT).billedAt));
      assert.deepEqual(davor.minuten, [GEBUCHTE_MINUTEN]);
      assert.equal(davor.tenantCostCents, KEINE_CENT, "beim Auflegen wird keine Cent-Schätzung gebucht");
      neu = await srv.neustart();
    } finally {
      if (!neu) await srv.stop();
    }
    try {
      assert.equal((await meldeCompleted(neu, GEBUCHT)).status, HTTP_OK);
      assert.equal((await meldeCompleted(neu, MARKE)).status, HTTP_OK);
      const nachher = await speicherStand(t, neu, (stand) => anrufVon(stand, MARKE).billedAt);
      assert.deepEqual(await buchungsstand(neu, nachher), davor);
    } finally {
      await neu.stop();
    }
  },
);

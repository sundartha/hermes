import { test } from "node:test";
import assert from "node:assert/strict";
import {
  seedState,
  seedCall,
  DOMESTIC_TEST_NUMBER,
} from ".././helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const FRISTEN_TAKT_MS = 40;
const DOMESTIC_TARIFF_CENTS = 20;
const DOMESTIC_TO = "+4915112345678";
const TARIFF_ENV = {
  VOICE_TARIFF_DOMESTIC_CENTS: String(DOMESTIC_TARIFF_CENTS),
  VOICE_TARIFF_DEFAULT_CENTS: "300",
  FAKE_ORIGINATE: "true",
  FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS),
};

const ZOMBIE_MAX_S = 60;
const ZOMBIE_ANSWERED_AT = "2020-01-01T00:00:00.000Z";
const ZOMBIE_ENDED_AT = new Date(
  Date.parse(ZOMBIE_ANSWERED_AT) + ZOMBIE_MAX_S * 1000,
).toISOString();
const ZOMBIE_MINUTES = 1;
const KEINE_CENT = 0;
const MINUTEN_SQL = "SELECT quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";
const ZEITGRENZE_MS = 120_000;

const speicherBis = (t, srv, erfuellt) =>
  srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    return erfuellt(stand) && stand;
  });

test("R1: Fristen-Lauf terminalisiert einen C-Telnyx-Zombie (callControlId, kein twilioSid) gekappt + gebucht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: TARIFF_ENV,
    seed: seedState({
      calls: [
        seedCall({
          id: "zombie_cc",
          direction: "outbound",
          to: DOMESTIC_TO,
          from: DOMESTIC_TEST_NUMBER.e164,
          status: "active",
          provider: "telnyx",
          twilioSid: null,
          callControlId: "cc_zombie",
          answeredAt: ZOMBIE_ANSWERED_AT,
          startedAt: ZOMBIE_ANSWERED_AT,
          endedAt: null,
          maxDurationS: ZOMBIE_MAX_S,
        }),
      ],
    }),
  });
  try {
    const s = await speicherBis(
      t,
      srv,
      (st) => st.calls.find((c) => c.id === "zombie_cc")?.billedAt,
    );
    const zombie = s.calls.find((c) => c.id === "zombie_cc");
    assert.equal(zombie.status, "failed", "Zombie ist terminal (nicht mehr active)");
    assert.equal(
      zombie.endedAt,
      ZOMBIE_ENDED_AT,
      "endedAt = gekappter Anker (answeredAt + Max-Dauer), NIE Boot-Zeit",
    );
    const { rows } = await srv.sql(MINUTEN_SQL, ["zombie_cc"]);
    assert.deepEqual(
      rows.map((zeile) => zeile.minuten),
      [ZOMBIE_MINUTES],
      "gebuchte Minuten = gekappte Dauer (genau einmal) - rearm orphant den C-Telnyx-Cap NICHT mehr",
    );
    assert.equal(s.usage[BOOTSTRAP_TENANT_ID].costCents, KEINE_CENT, "beim Auflegen wird keine Cent-Schätzung gebucht");
  } finally {
    await srv.stop();
  }
});

test("R2: Fristen-Lauf laesst einen aktiven C-Telnyx-Call mit Restzeit active, waehrend er den abgelaufenen beendet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const answeredAt = new Date(Date.now() - 10_000).toISOString();
  const srv = await starteHermesAufTestdatenbank({
    env: TARIFF_ENV,
    seed: seedState({
      calls: [
        seedCall({
          id: "live_cc",
          direction: "outbound",
          to: DOMESTIC_TO,
          status: "active",
          provider: "telnyx",
          twilioSid: null,
          callControlId: "cc_live",
          answeredAt,
          endedAt: null,
          maxDurationS: 180,
        }),
        seedCall({
          id: "zombie_takt_cc",
          direction: "outbound",
          to: DOMESTIC_TO,
          status: "active",
          provider: "telnyx",
          twilioSid: null,
          callControlId: "cc_zombie_takt",
          answeredAt: ZOMBIE_ANSWERED_AT,
          startedAt: ZOMBIE_ANSWERED_AT,
          endedAt: null,
          maxDurationS: ZOMBIE_MAX_S,
        }),
      ],
    }),
  });
  try {
    await speicherBis(t, srv, (st) => st.calls.find((c) => c.id === "zombie_takt_cc")?.status === "failed");
    const live = (await srv.leseSpeicher()).calls.find((c) => c.id === "live_cc");
    assert.equal(live.status, "active", "aktiver C-Telnyx-Call mit Restzeit bleibt active");
    assert.equal(live.endedAt, null, "kein Ende gesetzt (nicht terminalisiert)");
  } finally {
    await srv.stop();
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { seedCall, seedLaufenderAnruf, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const FRISTEN_TAKT_MS = 40;
const ZEITGRENZE_MS = 120_000;
const LANGE_HER = "2020-01-01T00:00:00.000Z";
const ABGELAUFEN = "boot_zombie";
const SPAETER_ABGELAUFEN = "boot_zombie_spaeter";
const JUENGER = "boot_lebend";

test("3395-R1-5: der Fristen-Lauf beendet einen Anruf ueber der Hoechstdauer mit max-duration-cap, ein juengerer Anruf bleibt aktiv", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: { FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS) },
    seed: seedState({
      calls: [
        seedLaufenderAnruf({ id: JUENGER, maxDurationS: 180 }),
        seedCall({ id: SPAETER_ABGELAUFEN, maxDurationS: 60 }),
        seedCall({ id: ABGELAUFEN, startedAt: LANGE_HER, answeredAt: LANGE_HER, maxDurationS: 60 }),
      ],
    }),
  });
  t.after(() => srv.stop());
  const anruf = async (id) => (await srv.leseSpeicher()).calls.find((c) => c.id === id);

  const beendet = async (id) => {
    await srv.warteBis(t, async () => (await anruf(id)).status !== "active");
    const { status, failureReason } = await anruf(id);
    return { status, failureReason };
  };
  const gekappt = { status: "failed", failureReason: "max-duration-cap" };

  assert.deepEqual(await beendet(ABGELAUFEN), gekappt);
  await srv.sql("UPDATE call SET answered_at = $2 WHERE id = $1", [SPAETER_ABGELAUFEN, LANGE_HER]);
  assert.deepEqual(await beendet(SPAETER_ABGELAUFEN), gekappt, "auch ein spaeterer Durchgang des Fristen-Laufs beendet abgelaufene Anrufe");
  assert.equal((await anruf(JUENGER)).status, "active", "nach zwei Durchgaengen laeuft der juengere Anruf weiter");
});

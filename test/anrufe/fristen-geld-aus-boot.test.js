import { test } from "node:test";
import assert from "node:assert/strict";
import { pgliteAenderungen } from "../gemeinsam/pglite-instanz.js";
import { fristBootPgStarten } from "./frist-boot-pg-aufbau.mjs";

const MANDANT = "t_geld_aus_boot";
const ZEITGRENZE_MS = 120_000;
const LANGE_HOECHSTDAUER_S = 1800;
const KURZE_HOECHSTDAUER_S = 60;

const { store, db, aufgelegt, zeile } = await fristBootPgStarten({
  mandant: MANDANT,
  umgebung: { BUDGET_WATCHDOG_INTERVAL_MS: "0", DEFAULT_TENANT_BUDGET_CENTS: "100", VOICE_TARIFF_INBOUND_CENTS: "20" },
});
const { warteBis } = await import("../pg-helpers.js");

async function aktiverAnruf(kennung, { laeuftSeitS, maxDurationS }) {
  const id = `call_geld_aus_boot_${kennung}`;
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    await tx.query(
      `INSERT INTO call (id, tenant_id, stream_token, twilio_sid, direction, status, started_at, answered_at, provider, max_duration_s)
       VALUES ($1, $2, $3, $4, 'inbound', 'active', (now() - $6 * interval '1 second')::text,
         to_char((now() - $6 * interval '1 second') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'telnyx', $5)`,
      [id, MANDANT, `tok_${id}`, `CA_geld_aus_boot_${kennung}`, maxDurationS, laeuftSeitS],
    );
  });
  return id;
}

const abgelaufenerAnruf = (kennung) => aktiverAnruf(kennung, { laeuftSeitS: 120, maxDurationS: KURZE_HOECHSTDAUER_S });
const beendet = (t, id) => warteBis(t, { quellen: [pgliteAenderungen] }, async () => (await store.leseCallUngebunden(id))?.status === "completed");

test("Kriterium 3: mit Postgres beendet der Boot-Takt bei abgeschalteter Geld-Wache (BUDGET_WATCHDOG_INTERVAL_MS=0) keinen Anruf wegen der Kostendecke, die Hoechstdauer gilt weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ueberDecke = await aktiverAnruf("aus", { laeuftSeitS: 600, maxDurationS: LANGE_HOECHSTDAUER_S });
  await beendet(t, await abgelaufenerAnruf("abgelaufen"));
  await beendet(t, await abgelaufenerAnruf("spaeter"));
  await store.drainFlushes();
  const ende = await zeile(ueberDecke);
  assert.equal(ende.status, "active");
  assert.equal(ende.failure_reason, null);
  assert.deepEqual(aufgelegt, ["CA_geld_aus_boot_abgelaufen", "CA_geld_aus_boot_spaeter"]);
  const geholt = await store.faelligeFristen({ art: "geld", limitJeMandant: 10, leaseMs: 1000 });
  assert.equal(geholt.find((treffer) => treffer.callId === ueberDecke)?.versuche, 1);
});

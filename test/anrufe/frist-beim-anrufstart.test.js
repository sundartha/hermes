import assert from "node:assert/strict";
import { test } from "node:test";
import { seedState, OWNER_TEST_NUMBER } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;
const SEKUNDE_MS = 1000;
const SPIELRAUM_MS = 15 * SEKUNDE_MS;
const SPRACHE = "de";
const AKTIVE_ANRUFZEILE_SQL = "SELECT started_at, max_duration_s, frist_hoechstdauer_at FROM call WHERE status = 'active'";

async function starteMitSprache(t) {
  const gesaet = await starteHermesAufPglite({ seed: seedState() });
  let srv = gesaet;
  t.after(() => srv.stop());
  const { rows } = await gesaet.sql("UPDATE settings SET language = $1 WHERE tenant_id = $2 RETURNING tenant_id", [SPRACHE, BOOTSTRAP_TENANT_ID]);
  assert.equal(rows.length, 1, `settings.language ${SPRACHE} steht in der Datenbank`);
  srv = await gesaet.neustart();
  return srv;
}

const alsAnruf = (zeile) =>
  zeile && { startedAt: zeile.started_at, maxDurationS: zeile.max_duration_s, fristHoechstdauerAt: zeile.frist_hoechstdauer_at && new Date(zeile.frist_hoechstdauer_at).toISOString() };

test("Eingehender Anruf: die Hoechstdauer-Frist steht an der Anrufzeile, genau eine Hoechstdauer nach dem Start", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteMitSprache(t);
  await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: "CAfrist1", From: "+15005550101", To: OWNER_TEST_NUMBER.e164 }),
  });
  const aktiv = async () => alsAnruf((await srv.sql(AKTIVE_ANRUFZEILE_SQL)).rows[0]);
  await srv.warteBis(t, async () => {
    const anruf = await aktiv();
    return anruf?.fristHoechstdauerAt ? anruf : null;
  });
  const call = await aktiv();
  assert.ok(call.maxDurationS > 0);
  const frist = Date.parse(call.fristHoechstdauerAt);
  const erwartetMin = Date.parse(call.startedAt) + call.maxDurationS * SEKUNDE_MS;
  assert.ok(frist >= erwartetMin, `frist ${call.fristHoechstdauerAt} vor ${new Date(erwartetMin).toISOString()}`);
  assert.ok(frist <= erwartetMin + SPIELRAUM_MS, `frist ${call.fristHoechstdauerAt} zu spaet`);
});

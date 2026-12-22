import assert from "node:assert/strict";
import { test } from "node:test";
import { seedState, OWNER_TEST_NUMBER } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;
const SEKUNDE_MS = 1000;
const SPIELRAUM_MS = 15 * SEKUNDE_MS;
const AKTIVE_ANRUFZEILE_SQL = `SELECT c.started_at, c.max_duration_s, f.faellig_um AS hoechstdauer_um
  FROM call c LEFT JOIN anruf_frist f ON f.call_id = c.id AND f.art = 'hoechstdauer' WHERE c.status = 'active'`;

async function starteHermes(t) {
  const srv = await starteHermesAufPglite({ seed: seedState() });
  t.after(() => srv.stop());
  return srv;
}

const alsAnruf = (zeile) =>
  zeile && { startedAt: zeile.started_at, maxDurationS: zeile.max_duration_s, fristHoechstdauerAt: zeile.hoechstdauer_um && new Date(zeile.hoechstdauer_um).toISOString() };

test("Eingehender Anruf: die Hoechstdauer-Frist steht an der Anrufzeile, genau eine Hoechstdauer nach dem Start", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermes(t);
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

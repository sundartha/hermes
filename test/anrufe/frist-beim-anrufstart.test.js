import assert from "node:assert/strict";
import { test } from "node:test";
import { seedState, OWNER_TEST_NUMBER } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;
const ZEITGRENZE_SCHREIBFEHLER_MS = 30_000;
const SEKUNDE_MS = 1000;
const SPIELRAUM_MS = 15 * SEKUNDE_MS;
const AKTIVE_ANRUFZEILE_SQL = `SELECT c.started_at, c.answered_at, c.max_duration_s, f.faellig_um AS hoechstdauer_um
  FROM call c LEFT JOIN anruf_frist f ON f.call_id = c.id AND f.art = 'hoechstdauer' WHERE c.status = 'active'`;

async function starteHermes(t) {
  const srv = await starteHermesAufPglite({ seed: seedState() });
  t.after(() => srv.stop());
  return srv;
}

const alsAnruf = (zeile) =>
  zeile && { startedAt: zeile.started_at, answeredAt: zeile.answered_at, maxDurationS: zeile.max_duration_s, fristHoechstdauerAt: zeile.hoechstdauer_um && new Date(zeile.hoechstdauer_um).toISOString() };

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

test("Eingehender Anruf: scheitert das Speichern des Abhebens, endet das Gespraech trotzdem nach der Hoechstdauer", { timeout: ZEITGRENZE_SCHREIBFEHLER_MS }, async (t) => {
  const srv = await starteHermes(t);
  await srv.sql(`CREATE FUNCTION abheben_ablehnen() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'Abheben laesst sich nicht speichern'; END $$`);
  await srv.sql(`CREATE TRIGGER abheben_ablehnen BEFORE UPDATE OF answered_at ON call
    FOR EACH ROW WHEN (NEW.answered_at IS NOT NULL) EXECUTE FUNCTION abheben_ablehnen()`);
  await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: "CAfrist2", From: "+15005550101", To: OWNER_TEST_NUMBER.e164 }),
  });
  const aktiv = async () => alsAnruf((await srv.sql(AKTIVE_ANRUFZEILE_SQL)).rows[0]);
  await srv.warteBis(t, async () => (await aktiv())?.fristHoechstdauerAt);
  const call = await aktiv();
  assert.equal(call.answeredAt, null, "das Abheben darf in diesem Fall nicht gespeichert sein");
  assert.ok(call.maxDurationS > 0);
  const abweichungMs = Date.parse(call.fristHoechstdauerAt) - (Date.parse(call.startedAt) + call.maxDurationS * SEKUNDE_MS);
  assert.ok(Math.abs(abweichungMs) <= SPIELRAUM_MS, `die Frist liegt ${abweichungMs} ms neben Start plus Hoechstdauer`);
});

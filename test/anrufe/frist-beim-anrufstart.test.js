import assert from "node:assert/strict";
import { test } from "node:test";
import { seedState, OWNER_TEST_NUMBER } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID, startInboundHarness } from "../helpers/inbound-router-harness.js";
import { serverUhrUmgebung, stelleServerUhrVor } from "../helpers/server-uhr.mjs";
import * as utils from "../../src/utils/eingang.ts";

const ZEITGRENZE_MS = 120_000;
const ZEITGRENZE_SCHREIBFEHLER_MS = 30_000;
const SEKUNDE_MS = 1000;
const EINE_STUNDE_UND_EINE_MINUTE_MS = 3_660_000;
const SPIELRAUM_MS = 15 * SEKUNDE_MS;
const AKTIVE_ANRUFZEILE_SQL = `SELECT c.started_at, c.answered_at, c.max_duration_s, f.faellig_um AS hoechstdauer_um
  FROM call c LEFT JOIN anruf_frist f ON f.call_id = c.id AND f.art = 'hoechstdauer' WHERE c.status = 'active'`;

async function starteHermes(t, env = {}) {
  const srv = await starteHermesAufTestdatenbank({ env, seed: seedState() });
  t.after(() => srv.stop());
  return srv;
}

const alsAnruf = (zeile) =>
  zeile && { startedAt: zeile.started_at, answeredAt: zeile.answered_at, maxDurationS: zeile.max_duration_s, fristHoechstdauerAt: zeile.hoechstdauer_um && new Date(zeile.hoechstdauer_um).toISOString() };
const anrufende = async (srv) => (await srv.sql("SELECT status, failure_reason, answered_at, max_duration_s FROM call")).rows[0];
const aktiverAnruf = async (srv) => alsAnruf((await srv.sql(AKTIVE_ANRUFZEILE_SQL)).rows[0]);

test("Eingehender Anruf: ist die Annahme fertig verarbeitet, sind das Abheben und die Hoechstdauer-Frist gespeichert, genau eine Hoechstdauer nach dem Start", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermes(t);
  await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: "CAfrist1", From: "+15005550101", To: OWNER_TEST_NUMBER.e164 }),
  });
  await srv.hintergrund.abwarten();
  const call = await aktiverAnruf(srv);
  assert.ok(call.answeredAt, "das Abheben ist gespeichert");
  assert.ok(call.maxDurationS > 0);
  const frist = Date.parse(call.fristHoechstdauerAt);
  const erwartetMin = Date.parse(call.startedAt) + call.maxDurationS * SEKUNDE_MS;
  assert.ok(frist >= erwartetMin, `frist ${call.fristHoechstdauerAt} vor ${new Date(erwartetMin).toISOString()}`);
  assert.ok(frist <= erwartetMin + SPIELRAUM_MS, `frist ${call.fristHoechstdauerAt} zu spaet`);
});

test("Eingehender Anruf: scheitert beim Abheben einmal das Speichern, endet das Gespraech trotzdem nach der Hoechstdauer von zwei Stunden", { timeout: ZEITGRENZE_SCHREIBFEHLER_MS }, async (t) => {
  const srv = await starteHermes(t, serverUhrUmgebung(EINE_STUNDE_UND_EINE_MINUTE_MS));
  await srv.hintergrund.anhalten();
  await srv.sql(`CREATE FUNCTION abheben_ablehnen() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'Abheben laesst sich nicht speichern'; END $$`);
  await srv.sql(`CREATE TRIGGER abheben_ablehnen BEFORE UPDATE OF answered_at ON call
    FOR EACH ROW WHEN (NEW.answered_at IS NOT NULL) EXECUTE FUNCTION abheben_ablehnen()`);
  await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: "CAfrist2", From: "+15005550101", To: OWNER_TEST_NUMBER.e164 }),
  });
  await srv.hintergrund.abwarten();
  assert.deepEqual(await anrufende(srv), { status: "active", failure_reason: null, answered_at: null, max_duration_s: 7200 });
  await srv.sql("DROP TRIGGER abheben_ablehnen ON call");

  await stelleServerUhrVor(srv);
  await srv.hintergrund.starte("fristen");
  assert.equal((await anrufende(srv)).status, "active", "nach 61 Minuten laeuft das Gespraech noch");

  await stelleServerUhrVor(srv);
  await srv.hintergrund.starte("fristen");
  const { status, failure_reason: grund } = await anrufende(srv);
  assert.deepEqual({ status, grund }, { status: "completed", grund: "max-duration-cap" }, "nach 122 Minuten ist das Gespraech beendet");
});

test("Eingehender Anruf: solange das Abheben noch gespeichert wird, ist die Annahme nicht fertig verarbeitet", async (t) => {
  const dienst = await startInboundHarness({ configureState: (stand) => stand.numbers.push({ ...OWNER_TEST_NUMBER, tenantId: BOOTSTRAP_TENANT_ID, status: "active" }) });
  t.after(() => dienst.stop());
  const { promise: gespeichert, resolve: speichernFertig } = Promise.withResolvers();
  t.after(speichernFertig);
  const begonnen = [];
  dienst.store.markAnswered = (callId) => {
    begonnen.push(callId);
    return gespeichert;
  };
  const antwort = await abrufMitFrist(`${dienst.url}/voice/incoming`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: "CAfrist3", From: "+15005550101", To: OWNER_TEST_NUMBER.e164 }),
  });
  assert.equal(antwort.status, 200, "Telnyx bekommt die Antwort, bevor das Abheben gespeichert ist");
  assert.equal(begonnen.length, 1, "Vorbedingung: das Abheben wird gerade gespeichert");

  let fertig = false;
  const ende = utils.offeneArbeitAbwarten().then(() => {
    fertig = true;
  });
  await new Promise((weiter) => setImmediate(weiter));
  assert.equal(fertig, false, "das Abheben ist noch nicht gespeichert");

  speichernFertig();
  await ende;
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { FERTIG } from "../anrufe/gespraech-nach-auflegen.js";
import { mitInstanzenAufEchtemPostgres } from "../anrufe/instanzen-auf-echtem-postgres.js";
import { MINUTENTAKT_AUF_SIGNAL, starteMinutenlauf } from "../anrufe/transkript-lauf-hilfen.js";
import { ERSTER_ABRUF_NACH_MS } from "../anrufe/welt-nach-auflegen.js";
import { auflegenAnBeidenInstanzen, bisGemeldet, mitZweiInstanzen } from "../anrufe/zwei-instanzen-nach-auflegen.js";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { exporteAbJetzt, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { starteElAttrappe } from "./elevenlabs-gespraeche-attrappe.js";
import { ersterKostenstand } from "./fehlende-kosten.js";

const ZEITGRENZE = { timeout: 180_000 };
const TESTBEGINN = "2026-03-02T10:00:00.000Z";

const ANRUF_61_S_ANLEGEN = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at,
    answered_at, ended_at, max_duration_s, provider, elevenlabs_conversation_id)
  VALUES ($1, $2, 'tok_' || $1, 'outbound', 'completed', '+15005550006', '+4915112345678', 'Termin vereinbaren', $3, $3, $4, 600, 'telnyx', $5)`;
const LOESCHEN_VORMERKEN = "INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, elevenlabs_loeschen_offen) VALUES ($1, $2, 120000, true)";
const BETRAEGE_LESEN = "SELECT call_id, elevenlabs_mikro_usd::float8 AS elevenlabs FROM anruf_kosten ORDER BY call_id";

const WARTENDE_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`;

async function gezaehlt(t, empfaenger) {
  const danachErfasste = exporteAbJetzt(empfaenger);
  const naechsterStand = () => ersterKostenstand(danachErfasste());
  return warteBis(t, { quellen: [empfaenger.ereignisse] }, naechsterStand);
}

const OHNE_BETRAG = (callId) => {
  const { status, rumpf } = FERTIG(callId);
  return { status, rumpf: { ...rumpf, metadata: { ...rumpf.metadata, cost_fiat: null } } };
};

for (const { fall, antwort, betraege, fehlend } of [
  { fall: "nennt ElevenLabs den Betrag, steht er an jedem Anruf und keiner gilt als fehlend", antwort: FERTIG, betraege: [120_000, 120_000, 120_000, 120_000, 120_000], fehlend: 0 },
  { fall: "nennt ElevenLabs keinen Betrag, zählen beide zusammen jeden Anruf genau einmal als fehlend", antwort: OHNE_BETRAG, betraege: [], fehlend: 5 },
])
  test(`Arbeiten zwei Server an denselben fünf beendeten Anrufen: ${fall}`, ZEITGRENZE, async (t) => {
    const empfaenger = [await startEmpfaenger(), await startEmpfaenger()];
    for (const einer of empfaenger) t.after(() => einer.stop());
    const envJeInstanz = empfaenger.map(({ url }) => ({ METRIKEN_OTLP_URL: url, METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN, METRIKEN_INTERVALL_MS: "50" }));
    const anrufe = ["call_zi_1", "call_zi_2", "call_zi_3", "call_zi_4", "call_zi_5"];

    await mitZweiInstanzen(t, async (welt) => {
      for (const callId of anrufe) welt.anbieter.gespraechIst(callId, antwort);
      await auflegenAnBeidenInstanzen(welt, anrufe);
      await welt.vergehen(ERSTER_ABRUF_NACH_MS);
      await bisGemeldet(welt, anrufe);

      const { rows } = await welt.sql(BETRAEGE_LESEN);
      const [erster, zweiter] = [await gezaehlt(t, empfaenger[0]), await gezaehlt(t, empfaenger[1])];
      assert.deepEqual({ betraege: rows.map(({ elevenlabs }) => elevenlabs), fehlend: erster.elevenlabs + zweiter.elevenlabs }, { betraege, fehlend });
    }, envJeInstanz);
  });

test("Bemerken zwei Server gleichzeitig, dass zu einem Anruf der Telnyx-Betrag fehlt, zählen sie ihn zusammen einmal", ZEITGRENZE, async (t) => {
  const attrappe = await starteElAttrappe();
  t.after(() => attrappe.close());
  const elevenlabsAntwortet = attrappe.halte("conv_ohne_telnyx");
  const empfaenger = [await startEmpfaenger(), await startEmpfaenger()];
  for (const einer of empfaenger) t.after(() => einer.stop());
  const env = { ELEVENLABS_API_BASE: attrappe.url, METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN, METRIKEN_INTERVALL_MS: "50", ...MINUTENTAKT_AUF_SIGNAL };
  const envJeInstanz = empfaenger.map(({ url }) => ({ METRIKEN_OTLP_URL: url }));

  await mitInstanzenAufEchtemPostgres(t, { env, envJeInstanz }, async ({ instanzen, sql }) => {
    await sql(ANRUF_61_S_ANLEGEN, ["call_ohne_telnyx", BOOTSTRAP_TENANT_ID, "2026-03-02T08:54:00.000Z", "2026-03-02T08:55:01.000Z", "conv_ohne_telnyx"]);
    await sql(LOESCHEN_VORMERKEN, ["call_ohne_telnyx", BOOTSTRAP_TENANT_ID]);
    for (const instanz of instanzen) await instanz.uhr.stellen(TESTBEGINN);

    await sql("BEGIN");
    await sql("SELECT 1 FROM call WHERE id = 'call_ohne_telnyx' FOR UPDATE");
    for (const instanz of instanzen) starteMinutenlauf(instanz);
    const beideWollenVermerken = async () => {
      await sql("SELECT pg_stat_clear_snapshot()");
      return (await sql(WARTENDE_SQL)).rows[0].anzahl >= 2;
    };
    const amVermerkVorbei = () => attrappe.wartende("conv_ohne_telnyx") === 2;
    await warteBis(t, { quellen: [attrappe.ereignisse, ...empfaenger.map(({ ereignisse }) => ereignisse)] }, async () => amVermerkVorbei() || beideWollenVermerken());
    await sql("COMMIT");
    await warteBis(t, { quellen: [attrappe.ereignisse] }, amVermerkVorbei);

    const [erster, zweiter] = [await gezaehlt(t, empfaenger[0]), await gezaehlt(t, empfaenger[1])];
    elevenlabsAntwortet();
    assert.equal(erster.telnyx + zweiter.telnyx, 1, "beide Server zusammen zählen den Anruf einmal");
  });
});

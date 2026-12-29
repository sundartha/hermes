import assert from "node:assert/strict";
import { test } from "node:test";

import { mitInstanzenAufEchtemPostgres } from "../anrufe/instanzen-auf-echtem-postgres.js";
import { MINUTENTAKT_AUF_SIGNAL, starteMinutenlauf } from "../anrufe/transkript-lauf-hilfen.js";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { gespraech, starteElAttrappe } from "./elevenlabs-gespraeche-attrappe.js";
import { ersterKostenstand } from "./fehlende-kosten.js";

const ZEITGRENZE = { timeout: 180_000 };
const TESTBEGINN = "2026-03-02T10:00:00.000Z";

const ANRUF_61_S_ANLEGEN = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at,
    answered_at, ended_at, max_duration_s, provider, elevenlabs_conversation_id)
  VALUES ($1, $2, 'tok_' || $1, 'outbound', 'completed', '+15005550006', '+4915112345678', 'Termin vereinbaren', $3, $3, $4, 600, 'telnyx', $5)`;
const KOSTEN_LESEN = `SELECT tenant_id, elevenlabs_mikro_usd::float8 AS elevenlabs FROM anruf_kosten WHERE call_id = $1`;

test("anrufkosten: bearbeiten zwei Instanzen denselben Anruf gleichzeitig, steht er danach einmal und mit einfachem Betrag in den Kosten", ZEITGRENZE, async (t) => {
  const attrappe = await starteElAttrappe();
  t.after(() => attrappe.close());
  attrappe.antworte("conv_doppelt", gespraech(0.12, 61));
  attrappe.antworte("conv_danach", gespraech(0.12, 61));
  const betragFreigeben = attrappe.halte("conv_doppelt");
  const danachFreigeben = attrappe.halte("conv_danach");
  const env = { ELEVENLABS_API_BASE: attrappe.url, ...MINUTENTAKT_AUF_SIGNAL };

  await mitInstanzenAufEchtemPostgres(t, { env }, async ({ instanzen, sql }) => {
    const beideFragenNach = (gespraechId) =>
      warteBis(t, { quellen: [attrappe.ereignisse] }, () => attrappe.wartende(gespraechId) === 2);
    await sql(ANRUF_61_S_ANLEGEN, ["call_doppelt", BOOTSTRAP_TENANT_ID, "2026-03-02T09:54:00.000Z", "2026-03-02T09:55:01.000Z", "conv_doppelt"]);
    await sql(ANRUF_61_S_ANLEGEN, ["call_danach", BOOTSTRAP_TENANT_ID, "2026-03-02T09:55:00.000Z", "2026-03-02T09:56:01.000Z", "conv_danach"]);
    for (const instanz of instanzen) await instanz.uhr.stellen(TESTBEGINN);

    for (const instanz of instanzen) starteMinutenlauf(instanz);
    await beideFragenNach("conv_doppelt");
    assert.deepEqual((await sql(KOSTEN_LESEN, ["call_doppelt"])).rows, [], "Voraussetzung: beide haben den Anruf gelesen, bevor eine gebucht hat");
    betragFreigeben();
    await beideFragenNach("conv_danach");

    assert.deepEqual(
      (await sql(KOSTEN_LESEN, ["call_doppelt"])).rows,
      [{ tenant_id: BOOTSTRAP_TENANT_ID, elevenlabs: 120_000 }],
      "beide Instanzen sind mit dem Anruf fertig und schon beim nächsten",
    );
    for (const instanz of instanzen)
      assert.doesNotMatch(instanz.stdout, /\[anrufkosten\] quelle=/, "keine Instanz meldet fehlende Kosten");
    danachFreigeben();
  });
});

const WARTENDE_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`;

async function gezaehlteTelnyxKosten(t, empfaenger) {
  const nachLaufendemExport = empfaenger.exporte.length + 1;
  const naechsterStand = () => ersterKostenstand(empfaenger.exporte.slice(nachLaufendemExport));
  return (await warteBis(t, { quellen: [empfaenger.ereignisse] }, naechsterStand)).telnyx;
}

test("Bemerken zwei Server gleichzeitig, dass zu einem Anruf der Telnyx-Betrag fehlt, zählen sie ihn zusammen einmal", ZEITGRENZE, async (t) => {
  const attrappe = await starteElAttrappe();
  t.after(() => attrappe.close());
  attrappe.antworte("conv_ohne_telnyx", gespraech(0.12, 61));
  const elevenlabsAntwortet = attrappe.halte("conv_ohne_telnyx");
  const empfaenger = [await startEmpfaenger(), await startEmpfaenger()];
  for (const einer of empfaenger) t.after(() => einer.stop());
  const env = { ELEVENLABS_API_BASE: attrappe.url, METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN, METRIKEN_INTERVALL_MS: "50", ...MINUTENTAKT_AUF_SIGNAL };
  const envJeInstanz = empfaenger.map(({ url }) => ({ METRIKEN_OTLP_URL: url }));

  await mitInstanzenAufEchtemPostgres(t, { env, envJeInstanz }, async ({ instanzen, sql }) => {
    await sql(ANRUF_61_S_ANLEGEN, ["call_ohne_telnyx", BOOTSTRAP_TENANT_ID, "2026-03-02T08:54:00.000Z", "2026-03-02T08:55:01.000Z", "conv_ohne_telnyx"]);
    for (const instanz of instanzen) await instanz.uhr.stellen(TESTBEGINN);

    await sql("BEGIN");
    await sql("SELECT 1 FROM call WHERE id = 'call_ohne_telnyx' FOR UPDATE");
    for (const instanz of instanzen) starteMinutenlauf(instanz);
    const beideWollenVermerken = async () => (await sql(WARTENDE_SQL)).rows[0].anzahl >= 2;
    const amVermerkVorbei = () => attrappe.wartende("conv_ohne_telnyx") === 2;
    await warteBis(t, { quellen: [attrappe.ereignisse, ...empfaenger.map(({ ereignisse }) => ereignisse)] }, async () => amVermerkVorbei() || beideWollenVermerken());
    await sql("COMMIT");
    await warteBis(t, { quellen: [attrappe.ereignisse] }, amVermerkVorbei);

    const [erster, zweiter] = [await gezaehlteTelnyxKosten(t, empfaenger[0]), await gezaehlteTelnyxKosten(t, empfaenger[1])];
    elevenlabsAntwortet();
    assert.equal(erster + zweiter, 1, "beide Server zusammen zählen den Anruf einmal");
  });
});

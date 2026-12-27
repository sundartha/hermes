import assert from "node:assert/strict";
import { test } from "node:test";

import { mitInstanzenAufEchtemPostgres } from "../anrufe/instanzen-auf-echtem-postgres.js";
import { MINUTENTAKT_AUF_SIGNAL, starteMinutenlauf } from "../anrufe/transkript-lauf-hilfen.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { gespraech, starteElAttrappe } from "./elevenlabs-gespraeche-attrappe.js";

const ZEITGRENZE = { timeout: 180_000 };
const TESTBEGINN = "2026-03-02T10:00:00.000Z";

const ANRUF_61_S_ANLEGEN = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at,
    answered_at, ended_at, max_duration_s, provider, elevenlabs_conversation_id)
  VALUES ($1, $2, 'tok_' || $1, 'outbound', 'completed', '+15005550006', '+4915112345678', 'Termin vereinbaren', $3, $3, $4, 600, 'telnyx', $5)`;
const KOSTEN_LESEN = `SELECT tenant_id, elevenlabs_mikro_usd::float8 AS elevenlabs, telnyx_minuten::float8 AS minuten,
    telnyx_mikro_usd::float8 AS telnyx FROM anruf_kosten WHERE call_id = $1`;

function meldungenZu(instanz, callId) {
  const meldungen = instanz.stdout.split("\n").filter((zeile) => zeile.includes("[anrufkosten] quelle=") && zeile.endsWith(` call=${callId}`));
  return meldungen.map((zeile) => zeile.slice(zeile.indexOf("[anrufkosten]")));
}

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
      [{ tenant_id: BOOTSTRAP_TENANT_ID, elevenlabs: 120_000, minuten: 2, telnyx: 80_200 }],
      "beide Instanzen sind mit dem Anruf fertig und schon beim nächsten",
    );
    for (const instanz of instanzen)
      assert.doesNotMatch(instanz.stdout, /\[anrufkosten\] quelle=/, "keine Instanz meldet fehlende Kosten");
    danachFreigeben();
  });
});

test("anrufkosten: bearbeiten zwei Instanzen denselben Anruf ohne Minutenpreis gleichzeitig, wird er zusammen einmal gemeldet", ZEITGRENZE, async (t) => {
  const attrappe = await starteElAttrappe();
  t.after(() => attrappe.close());
  attrappe.antworte("conv_davor", gespraech(0.12, 61));
  attrappe.antworte("conv_danach", { status: 500, koerper: {} });
  const davorFreigeben = attrappe.halte("conv_davor");
  const env = { ELEVENLABS_API_BASE: attrappe.url, ...MINUTENTAKT_AUF_SIGNAL };

  await mitInstanzenAufEchtemPostgres(t, { env }, async ({ instanzen, sql }) => {
    await sql(ANRUF_61_S_ANLEGEN, ["call_davor", BOOTSTRAP_TENANT_ID, "2026-03-02T09:53:00.000Z", "2026-03-02T09:54:01.000Z", "conv_davor"]);
    await sql(ANRUF_61_S_ANLEGEN, ["call_ohne_preis", BOOTSTRAP_TENANT_ID, "2026-03-02T09:54:00.000Z", "2026-03-02T09:55:01.000Z", null]);
    await sql("UPDATE call SET to_e164 = '+14155550100' WHERE id = 'call_ohne_preis'");
    await sql(ANRUF_61_S_ANLEGEN, ["call_danach", BOOTSTRAP_TENANT_ID, "2026-03-02T09:55:00.000Z", "2026-03-02T09:56:01.000Z", "conv_danach"]);
    for (const instanz of instanzen) await instanz.uhr.stellen(TESTBEGINN);

    for (const instanz of instanzen) starteMinutenlauf(instanz);
    await warteBis(t, { quellen: [attrappe.ereignisse] }, () => attrappe.wartende("conv_davor") === 2);
    davorFreigeben();
    await warteBis(t, { quellen: instanzen.map(({ ereignisse }) => ereignisse) }, () =>
      instanzen.every((instanz) => meldungenZu(instanz, "call_danach").length === 1),
    );

    assert.deepEqual(
      instanzen.flatMap((instanz) => meldungenZu(instanz, "call_ohne_preis")),
      ["[anrufkosten] quelle=telnyx grund=kein_minutenpreis call=call_ohne_preis"],
      "beide Instanzen hatten den Anruf gelesen und sind mit ihm fertig",
    );
  });
});

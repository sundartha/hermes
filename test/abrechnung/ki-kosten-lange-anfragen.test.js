import assert from "node:assert/strict";
import { after, test } from "node:test";

import { makeJsonMessage, text } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { TELNYX_TEST_SIGNATURE_HEADERS, seedCall, seedState, seedWithTelnyxNumber } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const KURS_USD_EUR_0_92 = "920000";
const GESPRAECH_VOM = "2020-01-01T00:00:00.000Z";
const AUFBEWAHRUNG_TAGE = "3650";

const KURZ = { input_tokens: 1000, output_tokens: 500 };
const GENAU_100000 = { input_tokens: 60_000, cache_creation_input_tokens: 30_000, cache_read_input_tokens: 10_000, output_tokens: 1000 };
const EINER_MEHR = { ...GENAU_100000, cache_read_input_tokens: 10_001 };

const MODELLE = [
  {
    modell: "claude-haiku-5-5",
    regel: "ab 100.001 Prompt-Tokens gilt für die ganze Anfrage der höhere Preis",
    faelle: [
      { id: "call_kurz", name: "1000 Eingabe- und 500 Ausgabe-Tokens", nutzung: KURZ, mikroUsd: 350, mikroCents: 32_200 },
      { id: "call_genau", name: "genau 100.000 Prompt-Tokens samt Cache", nutzung: GENAU_100000, mikroUsd: 10_350, mikroCents: 952_200 },
      { id: "call_darueber", name: "100.001 Prompt-Tokens samt Cache", nutzung: EINER_MEHR, mikroUsd: 51_750, mikroCents: 4_761_005 },
    ],
  },
  {
    modell: "claude-haiku-4-5",
    regel: "der Preis hängt nicht von der Länge ab",
    faelle: [{ id: "call_darueber", name: "100.001 Prompt-Tokens samt Cache", nutzung: EINER_MEHR, mikroUsd: 103_500, mikroCents: 9_522_009 }],
  },
  {
    modell: "claude-sonnet-5",
    regel: "der Preis hängt nicht von der Länge ab",
    faelle: [{ id: "call_darueber", name: "100.001 Prompt-Tokens samt Cache", nutzung: EINER_MEHR, mikroUsd: 310_500, mikroCents: 28_566_028 }],
  },
];

let gemeldeteNutzung = KURZ;
const anbieter = await starteAnbieterServer(({ body, res, vermerke }) => {
  const anfrage = JSON.parse(body);
  vermerke(anfrage);
  const inhalt = [text(JSON.stringify({ summary: "Termin vereinbart.", objective_achieved: true, actionItems: [] }))];
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  res.end(JSON.stringify({ ...makeJsonMessage("msg_lange_anfrage")(inhalt), model: anfrage.model, usage: gemeldeteNutzung }));
});
after(() => anbieter.close());

const laufenderAnruf = ({ id }) =>
  mitGespraech(
    seedCall({
      id,
      direction: "outbound",
      twilioSid: `CA${id}`,
      from: "+4915255555555",
      to: "+4915112345678",
      maxDurationS: 600,
      transcript: [{ role: "user", text: "Donnerstag um zehn Uhr passt gut.", at: GESPRAECH_VOM }],
    }),
  );

async function beendeAnruf(srv, id) {
  await srv.sql(
    `UPDATE call SET answered_at = to_char((now() - interval '90 seconds') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') WHERE id = $1`,
    [id],
  );
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${id}`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ CallSid: `CA${id}`, CallStatus: "completed" }),
  });
  assert.equal(antwort.status, HTTP_OK);
}

const KOSTEN_AM_ANRUF = "SELECT modell, kosten_mikro_usd::float8 AS betrag FROM anruf_ki_kosten WHERE call_id = $1";
const BELEGE = "SELECT cost_micro_cents::float8 AS betrag FROM usage_event WHERE call_id = $1 AND kind = 'ai_token'";

const zeilenVon = (srv, abfrage, id) => async () => {
  const { rows } = await srv.sql(abfrage, [id]);
  return rows.length ? rows : null;
};

for (const { modell, regel, faelle } of MODELLE) {
  test(`KI-Kosten eines Anrufs mit ${modell}: ${regel}`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const gespraeche = await starteFertigeGespraeche(faelle.map(laufenderAnruf));
    t.after(() => gespraeche.close());
    const srv = await starteHermesAufTestdatenbank({
      seed: {
        ...seedState({ ...seedWithTelnyxNumber(), calls: faelle.map(laufenderAnruf) }),
        settings: { [BOOTSTRAP_TENANT_ID]: { allowSummaries: true } },
      },
      env: {
        ...gespraeche.env,
        ANTHROPIC_BASE_URL: anbieter.url,
        ANTHROPIC_API_KEY: "test-lange-anfragen-key",
        LLM_MODEL: modell,
        PROVIDER_TO_BUCKET_RATE_MICRO: KURS_USD_EUR_0_92,
        RETENTION_DAYS: AUFBEWAHRUNG_TAGE,
        ALLOWED_COUNTRY_CODES: "+49",
        FAKE_ORIGINATE: "true",
        ELEVENLABS_OUTBOUND_ENABLED: "false",
        PRECALL_BRIEFING_ENABLED: "false",
      },
    });
    try {
      for (const { id, name, nutzung, mikroUsd, mikroCents } of faelle) {
        await t.test(name, async (t2) => {
          gemeldeteNutzung = nutzung;
          await beendeAnruf(srv, id);
          assert.deepEqual(
            await srv.warteBis(t2, zeilenVon(srv, KOSTEN_AM_ANRUF, id)),
            [{ modell, betrag: mikroUsd }],
            "Kosten der Zusammenfassung am Anruf in Mikro-USD",
          );
          assert.deepEqual(await srv.warteBis(t2, zeilenVon(srv, BELEGE, id)), [{ betrag: mikroCents }], "Betrag im Verbrauchsbeleg in Mikro-Cent");
        });
      }
    } finally {
      await srv.stop();
    }
  });
}

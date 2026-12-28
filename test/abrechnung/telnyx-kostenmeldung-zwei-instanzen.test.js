import assert from "node:assert/strict";
import { test } from "node:test";

import { mitZweiHermesAufPostgres, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { bisWartende } from "../anrufe/vorspann-zwei-instanzen-hilfen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

const GRENZE = { timeout: 180_000 };
const HTTP_OK = 200;
const ANRUF = "call_9957_zwei_server";
const ANRUF_ANLEGEN = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at,
    answered_at, max_duration_s, provider)
  VALUES ($1, $2, 'tok_9957', 'outbound', 'active', '+15005550006', '+4915112345678', 'Termin vereinbaren', now()::text, now()::text, 600, 'telnyx')`;
const SCHREIBEN_ANHALTEN = "LOCK TABLE anruf_telnyx_kosten IN SHARE MODE";
const KOSTEN_SQL = "SELECT bein, kosten_mikro_usd::float8 AS kosten FROM anruf_telnyx_kosten WHERE call_id = $1";
const RUMPF = JSON.stringify({
  data: {
    id: "evt-9957-zwei-server",
    event_type: "call.cost",
    payload: { call_control_id: "cc_a", status: "success", total_cost: "0.0421", cost_parts: [{ call_part: "sip-trunking", cost: "0.0421", currency: "USD" }] },
  },
});

async function meldeKosten(instanz, signer, gesendetUm) {
  const zeitstempel = String(gesendetUm);
  const antwort = await abrufMitFrist(`${instanz.localUrl}/voice/vorspann?callId=${ANRUF}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "telnyx-timestamp": zeitstempel,
      "telnyx-signature-ed25519": signer.sign(zeitstempel, RUMPF),
    },
    body: RUMPF,
  });
  return antwort.status;
}

test("Kommt dieselbe Kostenmeldung gleichzeitig bei zwei Servern an, zählt der Betrag einmal und beide nehmen sie an", GRENZE, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const signer = makeTelnyxSigner();
  const env = { SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: signer.publicKeyBase64 };

  await mitZweiHermesAufPostgres(t, { env }, async ({ a, b, db, sql }) => {
    await sql(ANRUF_ANLEGEN, [ANRUF, BOOTSTRAP_TENANT_ID]);
    const sperren = await sperrAenderungen(t, db.adresse);
    const jetzt = nowSeconds();

    await sql("BEGIN");
    await sql(SCHREIBEN_ANHALTEN);
    const antworten = Promise.all([meldeKosten(a, signer, jetzt), meldeKosten(b, signer, jetzt - 1)]);
    await bisWartende(t, { sperren }, 2);
    await sql("COMMIT");

    assert.deepEqual(await antworten, [HTTP_OK, HTTP_OK]);
    assert.deepEqual((await sql(KOSTEN_SQL, [ANRUF])).rows, [{ bein: "cc_a", kosten: 42_100 }]);
  });
});

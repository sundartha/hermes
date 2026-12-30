import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { starteErfolgreicheAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { TELNYX_TEST_OWNER_NUMBER, placeCall, postTelnyxIncoming } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const HTTP_OK = 200;
const EINGEHENDER_ANRUF = "CAkostenprofil";

const umgebung = {};

before(async () => {
  umgebung.anbieter = await starteErfolgreicheAttrappe("kv22", [BOOTSTRAP_TENANT_ID]);
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: { ...umgebung.anbieter.env, SKIP_TWILIO_SIGNATURE_CHECK: "true" },
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  await umgebung.srv.uhr.anhalten();
});

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.anbieter?.close();
});

test("Ein eingehender Anruf steht mit dem Kostenprofil seines Wegs in der Datenbank: Telnyx eingehend, ElevenLabs spricht", async () => {
  const { srv } = umgebung;
  const antwort = await postTelnyxIncoming(srv, { callSid: EINGEHENDER_ANRUF, to: TELNYX_TEST_OWNER_NUMBER.e164 });
  assert.equal(antwort.status, HTTP_OK);
  const { rows } = await srv.sql("SELECT cost_profile FROM call WHERE twilio_sid = $1", [EINGEHENDER_ANRUF]);
  assert.deepEqual(rows, [{ cost_profile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI }]);
});

test("Der Start eines ausgehenden Anrufs bucht weder Kosten noch ein Nutzungsereignis", async () => {
  const { srv } = umgebung;
  const gebucht = async () => {
    const { usage } = await srv.leseSpeicher();
    const { rows: nutzungsereignisse } = await srv.sql("SELECT id, quantity, cost_cents FROM usage_event ORDER BY id");
    return { kostenCent: usage.owner.costCents, nutzungsereignisse };
  };
  const vorher = await gebucht();

  const antwort = await placeCall(srv);
  assert.equal(antwort.status, HTTP_OK, await antwort.text());

  assert.deepEqual(await gebucht(), vorher);
});

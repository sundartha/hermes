import { test } from "node:test";
import assert from "node:assert/strict";
import {
  seedState,
  TELNYX_TEST_SIGNATURE_HEADERS,
} from "../helpers.js";
import { gesprocheneSaetze } from "../helpers/gesprochene-saetze.js";
import { LOCALES } from "../../src/i18n/locales.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const HTTP_OK = 200;
const EIGENE_NUMMER = "+33123456789";
const ANRUFER = "+4915112345678";
const INHABER = "Jonas Beispiel";

const seedNummerFr = () =>
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: INHABER }],
    numbers: [
      {
        ...vorspannSeedNummer({ tenantId: BOOTSTRAP_TENANT_ID, nummer: EIGENE_NUMMER, id: "num_owner" }),
        country: "FR",
      },
    ],
  });

test("5986-4a: Eingehender Anruf an eine franzoesische Nummer startet auf en, auch die Ansage bei einem Ausfall von ElevenLabs ist englisch", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { ALLOWED_NUMBERS: ANRUFER }, seed: seedNummerFr() });
  try {
    const antwort = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
      method: "POST",
      body: new URLSearchParams({ CallSid: "CA5986four", From: ANRUFER, To: EIGENE_NUMMER }),
    });
    assert.equal(antwort.status, HTTP_OK);
    const eingehend = (await srv.leseSpeicher()).calls.find((call) => call.direction === "inbound");
    assert.equal(eingehend.language, "en", "eingehender Anruf startet auf Englisch");

    const rueckfall = await abrufMitFrist(`${srv.localUrl}/voice/el-rueckfall?callId=${eingehend.id}&quelle=dial_ende`, {
      method: "POST",
      headers: TELNYX_TEST_SIGNATURE_HEADERS,
      body: new URLSearchParams({ CallSid: `rueckfall-${eingehend.id}` }),
    });
    assert.deepEqual(gesprocheneSaetze(await rueckfall.text()), [LOCALES.en.inboundFehlersatz(INHABER)]);
  } finally {
    await srv.stop();
  }
});

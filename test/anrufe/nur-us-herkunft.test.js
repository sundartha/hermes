import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState, EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const HTTP_OK = 200;
const HEIMATZIEL = "+4915112345678";
const AUFTRAG = "Termin vereinbaren";
const US_ABSENDER = "+12025550141";
const MANDANT_US = "t_herkunft_us";
const SERVER_ENV = Object.freeze({
  ...EL_OUTBOUND_BOOT_ENV,
  VOICE_TARIFF_DEFAULT_CENTS: "30",
  VOICE_TARIFF_DOMESTIC_CENTS: "30",
});

const deutscherMandant = (id) => ({
  id,
  status: "active",
  kycLevel: "card",
  ownerName: "Eve Example",
  country: "DE",
  ...kontingentSaat(),
});

const nummer = (felder) => ({
  provider: "telnyx",
  status: "active",
  providerNumberId: null,
  providerAgentPhoneNumberId: "phnum_h2t1_1",
  ...felder,
});

function startMit(mandanten, nummern) {
  return starteHermesAufTestdatenbank({
    seed: seedState({
      tenants: mandanten.map(deutscherMandant),
      numbers: nummern,
      profiles: Object.fromEntries(mandanten.map((id) => [id, { maxCallsPerHour: 100 }])),
    }),
    env: { ...SERVER_ENV, ...vorspannMandantenUmgebung(mandanten) },
  });
}

async function anrufen(srv, tenantId) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Tenant": tenantId },
    body: JSON.stringify({ to: HEIMATZIEL, objective: AUFTRAG, opening_sentence: `Es geht um Folgendes: ${AUFTRAG}.` }),
  });
  return { status: res.status, body: await res.json() };
}

test("Ein Kunde aus Deutschland mit eigener US-Nummer darf eine deutsche Nummer anrufen", async () => {
  const srv = await startMit(
    [MANDANT_US],
    [nummer({ id: "num_h_us", tenantId: MANDANT_US, e164: US_ABSENDER })],
  );
  try {
    const { status, body } = await anrufen(srv, MANDANT_US);
    assert.equal(status, HTTP_OK, JSON.stringify(body));
  } finally {
    await srv.stop();
  }
});

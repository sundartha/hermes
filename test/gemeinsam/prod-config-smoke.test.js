import { test } from "node:test";
import assert from "node:assert/strict";
import { anthropicAttrappe, placeCall } from "../helpers.js";
import { RENDER_ENV, divergentGateKeys, prodEnv } from "../prod-env.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { beobachterUmgebung, pruefeNurLokal } from "../gemeinsam/netz-beobachtung.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { makeTelnyxSigner, vorspannUmgebung } from "../anrufe/el-bein-attrappe.js";
import { starteAnrufstartAttrappe } from "../anrufe/elevenlabs-anrufstart-attrappe.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const TARGET_DOMESTIC = "+4915112345678";
const TARGET_INTERNATIONAL = "+12025550143";

async function starteAnbieter(t) {
  const attrappe = await starteAnrufstartAttrappe({ t });
  t.after(() => attrappe.schliessen());
  const env = {
    ...vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "prod" }),
    ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
    TELNYX_SIP_TRUNK_CONNECTION_ID: "trunk_prod",
  };
  return { attrappe, env };
}

test("Produktionskonfiguration (GAP-33) Meta: prodEnv() setzt jeden in BASE_ENV neutralisierten Gate-Schluessel auf den ausgelieferten Wert", () => {
  const env = prodEnv();
  const uncovered = divergentGateKeys().filter((key) => env[key] !== RENDER_ENV[key]);
  assert.deepEqual(
    uncovered,
    [],
    `Diese Env-Vars sind in BASE_ENV neutralisiert und live scharf gestellt, ` +
      `ohne dass ein Lauf sie auf den ausgelieferten Wert setzt: ${uncovered.join(", ")}`,
  );
});

test("Produktionskonfiguration (GAP-33): der Server bootet unter den ausgelieferten Live-Werten", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: prodEnv() });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200, "Boot unter ausgelieferten Werten muss /healthz bedienen");
  } finally {
    await srv.stop();
  }
});

for (const [ort, ziel] of [
  ["Inland", TARGET_DOMESTIC],
  ["Ausland", TARGET_INTERNATIONAL],
]) {
  test(`Produktionskonfiguration (GAP-33): Einen Anruf ins ${ort} nimmt Hermes unter ausgelieferten Werten an, und ElevenLabs wählt ihn, nicht Telnyx`, async (t) => {
    const { attrappe, env } = await starteAnbieter(t);
    const srv = await starteHermesAufTestdatenbank({ env: { ...prodEnv(), ...env } });
    try {
      const res = await placeCall(srv, ziel);
      assert.equal(res.status, 200, await res.text());
      assert.deepEqual(
        {
          elevenLabsWaehlt: attrappe.elevenLabsAuftraege().map((auftrag) => auftrag.to_number),
          telnyxWaehlt: attrappe.telnyxWahlen().map((auftrag) => auftrag.to),
        },
        { elevenLabsWaehlt: [ziel], telnyxWaehlt: [] },
      );
    } finally {
      await srv.stop();
    }
  });
}

test("Produktionskonfiguration: ein angenommener Auftrag spricht unter ausgelieferten Werten mit eingeschaltetem Briefing nur Ziele auf diesem Rechner an", async (t) => {
  const beobachter = beobachterUmgebung();
  const { env } = await starteAnbieter(t);
  const anfragenVorher = anthropicAttrappe.anfragen();
  const srv = await starteHermesAufTestdatenbank({ env: { ...prodEnv({ PRECALL_BRIEFING_ENABLED: "true" }), ...env, ...beobachter.env } });
  try {
    const res = await placeCall(srv, TARGET_DOMESTIC);
    assert.equal(res.status, 200, await res.text());
  } finally {
    await srv.stop();
  }
  pruefeNurLokal(beobachter.eintraege());
  assert.ok(
    anthropicAttrappe.anfragen() > anfragenVorher,
    "Das Briefing vor dem Anruf lief nicht, der Test sieht damit den Aufruf des Sprachmodells nicht",
  );
});

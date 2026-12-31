import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { anthropicAttrappe, placeCall } from "../helpers.js";
import { prodEnv } from "../prod-env.js";
import { beobachterUmgebung, pruefeNurLokal } from "../gemeinsam/netz-beobachtung.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { makeTelnyxSigner, vorspannUmgebung } from "../anrufe/el-bein-attrappe.js";
import { starteAnrufstartAttrappe } from "../anrufe/elevenlabs-anrufstart-attrappe.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const TARGET_DOMESTIC = "+4915112345678";
const TARGET_INTERNATIONAL = "+12025550143";

async function starteAnbieter(t) {
  const attrappe = await starteAnrufstartAttrappe({ t });
  const env = {
    ...vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "prod" }),
    ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
    TELNYX_SIP_TRUNK_CONNECTION_ID: "trunk_prod",
  };
  return { attrappe, env };
}

describe("Produktionskonfiguration (GAP-33)", () => {
  let attrappe;
  let srv;

  before(async (t) => {
    const anbieter = await starteAnbieter(t);
    attrappe = anbieter.attrappe;
    srv = await starteHermesAufTestdatenbank({ env: { ...prodEnv(), ...anbieter.env } });
  });
  after(async () => {
    await srv?.stop();
    await attrappe?.schliessen();
  });

  for (const [ort, ziel] of [
    ["Inland", TARGET_DOMESTIC],
    ["Ausland", TARGET_INTERNATIONAL],
  ]) {
    test(`Produktionskonfiguration (GAP-33): Einen Anruf ins ${ort} nimmt Hermes unter ausgelieferten Werten an, und ElevenLabs wählt ihn, nicht Telnyx`, async () => {
      const res = await placeCall(srv, ziel);
      assert.equal(res.status, 200, await res.text());
      const anZiel = (nummern) => nummern.filter((nummer) => nummer === ziel);
      assert.deepEqual(
        {
          elevenLabsWaehlt: anZiel(attrappe.elevenLabsAuftraege().map((auftrag) => auftrag.to_number)),
          telnyxWaehlt: anZiel(attrappe.telnyxWahlen().map((auftrag) => auftrag.to)),
        },
        { elevenLabsWaehlt: [ziel], telnyxWaehlt: [] },
      );
    });
  }
});

test("Produktionskonfiguration: ein angenommener Auftrag spricht unter ausgelieferten Werten mit eingeschaltetem Briefing nur Ziele auf diesem Rechner an", async (t) => {
  const beobachter = beobachterUmgebung();
  const { attrappe, env } = await starteAnbieter(t);
  t.after(() => attrappe.schliessen());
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

import { test } from "node:test";
import assert from "node:assert/strict";
import { elevenlabsNummern } from "../../src/nummern/eingang.ts";

const EL = { apiKey: "xi_test_key", apiBase: "https://api.elevenlabs.io", agentId: "agent_x" };
const INBOUND = {
  sipUser: "sip_user_test",
  sipPassword: "p".repeat(32),
  initWebhookToken: "t".repeat(32),
  scope: "x",
};
const KONFIG = {
  provisioning: { provisioningEnabled: true },
  voice: { elevenLabsOutbound: EL, elevenLabsInbound: INBOUND },
};
const NUMMER = { id: "n_1", e164: "+493012345678", providerAgentPhoneNumberId: "phnum_1" };

const antwortet = (status) => async () => new Response("{}", { status });
const netzfehler = async () => {
  throw new Error("Netz weg");
};
const nurSchreibenScheitert = (url, init) => antwortet(init.method === "PATCH" ? 502 : 200)();

function mitAnbieter(t, anbieter) {
  t.mock.method(globalThis, "fetch", anbieter);
  t.mock.method(console, "warn", () => {});
}

for (const { fall, anbieter, erwartet } of [
  { fall: "nimmt der Anbieter an", anbieter: antwortet(200), erwartet: { accepted: true, status: 200 } },
  { fall: "kennt der Anbieter nicht (404)", anbieter: antwortet(404), erwartet: { accepted: false, status: 404 } },
  { fall: "erreicht den Anbieter nicht", anbieter: netzfehler, erwartet: { accepted: false, status: null } },
]) {
  test(`Löschen einer Registrierung ${fall}: accepted ist ${erwartet.accepted}, status ${erwartet.status}`, async (t) => {
    mitAnbieter(t, anbieter);
    assert.deepEqual(await elevenlabsNummern().sipRegistrarWennAktiv(KONFIG).removeRegistration("phnum_9"), erwartet);
  });
}

for (const { fall, anbieter, beleg } of [
  { fall: "antwortet der Anbieter 500", anbieter: antwortet(500), beleg: "unbekannt" },
  { fall: "ist der Anbieter nicht erreichbar", anbieter: netzfehler, beleg: "unbekannt" },
  { fall: "lehnt der Anbieter nur das Schreiben ab und zeigt den alten Stand", anbieter: nurSchreibenScheitert, beleg: "abweichung" },
]) {
  test(`Zugang der Leitung schreiben, dabei ${fall}: der Beleg ist ${beleg}, ohne Wurf`, async (t) => {
    mitAnbieter(t, anbieter);
    assert.equal(await elevenlabsNummern().inboundTrunkSchreiberWennErlaubt(KONFIG).ensureInboundTrunk(NUMMER), beleg);
  });
}

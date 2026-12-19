import assert from "node:assert/strict";
import { test } from "node:test";

import { innereienBefunde, neueBefunde } from "../helpers/karten-innereien.js";

const REGISTRY = /src\/elevenlabs\/registry\.[jt]s/;

for (const [datei, ziel] of [
  ["src/routes/probe.ts", "src/elevenlabs/outbound.js"],
  ["src/telephony/probe.js", "src/elevenlabs/outbound-vorspann.ts"],
  ["src/worker/probe.js", "src/elevenlabs/nummern-registrierung.ts"],
]) {
  test(`SG-ELEVENLABS-PORT Import von ${ziel} aus ${datei} ist ein Befund in innereien der Bausteinkarte`, () => {
    const befunde = innereienBefunde(datei, ziel);
    assert.equal(befunde.length, 1, `${datei} → ${ziel} muss einen innereien-Befund der Karten-Prüfung ergeben`);
    assert.match(befunde[0], REGISTRY);
  });
}

test("Import von outbound.js innerhalb von src/elevenlabs/ bleibt erlaubt", () => {
  assert.deepEqual(neueBefunde([{ von: "src/elevenlabs/probe.ts", nach: "src/elevenlabs/outbound.js" }]), []);
});

test("Der Nummern-Port liefert Registrar und Trunk-Schreiber nur bei eingeschalteter Bereitstellung", async () => {
  const { elevenlabsNummern } = await import("../../src/elevenlabs/nummern-port.ts");
  const port = elevenlabsNummern();
  assert.equal(port.sipRegistrarWennAktiv({ provisioning: { provisioningEnabled: false } }), undefined);
  assert.equal(typeof port.inboundTrunkSchreiberWennErlaubt, "function");
});

test("Der Outbound-Port reicht Antwortgrund, Sprachwahl und Ende-Zeitpunkt des Anrufstarts durch", async () => {
  const { elevenlabsOutbound } = await import("../../src/elevenlabs/registry.ts");
  const port = elevenlabsOutbound();
  assert.equal(port.ANSWERED_REASON_NOT_ANSWERED, "call_duration_secs_zero_not_answered");
  assert.equal(Object.hasOwn(port, "ELEVENLABS_PROVIDER_MAX_DURATION_S"), false, "der Port fuehrt keinen eigenen Dauer-Deckel des Anbieters mehr");
  assert.equal(typeof port.callLocaleOf, "function");
  assert.equal(typeof port.endeZeitpunktFuer, "function");
});

test("Der Outbound-Port bietet keinen eigenen Ende-Schreiber an, ein Anrufende entsteht nur ueber beendeAnruf", async () => {
  const { elevenlabsOutbound } = await import("../../src/elevenlabs/registry.ts");
  const port = elevenlabsOutbound();
  assert.equal(Object.hasOwn(port, "endeSchreiberFuer"), false, "der ElevenLabs-Port darf endeSchreiberFuer nicht mehr durchreichen: das Ende beschreibt der Aufrufer als Angabe an beendeAnruf");
});

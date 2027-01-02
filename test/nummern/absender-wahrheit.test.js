import test from "node:test";
import assert from "node:assert/strict";

import { FROM_SOURCE } from "../../src/begriffe/ausgehender-anruf.ts";
import { createCall, makeDefaultState, recordActualSender } from "../gemeinsam/anrufzustand.js";
import { BOOTSTRAP_TENANT_ID as BOOTSTRAP, makePgTestStore } from "../pg-helpers.js";

const { store } = await makePgTestStore();

async function ausDerDatenbank(callId) {
  await store.schreibvorgaengeAbwarten();
  return store.leseCallAusDatenbank(callId);
}

const ANGERUFENER = "+4915005550002";
const HERMES_NUMMER = "+18643028341";
const ANDERE_NUMMER = "+15005550001";

for (const { fall, richtung, gemeldet, absender, quelle } of [
  { fall: "eine Nummer, gilt sie als Absender", richtung: "outbound", gemeldet: HERMES_NUMMER, absender: HERMES_NUMMER, quelle: "provider_measured" },
  { fall: "eine andere Nummer als geplant, gilt die gemeldete", richtung: "outbound", gemeldet: ANDERE_NUMMER, absender: ANDERE_NUMMER, quelle: "provider_measured" },
  { fall: "eine maskierte Nummer, bleibt der Absender unbekannt", richtung: "outbound", gemeldet: "***8341", absender: null, quelle: null },
  { fall: "keine Nummer, bleibt der Absender unbekannt", richtung: "outbound", gemeldet: undefined, absender: null, quelle: null },
  { fall: "bei einem eingehenden Anruf eine Nummer, wird sie nicht eingetragen", richtung: "inbound", gemeldet: HERMES_NUMMER, absender: null, quelle: null },
]) {
  test(`Meldet der Anbieter ${fall}, und die geplante Nummer bleibt stehen`, () => {
    const zustand = { ...makeDefaultState(), calls: [] };
    const { id } = createCall(zustand, { direction: richtung, from: HERMES_NUMMER, to: ANGERUFENER, goal: "Termin", tenantId: BOOTSTRAP });
    const { call } = recordActualSender(zustand, id, { e164: gemeldet, source: FROM_SOURCE.PROVIDER_MEASURED });
    assert.deepEqual([call.fromActualE164, call.fromSource, call.from], [absender, quelle, HERMES_NUMMER]);
  });
}

test("T5: set-once - ein zweiter Schreibversuch mit anderem Wert bleibt wirkungslos", async () => {
  const call = store.createCall({ direction: "outbound", from: HERMES_NUMMER, to: ANGERUFENER, goal: "Termin", tenantId: BOOTSTRAP });
  await store.schreibvorgaengeAbwarten();
  store.recordActualSender(call.id, { e164: "+18643028341", source: FROM_SOURCE.PROVIDER_MEASURED });
  store.recordActualSender(call.id, { e164: "+15005550001", source: FROM_SOURCE.TENANT_DID });
  const gespeichert = await ausDerDatenbank(call.id);
  assert.equal(gespeichert.fromActualE164, "+18643028341", "der ERSTE Wert zaehlt");
  assert.equal(gespeichert.fromSource, FROM_SOURCE.PROVIDER_MEASURED);
});

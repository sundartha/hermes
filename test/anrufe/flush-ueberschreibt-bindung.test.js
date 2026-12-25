import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { H7C2B4B2_BINDUNGS_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } from "../pg-helpers.js";

const ABSENDER = "+4930555000630";
const ZIEL = "+4915112349630";
const KONVERSATION = "conv_6303_erste";
const ZUSAMMENFASSUNG = "Termin steht.";
const JETZT_ISO = new Date("2026-01-01T00:00:00.000Z").toISOString();

async function zeileLesen(runner, callId) {
  return runner.withClient(async (client) => {
    await client.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
    const { rows } = await client.query("SELECT elevenlabs_conversation_id, el_bound_at FROM call WHERE id = $1", [callId]);
    return {
      konversation: rows[0].elevenlabs_conversation_id,
      gebunden: rows[0].el_bound_at ? rows[0].el_bound_at.toISOString() : null,
    };
  });
}

async function wartenderAnruf() {
  const { store: erste, runner } = await makePgTestStore();
  const call = erste.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx" });
  Object.assign(call, {
    elevenlabsConversationId: null,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt: JETZT_ISO,
    streamToken: H7C2B4B2_BINDUNGS_TOKEN,
  });
  await erste.persistCall(call.id);
  return { runner, callId: call.id };
}

function runnerMitGehaltenerBestaetigung(runner) {
  let halten = false;
  let freigeben = () => {};
  const tor = new Promise((fertig) => {
    freigeben = fertig;
  });
  let melden = () => {};
  const angehalten = new Promise((fertig) => {
    melden = fertig;
  });
  return {
    runner: {
      withClient: async (arbeit) => {
        if (!halten) return runner.withClient(arbeit);
        halten = false;
        const ergebnis = await runner.withClient(arbeit);
        melden();
        await tor;
        return ergebnis;
      },
    },
    haltenAb: () => {
      halten = true;
    },
    angehalten,
    freigeben: () => freigeben(),
  };
}

test("Ein anderes Schreiben am selben Anruf, das vor der Bestaetigung der Konversation beginnt, setzt die Spalte nicht auf leer zurueck", async () => {
  const { runner, callId } = await wartenderAnruf();
  const gebremst = runnerMitGehaltenerBestaetigung(runner);
  const store = makePgStore(gebremst.runner);
  await store.init();
  const stand = await store.attachActiveCall(callId);
  assert.ok(stand);
  gebremst.haltenAb();
  const bindung = store.bindInboundElConversation(callId, { conversationId: KONVERSATION, nowIso: JETZT_ISO, stand });
  await gebremst.angehalten;
  const ergebnis = store.recordProviderCallResult(callId, { summary: ZUSAMMENFASSUNG });
  gebremst.freigeben();
  assert.equal(await bindung.dauerhaft, true);
  assert.equal((await ergebnis)?.summary, ZUSAMMENFASSUNG);
  assert.deepEqual(await zeileLesen(runner, callId), { konversation: KONVERSATION, gebunden: JETZT_ISO });
});

test("Eine gemeldete Konversation steht nach dem Schreiben in der leeren Spalte", async () => {
  const { runner, callId } = await wartenderAnruf();
  const store = makePgStore(runner);
  await store.init();
  assert.ok(await store.attachActiveCall(callId));
  await store.recordElevenlabsConversationId(callId, KONVERSATION);
  assert.equal((await zeileLesen(runner, callId)).konversation, KONVERSATION);
});

test("Meldet eine Instanz, die den Anruf vor der Bindung gelesen hat, eine andere Konversation, bleiben die gebundene und ihre Bindungszeit in der Datenbank stehen", async () => {
  const { runner, callId } = await wartenderAnruf();
  const veraltet = makePgStore(runner);
  await veraltet.init();
  assert.ok(await veraltet.attachActiveCall(callId));
  const bindende = makePgStore(runner);
  await bindende.init();
  const stand = await bindende.attachActiveCall(callId);
  assert.ok(stand);
  assert.equal(await bindende.bindInboundElConversation(callId, { conversationId: KONVERSATION, nowIso: JETZT_ISO, stand }).dauerhaft, true);
  await veraltet.recordElevenlabsConversationId(callId, "conv_6303_fremde");
  assert.deepEqual(await zeileLesen(runner, callId), { konversation: KONVERSATION, gebunden: JETZT_ISO });
});

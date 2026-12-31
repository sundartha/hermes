import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import express from "express";

import { config } from "../../src/config.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import {
  ELEVENLABS_INIT_PATH,
  INIT_TOKEN_HEADER,
} from "../../src/begriffe/anrufe.ts";
import {
  makeElevenLabsInitWebhookRoutes,
} from "../../src/anrufe/routen/webhooks-elevenlabs-init.ts";
import { H7C2B4B2_BINDUNGS_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const HTTP_OK = 200;
const SPEICHERN_DAUERT_DURCHLAEUFE = 200;
const AGENT_ID = "agent_h5137";
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const KONVERSATION = "conv_h5137_neu";
const ABSENDER = "+4930555000337";
const ZIEL = "+4915112349937";
const GESPRAECHSINHALT = Object.freeze({ marke: "h5137" });
const SPAETER_ISO = "2026-01-01T00:00:05.000Z";
const JETZT_ISO = new Date("2026-01-01T00:00:00.000Z").toISOString();

config.voice.elevenLabsInbound.initWebhookToken = INIT_TOKEN;
config.voice.elevenLabsOutbound.agentId = AGENT_ID;

async function ereignisschleifeDrehen(durchlaeufe) {
  for (let i = 0; i < durchlaeufe; i += 1) await new Promise((weiter) => setImmediate(weiter));
}

function langsamesSpeichern(runner) {
  const zustand = { langsam: false };
  const langsam = {
    withClient: async (arbeit) => {
      if (zustand.langsam) await ereignisschleifeDrehen(SPEICHERN_DAUERT_DURCHLAEUFE);
      return runner.withClient(arbeit);
    },
  };
  return { zustand, langsam };
}

async function konversationInDatenbank(runner, callId) {
  return runner.withClient(async (client) => {
    await client.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
    const { rows } = await client.query("SELECT elevenlabs_conversation_id FROM call WHERE id = $1", [callId]);
    return rows[0].elevenlabs_conversation_id;
  });
}

const initRuf = (url, token = H7C2B4B2_BINDUNGS_TOKEN) =>
  abrufMitFrist(`${url}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN },
    body: JSON.stringify({
      agent_id: AGENT_ID,
      conversation_id: KONVERSATION,
      called_number: ABSENDER,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: token },
    }),
  });

async function mitInitServer(store, lauf) {
  const app = express();
  app.use(express.json());
  app.use(
    makeElevenLabsInitWebhookRoutes({
      store,
      config,
      bridges: { clearDeadlines: () => {} },
      outboundInitInhalt: () => GESPRAECHSINHALT,
      vorspannText: () => "",
    }),
  );
  const server = http.createServer(app);
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  try {
    return await lauf(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}

test("H5137-1: der EL-Init antwortet erst, wenn die Konversations-ID des wartenden Anrufs in der Datenbankzeile steht, auch wenn das Speichern dauert", async () => {
  const { runner } = await makePgTestStore();
  const { zustand, langsam } = langsamesSpeichern(runner);
  const a = makePgStore(langsam);
  await a.init();
  const call = a.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx" });
  Object.assign(call, {
    elevenlabsConversationId: null,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt: JETZT_ISO,
    streamToken: H7C2B4B2_BINDUNGS_TOKEN,
  });
  await a.persistCall(call.id);
  zustand.langsam = true;
  await mitInitServer(a, async (url) => {
    const antwort = await initRuf(url);
    assert.equal(antwort.status, HTTP_OK);
    assert.equal(await konversationInDatenbank(runner, call.id), KONVERSATION);
  });
});

function mitSpeichern(store, speichern) {
  return Object.assign(Object.create(store), {
    bindInboundElConversation: (id, bindung) => {
      const ergebnis = store.bindInboundElConversation(id, bindung);
      return ergebnis.changed ? { ...ergebnis, dauerhaft: speichern(ergebnis) } : ergebnis;
    },
  });
}

function wartendesAnruf(store) {
  const call = store.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx" });
  Object.assign(call, {
    elevenlabsConversationId: null,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt: JETZT_ISO,
    streamToken: H7C2B4B2_BINDUNGS_TOKEN,
  });
  return call;
}

test("H5137-3: haengt fremde, langsame Arbeit in der Speicherkette, antwortet der EL-Init trotzdem mit der gebundenen ID in der Datenbankzeile", async () => {
  const { runner } = await makePgTestStore();
  const sperre = { offen: null };
  const gesperrt = {
    withClient: async (arbeit) => {
      const halten = sperre.offen;
      sperre.offen = null;
      if (halten) await halten.promise;
      return runner.withClient(arbeit);
    },
  };
  const a = makePgStore(gesperrt);
  await a.init();
  const call = wartendesAnruf(a);
  await a.persistCall(call.id);
  const fremd = a.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Fremd", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx" });
  await a.persistCall(fremd.id);
  const halten = Promise.withResolvers();
  sperre.offen = halten;
  const fremdSpeichern = a.addTranscript(fremd.id, "agent", "Guten Tag");
  try {
    await mitInitServer(a, async (url) => {
      const antwort = await initRuf(url);
      assert.equal(antwort.status, HTTP_OK);
      assert.equal(await konversationInDatenbank(runner, call.id), KONVERSATION);
    });
  } finally {
    halten.resolve();
    await fremdSpeichern;
  }
});

test("H5137-2: schlaegt das Speichern der Konversations-ID fehl, bekommt ElevenLabs trotzdem seine Antwort und das Gespraech beginnt", async () => {
  const { store } = await makePgTestStore();
  await store.persistCall(wartendesAnruf(store).id);
  const kaputt = mitSpeichern(store, () => Promise.reject(new Error("Datenbank weg")));
  await mitInitServer(kaputt, async (url) => {
    const antwort = await initRuf(url);
    assert.equal(antwort.status, HTTP_OK);
    assert.equal((await antwort.json()).marke, GESPRAECHSINHALT.marke);
  });
});

test("H5137-4: speichert die Datenbank die Konversations-ID nicht innerhalb einer Sekunde, bekommt ElevenLabs dann trotzdem seine Antwort", async (t) => {
  const { store } = await makePgTestStore();
  await store.persistCall(wartendesAnruf(store).id);
  const speichernBegonnen = Promise.withResolvers();
  const haengt = mitSpeichern(store, () => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    speichernBegonnen.resolve();
    return new Promise(() => {});
  });
  await mitInitServer(haengt, async (url) => {
    const antwort = initRuf(url);
    await speichernBegonnen.promise;
    t.mock.timers.tick(999);
    await ereignisschleifeDrehen(SPEICHERN_DAUERT_DURCHLAEUFE);
    assert.equal(await Promise.race([antwort, "wartet noch"]), "wartet noch", "eine Millisekunde vor Ablauf wartet Hermes noch auf die Datenbank");
    t.mock.timers.tick(1);
    t.mock.timers.reset();
    assert.equal((await antwort).status, HTTP_OK);
  });
});

test("H5137-7: das gezielte Speichern hinterlaesst auf der Leitung keinen Mandanten", async () => {
  const FREMDER_MANDANT = "tenant_h5137_fremd";
  const { store, runner } = await makePgTestStore();
  await legeMandantAn(store, FREMDER_MANDANT);
  assert.equal(await store.ensureTenant(FREMDER_MANDANT), true);
  const call = store.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: FREMDER_MANDANT, provider: "telnyx" });
  Object.assign(call, {
    elevenlabsConversationId: null,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt: JETZT_ISO,
    streamToken: H7C2B4B2_BINDUNGS_TOKEN,
  });
  await store.persistCall(call.id);
  await runner.withClient((client) => client.query("SELECT set_config('app.current_tenant', '', false)"));
  await store.bindInboundElConversation(call.id, { conversationId: KONVERSATION, nowIso: JETZT_ISO, stand: await store.leseCall(call.id) }).dauerhaft;
  const mandant = await runner.withClient(async (client) => {
    const { rows } = await client.query("SELECT current_setting('app.current_tenant', true) AS mandant");
    return rows[0].mandant;
  });
  assert.equal(mandant, "");
});

test("H5137-8: meldet ElevenLabs dieselbe Konversation noch einmal, gilt sie weiter, und Hermes speichert nichts neu", async () => {
  const { store, runner } = await makePgTestStore();
  const { id } = wartendesAnruf(store);
  await store.persistCall(id);
  await store.bindInboundElConversation(id, { conversationId: KONVERSATION, nowIso: JETZT_ISO, stand: await store.leseCall(id) }).dauerhaft;

  const { bound, changed, dauerhaft } = store.bindInboundElConversation(id, { conversationId: KONVERSATION, nowIso: SPAETER_ISO, stand: await store.leseCall(id) });
  await dauerhaft;

  assert.deepEqual({ bound, changed }, { bound: true, changed: false });
  assert.equal(await konversationInDatenbank(runner, id), KONVERSATION);
  assert.equal((await store.leseCall(id)).elBoundAt, JETZT_ISO, "der Zeitpunkt der ersten Meldung bleibt");
});

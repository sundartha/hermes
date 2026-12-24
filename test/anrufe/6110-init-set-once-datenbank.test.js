import assert from "node:assert/strict";
import http from "node:http";
import { test, mock } from "node:test";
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
import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_NICHT_GEFUNDEN = 404;
const AGENT_ID = "agent_6110";
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const ABSENDER = "+4930555000610";
const ZIEL = "+4915112349610";
const ERSTE = "conv_6110_erste";
const ZWEITE = "conv_6110_zweite";
const JETZT_ISO = new Date("2026-01-01T00:00:00.000Z").toISOString();
const SPAETER_ISO = new Date("2026-01-01T00:00:05.000Z").toISOString();

config.voice.elevenLabsInbound.initWebhookToken = INIT_TOKEN;
config.voice.elevenLabsOutbound.agentId = AGENT_ID;

async function zeileLesen(runner, callId) {
  return runner.withClient(async (client) => {
    await client.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
    const { rows } = await client.query("SELECT elevenlabs_conversation_id, el_bound_at FROM call WHERE id = $1", [callId]);
    return rows[0];
  });
}

async function zweiInstanzen() {
  const { store: a, runner } = await makePgTestStore();
  const call = a.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx" });
  Object.assign(call, {
    elevenlabsConversationId: null,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt: JETZT_ISO,
    streamToken: H7C2B4B2_BINDUNGS_TOKEN,
  });
  await a.persistCall(call.id);
  const standA = await a.leseCall(call.id);
  const b = makePgStore(runner);
  await b.init();
  const standB = await b.attachActiveCall(call.id);
  assert.ok(standB);
  return { a, b, runner, callId: call.id, standA, standB };
}

test("Die zweite Instanz mit veraltetem Stand ueberschreibt eine gebundene Konversation nicht, auch nicht mit ihrem naechsten Schreibvorgang, und meldet die Bindung als nicht gespeichert", async () => {
  const { a, b, runner, callId, standA, standB } = await zweiInstanzen();
  assert.equal(await a.bindInboundElConversation(callId, { conversationId: ERSTE, nowIso: JETZT_ISO, stand: standA }).dauerhaft, true);
  const zweite = b.bindInboundElConversation(callId, { conversationId: ZWEITE, nowIso: SPAETER_ISO, stand: standB });
  assert.equal(zweite.changed, true);
  assert.equal(await zweite.dauerhaft, false);
  const gelesen = await b.leseCall(callId);
  assert.deepEqual(
    { id: gelesen.elevenlabsConversationId, gebunden: gelesen.elBoundAt },
    { id: ERSTE, gebunden: JETZT_ISO },
  );
  await b.recordCallControlId(callId, "cc_spaeter");
  assert.deepEqual(
    { id: (await zeileLesen(runner, callId)).elevenlabs_conversation_id, gebunden: (await zeileLesen(runner, callId)).el_bound_at.toISOString() },
    { id: ERSTE, gebunden: JETZT_ISO },
  );
});

test("Dieselbe Konversation ein zweites Mal in der Datenbank gilt als gespeichert", async () => {
  const { a, b, runner, callId, standA, standB } = await zweiInstanzen();
  assert.equal(await a.bindInboundElConversation(callId, { conversationId: ERSTE, nowIso: JETZT_ISO, stand: standA }).dauerhaft, true);
  assert.equal(await b.bindInboundElConversation(callId, { conversationId: ERSTE, nowIso: SPAETER_ISO, stand: standB }).dauerhaft, true);
  assert.equal((await zeileLesen(runner, callId)).el_bound_at.toISOString(), JETZT_ISO);
});

test("Ein beendeter Anruf ohne andere Konversation lehnt die Bindung nicht ab", async () => {
  const { a, runner, callId, standA } = await zweiInstanzen();
  await runner.withClient(async (client) => {
    await client.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
    await client.query("UPDATE call SET status = 'completed' WHERE id = $1", [callId]);
  });
  assert.equal(await a.bindInboundElConversation(callId, { conversationId: ERSTE, nowIso: JETZT_ISO, stand: standA }).dauerhaft, true);
});

test("Ein anderer Schreibvorgang der abgelehnten Instanz, ausgeloest waehrend das bedingte UPDATE noch wartet, schreibt die fremde Konversation nicht in die Datenbank", async () => {
  const { a, runner, callId, standA } = await zweiInstanzen();
  let halten = false;
  let freigeben;
  const tor = new Promise((fertig) => {
    freigeben = fertig;
  });
  const angehalten = Promise.withResolvers();
  const gebremst = {
    withClient: (arbeit) => {
      if (!halten) return runner.withClient(arbeit);
      halten = false;
      angehalten.resolve();
      return tor.then(() => runner.withClient(arbeit));
    },
  };
  const b = makePgStore(gebremst);
  await b.init();
  const standB = await b.attachActiveCall(callId);
  assert.ok(standB);
  assert.equal(await a.bindInboundElConversation(callId, { conversationId: ERSTE, nowIso: JETZT_ISO, stand: standA }).dauerhaft, true);
  halten = true;
  const zweite = b.bindInboundElConversation(callId, { conversationId: ZWEITE, nowIso: SPAETER_ISO, stand: standB });
  await angehalten.promise;
  const spaeteresSchreiben = b.recordCallControlId(callId, "cc_spaeter");
  freigeben();
  assert.equal(await zweite.dauerhaft, false);
  await spaeteresSchreiben;
  assert.deepEqual(
    { id: (await zeileLesen(runner, callId)).elevenlabs_conversation_id, gebunden: (await zeileLesen(runner, callId)).el_bound_at.toISOString() },
    { id: ERSTE, gebunden: JETZT_ISO },
  );
});

test("Scheitert das Speichern der Bindung, bekommt der Aufrufer den Fehler und kein spaeterer Schreibvorgang schreibt die Bindung nach", async () => {
  const { runner, callId } = await zweiInstanzen();
  let ausfallen = false;
  const bruechig = {
    withClient: (arbeit) => {
      if (!ausfallen) return runner.withClient(arbeit);
      ausfallen = false;
      return Promise.reject(new Error("Verbindung weg"));
    },
  };
  const b = makePgStore(bruechig);
  await b.init();
  const stand = await b.attachActiveCall(callId);
  assert.ok(stand);
  ausfallen = true;
  const bindung = b.bindInboundElConversation(callId, { conversationId: ZWEITE, nowIso: JETZT_ISO, stand });
  await assert.rejects(bindung.dauerhaft, /Verbindung weg/);
  await b.recordCallControlId(callId, "cc_spaeter");
  assert.equal(
    (await zeileLesen(runner, callId)).elevenlabs_conversation_id,
    null,
    "eine gescheiterte Bindung darf nicht ueber den naechsten Schreibvorgang in die Zeile kommen",
  );
});

function gegenInit(url, konversation) {
  return abrufMitFrist(`${url}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN },
    body: JSON.stringify({
      agent_id: AGENT_ID,
      conversation_id: konversation,
      called_number: ABSENDER,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: H7C2B4B2_BINDUNGS_TOKEN },
    }),
  });
}

async function mitInitServer(store, lauf) {
  const app = express();
  app.use(express.json());
  app.use(
    makeElevenLabsInitWebhookRoutes({
      store,
      config,
      bridges: { clearDeadlines: () => {} },
      outboundInitInhalt: () => ({ marke: "6110" }),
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

test("Der Init antwortet 404, wenn die Datenbank die Konversation einer anderen Instanz behalten hat", async (t) => {
  const protokoll = [];
  t.mock.method(console, "log", (...teile) => protokoll.push(teile.join(" ")));
  const { a, b, runner, callId, standA } = await zweiInstanzen();
  const dazwischen = Object.create(b);
  dazwischen.bindInboundElConversation = (id, bindung) => {
    const fremd = a.bindInboundElConversation(id, { conversationId: ERSTE, nowIso: JETZT_ISO, stand: standA });
    const eigen = b.bindInboundElConversation(id, bindung);
    return { ...eigen, dauerhaft: fremd.dauerhaft.then(() => eigen.dauerhaft) };
  };
  await mitInitServer(dazwischen, async (url) => {
    assert.equal((await gegenInit(url, ZWEITE)).status, HTTP_NICHT_GEFUNDEN);
  });
  assert.equal((await zeileLesen(runner, callId)).elevenlabs_conversation_id, ERSTE);
  assert.ok(protokoll.some((zeile) => zeile.includes("[el-init] abgelehnt grund=kein_wartender_anruf")));
});

test("Der Init antwortet 200, wenn die Datenbank die eigene Konversation gespeichert hat", async () => {
  const { b, runner, callId } = await zweiInstanzen();
  await mitInitServer(b, async (url) => {
    assert.equal((await gegenInit(url, ZWEITE)).status, HTTP_OK);
  });
  assert.equal((await zeileLesen(runner, callId)).elevenlabs_conversation_id, ZWEITE);
});

test("Der Init antwortet 404, wenn die Zeile nicht in der Datenbank steht", async () => {
  const { b, runner, callId } = await zweiInstanzen();
  await runner.withClient(async (client) => {
    await client.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
    await client.query("DELETE FROM call WHERE id = $1", [callId]);
  });
  await mitInitServer(b, async (url) => {
    assert.equal((await gegenInit(url, ZWEITE)).status, HTTP_NICHT_GEFUNDEN);
  });
});

test("Fehlt die Zeile beim Binden, schreibt kein spaeterer Schreibvorgang die Bindung nach", async () => {
  const { runner } = await makePgTestStore();
  let abgelehnt = true;
  const a = makePgStore({
    withClient: (arbeit) =>
      arbeit({
        query: async (text, params) => {
          if (abgelehnt && text.includes("INSERT INTO call\n")) throw new Error("Anruf abgelehnt");
          return runner.withClient((echt) => echt.query(text, params));
        },
        exec: (sql) => runner.withClient((echt) => echt.exec(sql)),
      }),
  });
  await a.init();
  const meldung = mock.method(console, "error", () => {});
  const call = a.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx" });
  Object.assign(call, { elevenlabsConversationId: null, costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI, answeredAt: JETZT_ISO, streamToken: H7C2B4B2_BINDUNGS_TOKEN });
  await assert.rejects(a.persistCall(call.id), /Anruf abgelehnt/);
  meldung.mock.restore();
  assert.equal(await a.bindInboundElConversation(call.id, { conversationId: ZWEITE, nowIso: JETZT_ISO, stand: call }).dauerhaft, true);
  abgelehnt = false;
  await a.recordCallControlId(call.id, "cc_spaeter");
  assert.equal(
    (await zeileLesen(runner, call.id))?.elevenlabs_conversation_id ?? null,
    null,
    "eine Bindung ohne Zeile darf nicht ueber den naechsten Schreibvorgang in die Datenbank kommen",
  );
});

test("Ist der Anruf beendet, schreibt kein spaeterer Schreibvorgang die Bindung nach", async () => {
  const { a, runner, callId, standA } = await zweiInstanzen();
  await runner.withClient(async (client) => {
    await client.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
    await client.query("UPDATE call SET status = 'completed' WHERE id = $1", [callId]);
  });
  assert.equal(await a.bindInboundElConversation(callId, { conversationId: ERSTE, nowIso: JETZT_ISO, stand: standA }).dauerhaft, true);
  await a.recordCallControlId(callId, "cc_spaeter");
  assert.equal(
    (await zeileLesen(runner, callId)).elevenlabs_conversation_id,
    null,
    "die Bindung eines beendeten Anrufs darf nicht ueber den naechsten Schreibvorgang in die Zeile kommen",
  );
});

test("Hat das bedingte UPDATE die Bindung geschrieben, folgt kein weiterer Datenbankzugriff", async () => {
  const { runner, callId } = await zweiInstanzen();
  let zugriffe = 0;
  const zaehlend = {
    withClient: (arbeit) => {
      zugriffe += 1;
      return runner.withClient(arbeit);
    },
  };
  const b = makePgStore(zaehlend);
  await b.init();
  const stand = await b.attachActiveCall(callId);
  assert.ok(stand);
  const vorher = zugriffe;
  assert.equal(await b.bindInboundElConversation(callId, { conversationId: ZWEITE, nowIso: JETZT_ISO, stand }).dauerhaft, true);
  await b.schreibvorgaengeAbwarten();
  assert.equal(zugriffe - vorher, 1);
});

async function beendeterAnrufMitErsterBindung() {
  const lage = await zweiInstanzen();
  assert.equal(await lage.a.bindInboundElConversation(lage.callId, { conversationId: ERSTE, nowIso: JETZT_ISO, stand: lage.standA }).dauerhaft, true);
  await lage.runner.withClient(async (client) => {
    await client.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
    await client.query("UPDATE call SET status = 'completed' WHERE id = $1", [lage.callId]);
  });
  return lage;
}

test("Ein beendeter Anruf, der in der Datenbank schon dieselbe Konversation haelt, lehnt die erneute Bindung nicht ab", async () => {
  const { b, runner, callId, standB } = await beendeterAnrufMitErsterBindung();
  assert.equal(await b.bindInboundElConversation(callId, { conversationId: ERSTE, nowIso: SPAETER_ISO, stand: standB }).dauerhaft, true);
  assert.equal((await zeileLesen(runner, callId)).elevenlabs_conversation_id, ERSTE);
});

test("Eine Bindung auf einen unbekannten Anruf wirft nicht", async () => {
  const { b } = await zweiInstanzen();
  const ergebnis = b.bindInboundElConversation("call_unbekannt_6110", { conversationId: ERSTE, nowIso: JETZT_ISO });
  assert.equal(ergebnis.changed, false);
});

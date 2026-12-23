import { test } from "node:test";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";

import {
  makeDefaultState,
  registerTenant,
  createCall,
  recordCallCostEvidence,
  callCostEvidence,
} from "../../src/store/state-ops.js";
import { REIFE } from "../../src/begriffe/abrechnung.ts";
import {
  recordElevenLabsKostenBelege,
  elBelegBetrag,
  EL_BELEG_ABLEHNUNG,
  EL_BELEG_QUELLE,
} from "../../src/billing/eingang.ts";
import { KOSTENART } from "../../src/begriffe/kostenarten.ts";
import {
  CONVERSATION_DONE_MIT_KOSTEN,
  CONVERSATION_FAILED_INVALID_DESTINATION,
} from "../fixtures/elevenlabs-conversations.js";
import { mitRegistrierterDid } from "../helpers/elevenlabs-anrufstart-attrappe.mjs";
import { BOOTSTRAP_TENANT_ID as BOOTSTRAP, legeMandantAn, makePgStore, makePgTestStore, warteBis } from "../pg-helpers.js";
import { pgliteAenderungen } from "../gemeinsam/pglite-instanz.js";

const B2_ANRUF_1_MIKRO_CENTS = 10_420_301;
const ZWEI_ZEILEN = 2;
const DAUER_SEKUNDEN_BELIEBIG = 10;
const DAUER_SEKUNDEN_KURZ = 5;
const NEGATIVER_TESTBETRAG_USD = -0.5;

const { store: speicher } = await makePgTestStore();

function seedCall() {
  const state = makeDefaultState();
  const tenantId = "t_kv24";
  registerTenant(state, tenantId);
  const call = createCall(state, {
    direction: "outbound",
    from: "+49123",
    to: "+49456",
    tenantId,
  });
  const store = { recordCallCostEvidence: (eingabe) => recordCallCostEvidence(state, eingabe) };
  return { state, store, callId: call.id };
}

function mitLautemWarn(fn) {
  const original = console.warn;
  const zeilen = [];
  console.warn = (...args) => zeilen.push(args.join(" "));
  try {
    fn();
  } finally {
    console.warn = original;
  }
  return zeilen;
}

function elZeile(state, callId) {
  return callCostEvidence(state, callId).find((zeile) => zeile.traeger === KOSTENART.ELEVENLABS_CONVAI);
}
function sipZeile(state, callId) {
  return callCostEvidence(state, callId).find((zeile) => zeile.traeger === KOSTENART.TELNYX_SIP);
}

const metadata = (costFiat, durationSecs) => ({ cost_fiat: costFiat, call_duration_secs: durationSecs });

test("KV2-4 (a): genau eine vorlaeufig-Zeile mit exaktem Mikro-Cent-Integer", () => {
  const { state, store, callId } = seedCall();
  recordElevenLabsKostenBelege({
    store,
    callId,
    conversation: CONVERSATION_DONE_MIT_KOSTEN,
    belegNachreifbar: true,
    erwarteTelnyxSip: true,
    jetzt: () => new Date(),
  });
  const zeile = elZeile(state, callId);
  assert.ok(zeile, "die EL-Zeile muss existieren");
  assert.equal(zeile.betragMikroCents, B2_ANRUF_1_MIKRO_CENTS);
  assert.equal(zeile.waehrung, "USD");
  assert.equal(zeile.reife, REIFE.VORLAEUFIG);
  assert.equal(zeile.quelle, EL_BELEG_QUELLE);
  assert.equal(zeile.belegRef, "conv_6301m0dha17kes9ax95jzx19cvt4");
});

test("KV2-4 (a): die Preisaufschluesselung landet im detail, nicht als eigene Buchungsposten", () => {
  const { state, store, callId } = seedCall();
  recordElevenLabsKostenBelege({
    store,
    callId,
    conversation: CONVERSATION_DONE_MIT_KOSTEN,
    belegNachreifbar: true,
    erwarteTelnyxSip: true,
    jetzt: () => new Date(),
  });
  const zeilen = callCostEvidence(state, callId);
  assert.equal(zeilen.length, ZWEI_ZEILEN, "genau elevenlabs_convai + telnyx_sip, keine dritte");
  assert.deepStrictEqual(elZeile(state, callId).detail, {
    call_duration_secs: 53,
    llm_price: 0.034607,
    platform_price: 0.069596,
    tier: "starter",
    analysis_price: 0,
  });
});

test("KV2-4 (a): die telnyx_sip-Zeile entsteht als erwartet und ohne Betrag", () => {
  const { state, store, callId } = seedCall();
  recordElevenLabsKostenBelege({
    store,
    callId,
    conversation: CONVERSATION_DONE_MIT_KOSTEN,
    belegNachreifbar: true,
    erwarteTelnyxSip: true,
    jetzt: () => new Date(),
  });
  const zeile = sipZeile(state, callId);
  assert.ok(zeile, "die telnyx_sip-Zeile muss existieren");
  assert.equal(zeile.reife, REIFE.ERWARTET);
  assert.equal(zeile.betragMikroCents, null, "nie 0 - nichts ist gemessen");
});

test("KV2-4 (b): fehlendes cost_fiat erzeugt KEINE EL-Zeile, telnyx_sip bleibt", () => {
  const { state, store, callId } = seedCall();
  const conversation = { conversation_id: "conv_ohne_kosten", metadata: {} };
  const zeilen = mitLautemWarn(() =>
    recordElevenLabsKostenBelege({ store, callId, conversation, belegNachreifbar: true, erwarteTelnyxSip: true, jetzt: () => new Date() }),
  );
  assert.equal(elZeile(state, callId), undefined, "keine EL-Zeile");
  assert.ok(sipZeile(state, callId), "telnyx_sip bleibt bestehen");
  assert.equal(zeilen.length, 1, "genau eine WARN-Zeile");
  assert.ok(zeilen[0].includes(EL_BELEG_ABLEHNUNG.FEHLT));
});

test("KV2-4 (b): nicht-numerisches cost_fiat erzeugt KEINE EL-Zeile", () => {
  const { state, store, callId } = seedCall();
  const conversation = { conversation_id: "conv_nan", metadata: metadata("0.05", DAUER_SEKUNDEN_BELIEBIG) };
  const zeilen = mitLautemWarn(() =>
    recordElevenLabsKostenBelege({ store, callId, conversation, belegNachreifbar: true, erwarteTelnyxSip: true, jetzt: () => new Date() }),
  );
  assert.equal(elZeile(state, callId), undefined);
  assert.ok(sipZeile(state, callId));
  assert.ok(zeilen[0].includes(EL_BELEG_ABLEHNUNG.KEIN_FLOAT));
});

test("KV2-4 (b): negatives cost_fiat erzeugt KEINE EL-Zeile", () => {
  const { state, store, callId } = seedCall();
  const conversation = {
    conversation_id: "conv_neg",
    metadata: metadata(NEGATIVER_TESTBETRAG_USD, DAUER_SEKUNDEN_BELIEBIG),
  };
  const zeilen = mitLautemWarn(() =>
    recordElevenLabsKostenBelege({ store, callId, conversation, belegNachreifbar: true, erwarteTelnyxSip: true, jetzt: () => new Date() }),
  );
  assert.equal(elZeile(state, callId), undefined);
  assert.ok(sipZeile(state, callId));
  assert.ok(zeilen[0].includes(EL_BELEG_ABLEHNUNG.NEGATIV));
});

test("KV2-4 (b): 0 bei call_duration_secs > 0 erzeugt KEINE EL-Zeile", () => {
  const { state, store, callId } = seedCall();
  const conversation = { conversation_id: "conv_null_dauer", metadata: metadata(0, DAUER_SEKUNDEN_KURZ) };
  const zeilen = mitLautemWarn(() =>
    recordElevenLabsKostenBelege({ store, callId, conversation, belegNachreifbar: true, erwarteTelnyxSip: true, jetzt: () => new Date() }),
  );
  assert.equal(elZeile(state, callId), undefined);
  assert.ok(sipZeile(state, callId));
  assert.ok(zeilen[0].includes(EL_BELEG_ABLEHNUNG.NULL_BEI_DAUER));
});

test("KV2-4 (b): 0 bei call_duration_secs === 0 erzeugt eine gueltige Zeile mit Betrag 0", () => {
  const { state, store, callId } = seedCall();
  const conversation = { conversation_id: "conv_beide_null", metadata: metadata(0, 0) };
  const zeilen = mitLautemWarn(() =>
    recordElevenLabsKostenBelege({ store, callId, conversation, belegNachreifbar: true, erwarteTelnyxSip: true, jetzt: () => new Date() }),
  );
  const zeile = elZeile(state, callId);
  assert.ok(zeile, "eine Zeile mit Betrag 0 ist gueltig");
  assert.equal(zeile.betragMikroCents, 0);
  assert.equal(zeile.reife, REIFE.VORLAEUFIG);
  assert.equal(zeilen.length, 0, "keine WARN-Zeile");
});

test("KV2-4 (b): 0 bei unbrauchbarer Dauer ist fail-closed", () => {
  const { state, store, callId } = seedCall();
  const conversation = { conversation_id: "conv_dauer_unklar", metadata: metadata(0, "unbekannt") };
  const zeilen = mitLautemWarn(() =>
    recordElevenLabsKostenBelege({ store, callId, conversation, belegNachreifbar: true, erwarteTelnyxSip: true, jetzt: () => new Date() }),
  );
  assert.equal(elZeile(state, callId), undefined);
  assert.ok(zeilen[0].includes(EL_BELEG_ABLEHNUNG.NULL_DAUER_UNKLAR));
});

test("KV2-4 (d): zweiter Aufruf mit derselben callId legt keine zweite Zeile an", () => {
  const { state, store, callId } = seedCall();
  recordElevenLabsKostenBelege({
    store,
    callId,
    conversation: CONVERSATION_DONE_MIT_KOSTEN,
    belegNachreifbar: true,
    erwarteTelnyxSip: true,
    jetzt: () => new Date(),
  });
  recordElevenLabsKostenBelege({
    store,
    callId,
    conversation: CONVERSATION_DONE_MIT_KOSTEN,
    belegNachreifbar: true,
    erwarteTelnyxSip: true,
    jetzt: () => new Date(),
  });
  const zeilen = callCostEvidence(state, callId);
  assert.equal(zeilen.length, ZWEI_ZEILEN, "weiterhin genau zwei Zeilen");
  assert.equal(elZeile(state, callId).betragMikroCents, B2_ANRUF_1_MIKRO_CENTS, "Betrag unveraendert");
});

test("KV2-4 (c): nachreifbar ist eine Einbahnstrasse", () => {
  const { state, store, callId } = seedCall();
  recordElevenLabsKostenBelege({
    store,
    callId,
    conversation: CONVERSATION_DONE_MIT_KOSTEN,
    belegNachreifbar: false,
    erwarteTelnyxSip: true,
    jetzt: () => new Date(),
  });
  assert.equal(elZeile(state, callId).nachreifbar, false);
  recordElevenLabsKostenBelege({
    store,
    callId,
    conversation: CONVERSATION_DONE_MIT_KOSTEN,
    belegNachreifbar: true,
    erwarteTelnyxSip: true,
    jetzt: () => new Date(),
  });
  assert.equal(elZeile(state, callId).nachreifbar, false, "false bleibt false");
});

test("KV2-4 (c): true -> false schlaegt durch", () => {
  const { state, store, callId } = seedCall();
  recordElevenLabsKostenBelege({
    store,
    callId,
    conversation: CONVERSATION_DONE_MIT_KOSTEN,
    belegNachreifbar: true,
    erwarteTelnyxSip: true,
    jetzt: () => new Date(),
  });
  assert.equal(elZeile(state, callId).nachreifbar, true);
  recordElevenLabsKostenBelege({
    store,
    callId,
    conversation: CONVERSATION_DONE_MIT_KOSTEN,
    belegNachreifbar: false,
    erwarteTelnyxSip: true,
    jetzt: () => new Date(),
  });
  assert.equal(elZeile(state, callId).nachreifbar, false);
});

test("KV2-4 (c): die telnyx_sip-Zeile bleibt auch auf dem Abbruchweg nachreifbar", () => {
  const { state, store, callId } = seedCall();
  recordElevenLabsKostenBelege({
    store,
    callId,
    conversation: CONVERSATION_DONE_MIT_KOSTEN,
    belegNachreifbar: false,
    erwarteTelnyxSip: true,
    jetzt: () => new Date(),
  });
  assert.equal(sipZeile(state, callId).nachreifbar, true, "der Riegel gilt NUR dem EL-Beleg");
});

test("KV2-4 (b/PII): eine abgelehnte Antwort schreibt nichts, was ein Transkript enthaelt", () => {
  const { store, callId } = seedCall();
  const conversation = {
    conversation_id: "conv_pii",
    metadata: metadata(undefined, DAUER_SEKUNDEN_BELIEBIG),
    transcript: [{ role: "user", message: "Jonas Beispiel, +49 151 2345678" }],
  };
  const zeilen = mitLautemWarn(() =>
    recordElevenLabsKostenBelege({ store, callId, conversation, belegNachreifbar: true, erwarteTelnyxSip: true, jetzt: () => new Date() }),
  );
  assert.equal(zeilen.length, 1);
  assert.ok(!zeilen[0].includes("Jonas Beispiel"));
  assert.ok(!zeilen[0].includes("2345678"));
});

test("KV2-4: elBelegBetrag ist rein - kein Wurf bei einer leeren/fehlenden metadata", () => {
  assert.deepStrictEqual(elBelegBetrag(undefined), { ablehnung: EL_BELEG_ABLEHNUNG.FEHLT });
  assert.deepStrictEqual(elBelegBetrag({}), { ablehnung: EL_BELEG_ABLEHNUNG.FEHLT });
});

async function ladeOutbound() {
  const { makeElevenLabsOutbound } = await import("../../src/elevenlabs/outbound.js");
  return makeElevenLabsOutbound;
}

const POLL_MS = 5;
const ZEITGRENZE_MS = 120_000;

function testConfig() {
  return {
    voice: {
      elevenLabsOutbound: {
        apiKey: "kv24-test-key",
        agentId: "kv24-agent",
        agentPhoneNumberId: "kv24-phnum",
        apiBase: "https://kv24-test.invalid",
        resultPollMs: POLL_MS,
      },
    },
    telnyx: { telnyxElevenLabs: { voiceId: "kv24-test-stimme" } },
    safety: { fakeOriginateElevenlabs: false },
  };
}

async function outboundFactory(store, terminateAndBillCallOverride) {
  const makeElevenLabsOutbound = await ladeOutbound();
  const { beendeAnruf, ergebnisSchreiben, erzeugeTexte } = await import("../../src/anrufe/eingang.ts");
  return makeElevenLabsOutbound({
    texte: erzeugeTexte(),
    store: mitRegistrierterDid(store, { tenantId: BOOTSTRAP, e164: "+4915005550001" }),
    config: testConfig(),
    beendeAnruf,
    ergebnisSchreiben,
    terminateAndBillCall:
      terminateAndBillCallOverride ||
      (async ({ persistEnd, bill }) => {
        await persistEnd?.();
        await bill?.();
      }),
    billThunk: () => async () => {},
    finishCall: async () => {},
  });
}

async function mitAttrappe({ gespraech }, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => gespraech,
  });
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

const neuerAnruf = () =>
  speicher.createCall({
    direction: "outbound",
    from: "+4915005550001",
    to: "+4915005550002",
    goal: "KV2-4 Beleg pruefen",
    tenantId: BOOTSTRAP,
  });

async function bindeGespraech(outbound, callId, conversationId) {
  speicher.recordElevenlabsConversationId(callId, conversationId);
  await speicher.markAnswered(callId);
  await outbound.abfrageDurchLauf(callId);
}

test("KV2-4 (c): das regulaere Ende markiert nachreifbar=true, reife=vorlaeufig", { timeout: ZEITGRENZE_MS }, async (t) => {
  const call = neuerAnruf();
  const outbound = await outboundFactory(speicher);
  await mitAttrappe(
    { gespraech: CONVERSATION_DONE_MIT_KOSTEN },
    async () => {
      await bindeGespraech(outbound, call.id, CONVERSATION_DONE_MIT_KOSTEN.conversation_id);
      return warteBis(t, { quellen: [pgliteAenderungen] }, () =>
        speicher
          .callCostEvidence(call.id)
          .some((zeile) => zeile.traeger === KOSTENART.ELEVENLABS_CONVAI),
      );
    },
  );
  const zeile = speicher
    .callCostEvidence(call.id)
    .find((zeile) => zeile.traeger === KOSTENART.ELEVENLABS_CONVAI);
  assert.ok(zeile, "die EL-Zeile muss entstanden sein");
  assert.equal(zeile.nachreifbar, true);
  assert.equal(zeile.reife, REIFE.VORLAEUFIG);
  assert.equal(zeile.betragMikroCents, B2_ANRUF_1_MIKRO_CENTS);
});

test("KV2-4 (c): der Abbruchweg markiert nachreifbar=false, reife bleibt vorlaeufig (nicht beleg_strukturell_unbeschaffbar)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const call = neuerAnruf();
  const outbound = await outboundFactory(speicher);
  await mitAttrappe(
    { gespraech: CONVERSATION_DONE_MIT_KOSTEN },
    () => bindeGespraech(outbound, call.id, CONVERSATION_DONE_MIT_KOSTEN.conversation_id),
  );
  await warteBis(t, { quellen: [pgliteAenderungen] }, async () => Boolean((await speicher.leseCall(call.id))?.elevenlabsConversationId));
  await mitAttrappe(
    { gespraech: CONVERSATION_DONE_MIT_KOSTEN },
    () => outbound.endActiveCall(call.id),
  );
  const zeile = speicher
    .callCostEvidence(call.id)
    .find((zeile) => zeile.traeger === KOSTENART.ELEVENLABS_CONVAI);
  assert.ok(zeile, "die EL-Zeile muss auch auf dem Abbruchweg entstehen");
  assert.equal(zeile.nachreifbar, false);
  assert.equal(
    zeile.reife,
    REIFE.VORLAEUFIG,
    "AUSDRUECKLICH nicht beleg_strukturell_unbeschaffbar (Entscheidung Plan-Abschnitt 0)",
  );
  assert.equal(zeile.betragMikroCents, B2_ANRUF_1_MIKRO_CENTS);
});

test("KV2-4 (e): der Belegweg beruehrt weder Gate-Achse noch Erloes-Buch", { timeout: ZEITGRENZE_MS }, async (t) => {
  const call = neuerAnruf();
  await speicher.persistCall(call.id);
  const vorherUsage = JSON.parse(JSON.stringify(await speicher.usageOf(BOOTSTRAP)));
  const outbound = await outboundFactory(speicher);
  await mitAttrappe(
    { gespraech: CONVERSATION_DONE_MIT_KOSTEN },
    async () => {
      await bindeGespraech(outbound, call.id, CONVERSATION_DONE_MIT_KOSTEN.conversation_id);
      return warteBis(t, { quellen: [pgliteAenderungen] }, () =>
        speicher
          .callCostEvidence(call.id)
          .some((zeile) => zeile.traeger === KOSTENART.ELEVENLABS_CONVAI),
      );
    },
  );
  const nachherUsage = JSON.parse(JSON.stringify(await speicher.usageOf(BOOTSTRAP)));
  assert.deepStrictEqual(nachherUsage, vorherUsage, "der Belegweg bucht auf KEINE Gate-/Erloes-Achse");
});

test("KV2-4: Fail-soft - ein Store-Fehler im Belegweg haelt Terminierung/Abrechnung nicht auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const call = neuerAnruf();
  let billGerufen = false;
  const billMeldungen = new EventEmitter();
  const werfendeStore = {
    ...speicher,
    recordCallCostEvidence: () => {
      throw new Error("kv2-4-test-fehler");
    },
  };
  const outbound = await outboundFactory(werfendeStore, async ({ persistEnd, bill }) => {
    await persistEnd?.();
    billGerufen = true;
    billMeldungen.emit("aenderung", "bill");
    await bill?.();
  });
  const zeilen = [];
  const originalError = console.error;
  console.error = (...args) => zeilen.push(args.join(" "));
  try {
    await mitAttrappe(
      { gespraech: CONVERSATION_DONE_MIT_KOSTEN },
      async () => {
        await bindeGespraech(outbound, call.id, CONVERSATION_FAILED_INVALID_DESTINATION.conversation_id);
        return warteBis(t, { quellen: [billMeldungen] }, () => billGerufen);
      },
    );
  } finally {
    console.error = originalError;
  }
  assert.ok(billGerufen, "terminateAndBillCall muss trotz Store-Fehler im Belegweg laufen");
  assert.ok(
    zeilen.some((zeile) => zeile.includes("art=Error")),
    "der Fehler wird geloggt, nicht verschluckt",
  );
});

test("kv2-4 2a: fehlende oder primitive Metadaten sind FEHLT und werfen nicht", () => {
  for (const metadata of [undefined, null, "text", 7, true]) {
    assert.deepEqual(elBelegBetrag(metadata), { ablehnung: EL_BELEG_ABLEHNUNG.FEHLT });
  }
});

test("kv2-4 2a: Nullkosten mit Dauer 0 sind 0, mit Dauer 1 abgelehnt, mit negativer oder krummer Dauer unklar", () => {
  assert.deepEqual(elBelegBetrag({ cost_fiat: 0, call_duration_secs: 0 }), { mikroCents: 0 });
  assert.deepEqual(elBelegBetrag({ cost_fiat: 0, call_duration_secs: 1 }), {
    ablehnung: EL_BELEG_ABLEHNUNG.NULL_BEI_DAUER,
  });
  for (const dauer of [-1, 1.5, "5", null, undefined]) {
    assert.deepEqual(elBelegBetrag({ cost_fiat: 0, call_duration_secs: dauer }), {
      ablehnung: EL_BELEG_ABLEHNUNG.NULL_DAUER_UNKLAR,
    });
  }
});

test("kv2-4 2a: ohne Gespraech wird nichts geschrieben, ohne gueltige Kennung ist belegRef leer", () => {
  const leer = seedCall();
  recordElevenLabsKostenBelege({
    store: leer.store, callId: leer.callId, conversation: null,
    belegNachreifbar: true, erwarteTelnyxSip: false, jetzt: () => new Date(0),
  });
  assert.equal(elZeile(leer.state, leer.callId), undefined);

  const ohneId = seedCall();
  recordElevenLabsKostenBelege({
    store: ohneId.store, callId: ohneId.callId, conversation: { metadata: { cost_fiat: 0.01 } },
    belegNachreifbar: true, erwarteTelnyxSip: false, jetzt: () => new Date(0),
  });
  assert.equal(elZeile(ohneId.state, ohneId.callId).belegRef ?? null, null);

  const mitId = seedCall();
  recordElevenLabsKostenBelege({
    store: mitId.store, callId: mitId.callId,
    conversation: { conversation_id: "conv_abc123", metadata: { cost_fiat: 0.01 } },
    belegNachreifbar: true, erwarteTelnyxSip: false, jetzt: () => new Date(0),
  });
  assert.equal(elZeile(mitId.state, mitId.callId).belegRef, "conv_abc123");
});

test("6759 K9 (9b): der EL-Nachlauf ist erst fertig, wenn beide Belege geschrieben sind", async () => {
  const { state, callId } = seedCall();
  const naechsterDurchlauf = () => new Promise((weiter) => setImmediate(weiter));
  const store = {
    recordCallCostEvidence: async (eingabe) => {
      await naechsterDurchlauf();
      return recordCallCostEvidence(state, eingabe).evidence;
    },
  };

  await recordElevenLabsKostenBelege({
    store,
    callId,
    conversation: CONVERSATION_DONE_MIT_KOSTEN,
    belegNachreifbar: true,
    erwarteTelnyxSip: true,
    jetzt: () => new Date(),
  });

  assert.equal(sipZeile(state, callId)?.reife, REIFE.ERWARTET, "wenn der Nachlauf fertig ist, steht die erwartete SIP-Zeile");
  assert.equal(elZeile(state, callId)?.betragMikroCents, B2_ANRUF_1_MIKRO_CENTS, "wenn der Nachlauf fertig ist, steht der EL-Beleg");
});

test("6759 K9 (9b): der EL-Nachlauf einer Instanz, die den Anruf einer anderen nur gelesen hat, hinterlaesst beide Belege in call_cost_evidence", async () => {
  const mandant = "t_6759_el_nachlauf";
  const { store: a, runner, db } = await makePgTestStore();
  await legeMandantAn(a, mandant);
  await a.ensureTenant(mandant);
  const call = a.createCall({ direction: "outbound", from: "+4930555016759", to: "+4915112356762", goal: "Termin", tenantId: mandant, provider: "telnyx" });
  await a.persistCall(call.id);
  await a.drainFlushes();
  const b = makePgStore(runner);
  await b.init();
  await b.leseCall(call.id);

  await recordElevenLabsKostenBelege({
    store: b,
    callId: call.id,
    conversation: CONVERSATION_DONE_MIT_KOSTEN,
    belegNachreifbar: true,
    erwarteTelnyxSip: true,
    jetzt: () => new Date(),
  });

  await db.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);
  const { rows } = await db.query("SELECT traeger, reife FROM call_cost_evidence WHERE call_id = $1 ORDER BY traeger", [call.id]);
  assert.deepEqual(
    rows,
    [
      { traeger: KOSTENART.ELEVENLABS_CONVAI, reife: REIFE.VORLAEUFIG },
      { traeger: KOSTENART.TELNYX_SIP, reife: REIFE.ERWARTET },
    ],
    "wenn der Nachlauf fertig ist, stehen EL-Beleg und erwartete SIP-Zeile in call_cost_evidence",
  );
});

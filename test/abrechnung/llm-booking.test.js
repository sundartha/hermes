import { test } from "node:test";
import assert from "node:assert/strict";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";

const ANTHROPIC_USAGE = Object.freeze({
  input_tokens: 5,
  cache_creation_input_tokens: 20,
  cache_read_input_tokens: 100,
  output_tokens: 7,
});
const BILLING_MODEL = "claude-haiku-4-5";
const USD_TO_EUR_MICRO = "920000";

const EXPECTED_MICRO_CENTS = 6900;
const EXPECTED_QUANTITY = 132;
const MICRO_CENTS_PER_CENT = 1_000_000;

const GATE_SCALE = 1_000_000;
const EXPECTED_GATE_CENTS = 6900;

const TENANT_ADAPTER = "b4a_adapter";
const TENANT_LEDGER = "b4a_ledger";
const TENANT_GATE = "b4a_gate";

const TENANT_RECHERCHE = "suchgebuehr_recherche";
const TENANT_NACHSCHLAGEN = "suchgebuehr_nachschlagen";

const [, { oeffneFassadeAufTestdatenbank }, { bookLookupSearchFee, bookResearchSearchFee, bookTokenUsage }, { createLlmProvider }] =
  await importNachUmgebung(
    {
      PAYMENT_ENABLED: "true",
      PROVIDER_TO_BUCKET_RATE_MICRO: USD_TO_EUR_MICRO,
      RESEARCH_SEARCH_FEE_CENTS: "7",
      LOOKUP_SEARCH_FEE_CENTS: "9",
    },
    () => import("../../src/config.ts"),
    () => import("../pg-helpers.js"),
    () => import("../../src/billing/eingang.ts"),
    () => import("../../src/elevenlabs/llm/registry.ts"),
  );
const { speicher: store, db } = await oeffneFassadeAufTestdatenbank();
for (const id of [TENANT_ADAPTER, TENANT_LEDGER, TENANT_GATE, TENANT_RECHERCHE, TENANT_NACHSCHLAGEN]) {
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [id]);
  await store.ensureTenant(id);
}

function contractUsage(scale = 1) {
  return {
    inputUncachedTokens: ANTHROPIC_USAGE.input_tokens * scale,
    inputCacheWriteTokens: ANTHROPIC_USAGE.cache_creation_input_tokens * scale,
    inputCacheReadTokens: ANTHROPIC_USAGE.cache_read_input_tokens * scale,
    outputTokens: ANTHROPIC_USAGE.output_tokens * scale,
    estimated: false,
    billingModelId: BILLING_MODEL,
  };
}

async function bookedMicroCents(tenantId) {
  const usage = await store.usageOf(tenantId);
  return usage.costCents * MICRO_CENTS_PER_CENT + usage.costMicroCentsRem;
}

test("B4A-BUCH-2 (Adapter Anthropic): dieselbe Rohantwort ergibt ueber den ECHTEN Adapter denselben Betrag", async () => {
  const provider = createLlmProvider({
    requestTimeoutMs: 1000,
    messagesCreate: async () => ({ content: [], usage: { ...ANTHROPIC_USAGE } }),
  });
  const turn = await provider.complete({ model: BILLING_MODEL, messages: [] });

  assert.equal(turn.usage.estimated, false, "die Antwort meldet Verbrauch - keine Schaetzung");
  await bookTokenUsage({ tenantId: TENANT_ADAPTER, callId: "b4a_call_adapter", usage: turn.usage });

  assert.equal(
    await bookedMicroCents(TENANT_ADAPTER),
    EXPECTED_MICRO_CENTS,
    "die Kette Adapter -> Vertrag -> Buchung ist durchgemessen, nicht nur der Vertrag",
  );
});

const AI_TOKEN_BELEGE_SQL = `SELECT quantity::bigint AS quantity, cost_micro_cents::bigint AS cost_micro_cents FROM usage_event
  WHERE kind = $1 AND tenant_id = $2 ORDER BY id`;

async function aiTokenBelege(tenantId) {
  const { rows } = await db.query(AI_TOKEN_BELEGE_SQL, [USAGE_EVENT_KIND.AI_TOKEN, tenantId]);
  return rows.map((zeile) => ({
    quantity: Number(zeile.quantity),
    costMicroCents: zeile.cost_micro_cents === null ? null : Number(zeile.cost_micro_cents),
  }));
}

test("B4A-BUCH-3 (Ledger-Achse): derselbe Betrag im Stripe-Beleg, die MENGE unveraendert", async () => {
  await bookTokenUsage({ tenantId: TENANT_LEDGER, callId: "b4a_call_ledger", usage: contractUsage() });
  await store.schreibvorgaengeAbwarten();

  const events = await aiTokenBelege(TENANT_LEDGER);
  assert.equal(events.length, 1, "genau ein ai_token-Beleg je Buchung");
  assert.equal(
    events[0].costMicroCents,
    EXPECTED_MICRO_CENTS,
    "Gate und Kundenbeleg lesen DIESELBE Formel",
  );
  assert.equal(
    events[0].quantity,
    EXPECTED_QUANTITY,
    "quantity ist die Stripe-MENGE (Summe aller Sorten) und aendert sich durch B4a NICHT",
  );
});

test("B4A-BUCH-4: der skalierte Betrag steht in GANZEN Cents im Verbrauch", async () => {
  await bookTokenUsage({
    tenantId: TENANT_GATE,
    callId: "b4a_call_gate",
    usage: contractUsage(GATE_SCALE),
  });

  assert.equal(
    (await store.usageOf(TENANT_GATE)).costCents,
    EXPECTED_GATE_CENTS,
    "dieselbe Sortenmischung, um 1e6 skaliert - der Betrag steht in GANZEN Cents",
  );
});

test("Drei Websuchen vor dem Anruf zu je 7 Cent erhöhen den Verbrauch des Kunden um 21 Cent", async () => {
  await bookResearchSearchFee({ tenantId: TENANT_RECHERCHE, callId: null, searches: 3 });

  assert.equal((await store.usageOf(TENANT_RECHERCHE)).costCents, 21);
});

test("Kostet Nachschlagen im Gespräch 9 Cent und eine Websuche vor dem Anruf 7 Cent, erhöht einmal Nachschlagen den Verbrauch um 9 Cent", async () => {
  await bookLookupSearchFee({ tenantId: TENANT_NACHSCHLAGEN, callId: "suchgebuehr_anruf" });

  assert.equal((await store.usageOf(TENANT_NACHSCHLAGEN)).costCents, 9);
});

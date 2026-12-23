import { test } from "node:test";
import assert from "node:assert/strict";
import { DOMESTIC_TEST_NUMBER } from "../helpers.js";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { recordTtsCharacters, aiCostCents } from "../../src/store/state-ops.js";
import { emptyPlatformTtsUsage } from "../../src/store.js";
import { COST_LEDGER_MAP } from "../../src/billing/cost-ledger-map.ts";

const ANSWERED_AT = "2026-01-01T00:00:00.000Z";
const ENDED_AT_PLUS_ONE_MINUTE = "2026-01-01T00:01:00.000Z";
const VOICE_CALL_TO = "+491701234567";
const MONTHLY_RENT_CENTS = 92;
const RESEARCH_FEE_CENTS_FIXTURE = 3;
const LOOKUP_FEE_CENTS_FIXTURE = 4;
const TTS_CHARACTERS_FIXTURE = 42;
const TTS_QUOTA_CFG = Object.freeze({ ttsCharacterQuota: 1000, ttsCharacterQuotaWarnPercent: 75, ttsQuotaCycleAnchorDay: 1 });
const AI_TOKEN_MODEL = "claude-haiku-4-5";
const AI_TOKEN_TURN = Object.freeze({
  inputUncachedTokens: 5,
  inputCacheWriteTokens: 0,
  inputCacheReadTokens: 0,
  outputTokens: 5,
  estimated: false,
  billingModelId: AI_TOKEN_MODEL,
});
const AI_TOKEN_TURNS_COUNT = 3;

const TENANT_VOICE_OUT = "kvp1_voice_out";
const TENANT_VOICE_IN = "kvp1_voice_in";
const TENANT_NUMBER_MONTH = "kvp1_number_month";
const TENANT_AI = "kvp1_ai_token";
const TENANT_RESEARCH = "kvp1_research_fee";

const [
  { config },
  { oeffneFassadeAufPglite },
  { makeMetering },
  { bookTokenUsage, bookResearchSearchFee, bookLookupSearchFee },
] = await importNachUmgebung(
  {
    RESEARCH_SEARCH_FEE_CENTS: String(RESEARCH_FEE_CENTS_FIXTURE),
    LOOKUP_SEARCH_FEE_CENTS: String(LOOKUP_FEE_CENTS_FIXTURE),
  },
  () => import("../../src/config.ts"),
  () => import("../pg-helpers.js"),
  () => import("../../src/billing/eingang.ts"),
  () => import("../../src/billing/eingang.ts"),
);
const { speicher: store, db } = await oeffneFassadeAufPglite();
for (const id of [TENANT_AI, TENANT_RESEARCH]) {
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [id]);
  await store.ensureTenant(id);
}

const BELEG_ABFRAGEN = 1000;

const BELEGE_SQL = "SELECT cost_cents::int AS cost_cents FROM usage_event WHERE kind = $1 AND tenant_id = $2 ORDER BY id";
const ANZAHL_BELEGE_SQL = "SELECT count(*)::int AS anzahl FROM usage_event";

async function aiTokenBelege(tenantId, erwartet) {
  const belege = async () => (await db.query(BELEGE_SQL, [USAGE_EVENT_KIND.AI_TOKEN, tenantId])).rows.map((zeile) => ({ costCents: zeile.cost_cents }));
  let gelesen = await belege();
  for (let abfrage = 0; abfrage < BELEG_ABFRAGEN && gelesen.length < erwartet; abfrage += 1) {
    gelesen = await belege();
  }
  return gelesen;
}

async function anzahlBelege() {
  const [{ anzahl }] = (await db.query(ANZAHL_BELEGE_SQL)).rows;
  return anzahl;
}

function assertRowMatchesObservation(rowName, { ledgerWrote, gateWrote }) {
  const row = COST_LEDGER_MAP[rowName];
  assert.equal(
    ledgerWrote,
    row.ledger,
    `Zeile '${rowName}': Tabelle sagt ledger=${row.ledger}, beobachtet wurde ${ledgerWrote}`,
  );
  assert.equal(
    gateWrote,
    row.gate,
    `Zeile '${rowName}': Tabelle sagt gate=${row.gate}, beobachtet wurde ${gateWrote}`,
  );
}

function mitschreibenderMeteringStore(belege, gateBuchungen = []) {
  return {
    recordUsageEventBestaetigt: async (ev) => {
      belege.push(ev);
    },
    trackUsage: async (...argumente) => {
      gateBuchungen.push(["trackUsage", ...argumente]);
    },
    addResearchFeeCostCents: async (...argumente) => {
      gateBuchungen.push(["addResearchFeeCostCents", ...argumente]);
    },
  };
}

function makeVoiceCall(tenantId, overrides = {}) {
  return {
    id: `${tenantId}_call`,
    tenantId,
    to: VOICE_CALL_TO,
    from: DOMESTIC_TEST_NUMBER.e164,
    direction: "outbound",
    answeredAt: ANSWERED_AT,
    endedAt: ENDED_AT_PLUS_ONE_MINUTE,
    ...overrides,
  };
}

function voiceMinuteBeobachtung(call) {
  const belege = [];
  const gateBuchungen = [];
  const { recordVoiceMinuteMeter } = makeMetering({ store: mitschreibenderMeteringStore(belege, gateBuchungen) });

  recordVoiceMinuteMeter(call);

  const events = belege.filter((e) => e.kind === USAGE_EVENT_KIND.VOICE_MINUTE);
  return { events, gateCents: gateBuchungen.length };
}

test("KV-P1-1 voice_minute_outbound: der Ledger traegt die Minute, das Gate bekommt keine Cent-Schaetzung", () => {
  const { events, gateCents } = voiceMinuteBeobachtung(makeVoiceCall(TENANT_VOICE_OUT));

  assertRowMatchesObservation("voice_minute_outbound", {
    ledgerWrote: events.length > 0,
    gateWrote: gateCents > 0,
  });
  assert.equal(events.length, 1, "Buch A: genau ein Voice-Minute-Beleg");
  assert.equal(events[0].quantity, 1, "Buch A traegt die eine angefangene Minute");
});

test("KV-P1-2 voice_minute_inbound: der Ledger traegt die Minute, das Gate bekommt keine Cent-Schaetzung", () => {
  const { events, gateCents } = voiceMinuteBeobachtung(makeVoiceCall(TENANT_VOICE_IN, { direction: "inbound" }));

  assertRowMatchesObservation("voice_minute_inbound", {
    ledgerWrote: events.length > 0,
    gateWrote: gateCents > 0,
  });
  assert.equal(events.length, 1, "Buch A: genau ein Voice-Minute-Beleg");
  assert.equal(events[0].quantity, 1, "Buch A traegt die eine angefangene Minute");
});

test("KV-P1-3 ai_token: jede Buchung landet 0-gerundet im Ledger, das Gate akkumuliert den Mikro-Cent-Rest weiter", async () => {
  const billedForm = {
    inputUncachedTokens: AI_TOKEN_TURN.inputUncachedTokens,
    inputCacheWriteTokens: AI_TOKEN_TURN.inputCacheWriteTokens,
    inputCacheReadTokens: AI_TOKEN_TURN.inputCacheReadTokens,
    outputTokens: AI_TOKEN_TURN.outputTokens,
    model: AI_TOKEN_MODEL,
  };
  assert.equal(
    aiCostCents(billedForm, config.llm),
    0,
    "Fixture-Anspruch: ein 5/5-Token-Turn rundet mit den heutigen Modellpreisen auf 0 EUR-Cent",
  );

  const microRestVerlauf = [];
  for (let turn = 0; turn < AI_TOKEN_TURNS_COUNT; turn++) {
    await bookTokenUsage({ tenantId: TENANT_AI, callId: "kvp1_call_ai", usage: AI_TOKEN_TURN });
    microRestVerlauf.push((await store.usageOf(TENANT_AI)).costMicroCentsRem);
  }
  await store.drainFlushes();

  const ledgerEvents = await aiTokenBelege(TENANT_AI, AI_TOKEN_TURNS_COUNT);

  assertRowMatchesObservation("ai_token", {
    ledgerWrote: ledgerEvents.length > 0,
    gateWrote: microRestVerlauf[microRestVerlauf.length - 1] > 0,
  });

  assert.equal(ledgerEvents.length, AI_TOKEN_TURNS_COUNT, "Buch A: ein Beleg je Turn");
  assert.ok(
    ledgerEvents.every((e) => e.costCents === 0),
    "Buch A: JEDE einzelne Buchung zeigt 0 - der Turn ist zu klein",
  );

  assert.ok(microRestVerlauf[0] > 0, "Buch B: schon nach dem ERSTEN Turn traegt der Mikro-Cent-Rest > 0");
  for (let i = 1; i < microRestVerlauf.length; i++) {
    assert.ok(
      microRestVerlauf[i] > microRestVerlauf[i - 1],
      "Buch B: der Rest waechst mit jedem weiteren Turn - genau die Divergenz, die Buch A pro Ereignis nie zeigt",
    );
  }
});

test("KV-P1-4 research_fee: die Suchgebuehr erreicht NUR das Gate, nie den Ledger", async () => {
  const eventsVorher = await anzahlBelege();
  const gateVorher = (await store.usageOf(TENANT_RESEARCH)).costCents;

  await bookResearchSearchFee({ tenantId: TENANT_RESEARCH, searches: 1 });
  await bookLookupSearchFee({ tenantId: TENANT_RESEARCH });
  await store.drainFlushes();

  const eventsNachher = await anzahlBelege();
  const gateNachher = (await store.usageOf(TENANT_RESEARCH)).costCents;

  assertRowMatchesObservation("research_fee", {
    ledgerWrote: eventsNachher > eventsVorher,
    gateWrote: gateNachher > gateVorher,
  });

  assert.equal(eventsNachher, eventsVorher, "Buch A: usage_event kennt kein research-kind - kein Beleg entsteht");
  assert.equal(
    gateNachher - gateVorher,
    config.research.researchSearchFeeCents + config.research.lookupSearchFeeCents,
    "Buch B: beide Gebuehren addieren sich auf denselben Bucket",
  );
});

function makeNumberFixture(tenantId) {
  return {
    id: `${tenantId}_num`,
    tenantId,
    country: "DE",
    status: NUMBER_STATUS.ACTIVE,
    monthlyCostCents: MONTHLY_RENT_CENTS,
  };
}

test("KV-P1-6 number_month: mit gelerntem Preis feuert der Ledger, das Gate bleibt unberuehrt", () => {
  const belege = [];
  const gateBuchungen = [];
  const { recordNumberMonthMeter } = makeMetering({ store: mitschreibenderMeteringStore(belege, gateBuchungen) });
  const number = makeNumberFixture(TENANT_NUMBER_MONTH);

  const gebucht = recordNumberMonthMeter(number, ANSWERED_AT, []);

  assert.ok(gebucht, "mit gelerntem Preis feuert der Ledger - widerlegt eine ledger:false-Deklaration");
  const events = belege.filter((e) => e.kind === USAGE_EVENT_KIND.NUMBER_MONTH);
  const gateCents = gateBuchungen.length;
  assertRowMatchesObservation("number_month", { ledgerWrote: events.length > 0, gateWrote: gateCents > 0 });

  assert.equal(events.length, 1);
  assert.equal(events[0].costCents, MONTHLY_RENT_CENTS);
  assert.equal(gateCents, 0, "kein addUsageCostCents-Aufruf im number_month-Pfad, unabhaengig vom Preis");
});

test("KV-P1-7 play_tts_characters: zaehlt Zeichen, beruehrt weder Ledger noch Gate", () => {
  const ansicht = { platformTtsUsage: emptyPlatformTtsUsage(), kostenstelleZeichen: 0 };

  const ergebnis = recordTtsCharacters(ansicht, TTS_CHARACTERS_FIXTURE, TTS_QUOTA_CFG, ANSWERED_AT);

  assertRowMatchesObservation("play_tts_characters", {
    ledgerWrote: "usageEvents" in ansicht,
    gateWrote: "usage" in ansicht,
  });

  assert.equal(ergebnis.changed, true, "Vorbedingung: der Zaehlpfad hat gebucht");
  assert.deepEqual(Object.keys(ansicht).sort(), ["kostenstelleZeichen", "platformTtsUsage"], "weder Buch A noch Buch B beruehrt");
  assert.equal(ansicht.kostenstelleZeichen, TTS_CHARACTERS_FIXTURE, "einziger Effekt neben dem Kontingent ist das Zeichen-Feld der Kostenstelle");
  assert.equal(ansicht.platformTtsUsage.characters, TTS_CHARACTERS_FIXTURE);
});

test("KV-P1-8: jeder USAGE_EVENT_KIND-Wert hat mindestens eine Tabellenzeile", () => {
  const gedeckt = new Set(
    Object.values(COST_LEDGER_MAP)
      .map((r) => r.kind)
      .filter((k) => k !== null),
  );
  for (const kind of Object.values(USAGE_EVENT_KIND))
    assert.ok(gedeckt.has(kind), `USAGE_EVENT_KIND '${kind}' hat keine Tabellenzeile`);
});

test("KV-P1-9: jede ledger:true-Zeile referenziert einen echten USAGE_EVENT_KIND", () => {
  for (const [name, row] of Object.entries(COST_LEDGER_MAP)) {
    if (!row.ledger) continue;
    assert.ok(
      Object.values(USAGE_EVENT_KIND).includes(row.kind),
      `Zeile '${name}' hat ledger:true aber kind='${row.kind}' ist kein USAGE_EVENT_KIND`,
    );
  }
});

test("h4b: Kostenlandkarte Zeilen tragen Art, Ledger- und Gate-Flag unveraendert", () => {
  const flags = Object.entries(COST_LEDGER_MAP).map(([name, zeile]) => [name, zeile.kind, zeile.ledger, zeile.gate]);
  assert.deepEqual(flags, [
    ["voice_minute_outbound", USAGE_EVENT_KIND.VOICE_MINUTE, true, false],
    ["voice_minute_inbound", USAGE_EVENT_KIND.VOICE_MINUTE, true, false],
    ["ai_token", USAGE_EVENT_KIND.AI_TOKEN, true, true],
    ["research_fee", null, false, true],
    ["sms", USAGE_EVENT_KIND.SMS, true, false],
    ["number_month", USAGE_EVENT_KIND.NUMBER_MONTH, true, false],
    ["play_tts_characters", null, false, false],
  ]);
});

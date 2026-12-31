import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { DOMESTIC_TEST_NUMBER, EL_OUTBOUND_BOOT_ENV, EL_OUTBOUND_CONFIG, seedState } from "../helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makeOutboundGates, billThunk } from "../../src/anrufe/eingang.ts";
import { makeCallRoutes } from "../../src/anrufe/routen/api-calls.ts";
import { neueAbrechnungsverfolgung } from "../helpers/abrechnungsverfolgung.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { warteAufErgebnis } from "../gemeinsam/instanz-ausgabe.js";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { vorspannDiAttrappe, vorspannKonfig, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { BOOTSTRAP_TENANT_ID, oeffneFassadeAufTestdatenbank, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/testdatenbank-bestand.js";
import { KONTINGENT_JE_TARIF, aboMitFreienMinuten, keineGebuchtenMinuten } from "../helpers/freie-minuten.js";

const STUNDENLIMIT_KENNUNG = "stundenlimit";
const ZIEL_LIMIT_KENNUNG = "ziel_limit";
const HTTP_OK = 200;
const HTTP_TOO_MANY = 429;
const HTTP_SERVER_ERROR = 500;
const HTTP_BAD_GATEWAY = 502;
const ORIGINATE_FAILURE_STATUSES = [HTTP_SERVER_ERROR, HTTP_BAD_GATEWAY];
const OBJECTIVE = "Termin vereinbaren";
const DEFAULT_TENANT = "t208";
const TENANT_A = "t208-a";
const TENANT_B = "t208-b";
const TENANT_T5 = "t208-t5";
const MANDANTEN_T4_UND_T5 = [TENANT_A, TENANT_B, TENANT_T5];
const OWNER_NAME = "Alice";
const ZEITGRENZE_MS = 120_000;
const HOUR_LIMIT_T1 = 2;
const HOUR_LIMIT_T1_REQUESTS = 8;
const T1_TARGET_SUFFIX_START = 10;

function llmDieAufAlleWartet(erwartet) {
  let hits = 0;
  const { promise: alleDa, resolve: antworten } = Promise.withResolvers();
  const server = http.createServer(async (req, res) => {
    hits += 1;
    req.resume();
    if (hits === erwartet) antworten();
    await alleDa;
    res.writeHead(HTTP_SERVER_ERROR, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "probe" } }));
  });
  return {
    server,
    antworten,
    bisAlleDa: (t) => warteAufErgebnis(() => `${erwartet} Anrufwuensche gleichzeitig beim Sprachmodell, angekommen: ${hits}`, () => alleDa, t.signal),
    listen: () => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function briefingEnv(llmPort) {
  return {
    ALLOWED_COUNTRY_CODES: "*",
    ...EL_OUTBOUND_BOOT_ENV,
    ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
    PRECALL_BRIEFING_ENABLED: "true",
    PRECALL_BRIEFING_TIMEOUT_MS: String(ZEITGRENZE_MS),
    ASSISTANT_CONTEXT_ENABLED: "true",
    LLM_PROVIDER: "anthropic",
    ANTHROPIC_API_KEY: "test-dummy",
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${llmPort}`,
  };
}

function postDe(baseUrl, to) {
  return abrufMitFrist(
    `${baseUrl}/api/calls`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ to, objective: OBJECTIVE, opening_sentence: "Here's what I'm calling about: Termin vereinbaren.", language: "en" }),
    },
  );
}

test("T1: N parallele place_call eines Mandanten am Stundenlimit -> hoechstens L werden gewaehlt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const LIMIT = HOUR_LIMIT_T1;
  const TOTAL_REQUESTS = HOUR_LIMIT_T1_REQUESTS;
  const llm = llmDieAufAlleWartet(TOTAL_REQUESTS);
  await llm.listen();
  const srv = await starteHermesAufTestdatenbank({
    ownerNumber: DOMESTIC_TEST_NUMBER,
    env: { ...briefingEnv(llm.server.address().port), MAX_CALLS_PER_HOUR: String(LIMIT) },
  });
  try {
    const targets = Array.from({ length: TOTAL_REQUESTS }, (_unused, index) => `+49151123400${String(T1_TARGET_SUFFIX_START + index)}`);
    const antworten = Promise.all(targets.map((to) => postDe(srv.localUrl, to)));
    await llm.bisAlleDa(t);
    const responses = await antworten;
    const statuses = responses.map((response) => response.status);
    const okCount = statuses.filter((status) => status === HTTP_OK).length;
    assert.equal(
      okCount,
      LIMIT,
      `erwartet genau ${LIMIT}x 200 (Limit), bekommen: ${JSON.stringify(statuses)}`,
    );
    const abgelehnt = responses.filter((response) => response.status !== HTTP_OK);
    const ablehnungen = await Promise.all(abgelehnt.map(async (response) => ({ status: response.status, error: (await response.json()).error })));
    assert.deepEqual(
      ablehnungen,
      Array(TOTAL_REQUESTS - LIMIT).fill({ status: HTTP_TOO_MANY, error: STUNDENLIMIT_KENNUNG }),
      "alle uebrigen Anfragen bekommen 429 mit der Kennung stundenlimit",
    );
    assert.equal((await srv.leseSpeicher()).calls.length, LIMIT, "genau L Datensaetze duerfen entstanden sein");
  } finally {
    llm.antworten();
    await srv.stop();
    await llm.close();
  }
});

function testConfig(overrides = {}) {
  return withConfigNamespaces({
    outboundFrozen: false,
    assistantContextEnabled: false,
    paymentEnabled: false,
    platformSpendCapCents: 1000000,
    allowedCountryCodes: ["+49"],
    maxCallsPerHour: 100,
    perTargetWindowMs: 3600000,
    perTargetCallCap: 100,
    minutenJeTarif: KONTINGENT_JE_TARIF,
    multiTenant: false,
    ...vorspannKonfig([DEFAULT_TENANT, ...MANDANTEN_T4_UND_T5], EL_OUTBOUND_CONFIG),
    telnyxAssistant: { enabled: false },
    telnyxElevenLabs: {},
    voiceEngine: "budget",
    publicUrl: "http://127.0.0.1:1",
    ...overrides,
  });
}

const { speicher, db } = await oeffneFassadeAufTestdatenbank();
await saeeBestand(db, seedState({ tenants: MANDANTEN_T4_UND_T5.map((id) => ({ id, status: "active" })) }));

function speicherMitGates({ numbers }) {
  const nummer = (eintrag) => ({ ...eintrag, provider: "telnyx", status: "active", providerAgentPhoneNumberId: "phnum_t208" });
  return mitSperreGelesen({
    ...speicher,
    kunde: async () => ({
      ownerName: OWNER_NAME,
      firstName: OWNER_NAME,
      country: "DE",
      privateNumber: null,
      profile: { unrestricted: true, allowedCountryCodes: null, maxCallsPerHour: null, allowedNumbers: [], allowConsult: false },
      settings: { allowResearch: false },
    }),
    tenantPrivateNumber: () => null,
    tenantGeo: () => ({ country: "DE" }),
    load: () => ({ numbers: numbers.map(nummer) }),
    aktiveNummerVon: async (tenantId) => {
      const eintrag = numbers.find((kandidat) => kandidat.tenantId === tenantId);
      return eintrag ? nummer(eintrag) : null;
    },
    numberRecordByE164: async (e164) => {
      const eintrag = numbers.find((kandidat) => kandidat.e164 === e164);
      return eintrag ? nummer(eintrag) : null;
    },
    kycReached: () => true,
    tenantContext: () => ({ ownerName: OWNER_NAME, settings: { allowResearch: false } }),
    resolveProfile: () => ({
      unrestricted: true,
      allowedCountryCodes: null,
      maxCallsPerHour: null,
      allowedNumbers: [],
      allowConsult: false,
    }),
    tenantInactive: () => false,
    billingHoldActive: () => null,
    tenantActiveSubscriber: () => true,
    tenantSubscription: () => aboMitFreienMinuten(),
    gebuchteSprachminuten: keineGebuchtenMinuten,
    zusatzminuten: async () => 0,
    budgetExceeded: () => false,
    tryReserveOutboundBudget: () => true,
    tenantBudgetSnapshot: () => ({ capCents: 1000000, spentCents: 0, remainingCents: 1000000 }),
    reserveExceedsBudget: () => false,
    claimPlatformSpendWarning: () => null,
    releaseOutboundReserveCents: () => true,
  });
}

async function anrufeVon(tenantId) {
  const { rows } = await db.query("SELECT id, status FROM call WHERE tenant_id = $1 ORDER BY seq", [tenantId]);
  return rows;
}

async function startTestApp({ store, config, waehleWirft }) {
  const audit = () => {};
  const attrappe = vorspannDiAttrappe();
  attrappe.vorspannAblauf.waehle = waehleWirft;
  const { gates: outboundGates, callQuotaDenial } = makeOutboundGates({
    store,
    config,
    requestTenant: (req) => req?.headers?.["x-test-tenant"] || DEFAULT_TENANT,
    internalIdentity: () => null,
    OWNER_ID: "owner",
    TENANT_REJECT: "reject",
    meldePreislisteAusfall: () => {},
    audit,
  });
  await db.query("DELETE FROM leitungsplatz");
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...attrappe,
      store,
      leitungsplaetze: speicher.leitungsplaetze,
      config,
      audit,
      outboundGates,
      callQuotaDenial,
      voiceControl: () => ({}),
      terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
      hangUpAction: () => null,
      billThunk,
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      tenant: {
        requestTenant: (req) => req.headers["x-test-tenant"] || DEFAULT_TENANT,
        requireTenant: (req) => req.headers["x-test-tenant"] || DEFAULT_TENANT,
        tenantOwnsCall: () => true,
      },
      consultDelivery: { waitForEvent: async () => ({}) },
      internalIdentity: () => null,
      OWNER_ID: "owner",
    }),
  );
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function postLocal(baseUrl, to, tenant) {
  return abrufMitFrist(`${baseUrl}/api/calls`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(tenant ? { "x-test-tenant": tenant } : {}),
    },
    body: JSON.stringify({ to, objective: OBJECTIVE, opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
  });
}

test("T4: nicht platzierter Anruf behaelt den Slot (Stundenlimit) - Mandant B bleibt frei", async () => {
  const store = speicherMitGates({
    numbers: [
      { tenantId: TENANT_A, e164: "+491700000002" },
      { tenantId: TENANT_B, e164: "+491700000003" },
    ],
  });
  const failingOriginate = async () => {
    throw new Error("Originate-Wurf (Test-Simulation)");
  };
  const app = await startTestApp({
    store,
    config: testConfig({ maxCallsPerHour: 1 }),
    waehleWirft: failingOriginate,
  });
  try {
    const first = await postLocal(app.baseUrl, "+491711111112", TENANT_A);
    assert.ok(
      ORIGINATE_FAILURE_STATUSES.includes(first.status),
      `erster Anruf muss am Originate scheitern (500/502), war: ${first.status}`,
    );
    const anrufeA = await anrufeVon(TENANT_A);
    assert.equal(anrufeA.length, 1, "ein Datensatz muss entstanden sein (der gescheiterte Anruf)");
    assert.equal(anrufeA[0].status, "failed", "der Datensatz muss als failed markiert sein");

    const second = await postLocal(app.baseUrl, "+491711111113", TENANT_A);
    assert.equal(
      second.status,
      HTTP_TOO_MANY,
      "derselbe Mandant muss jetzt am Stundenlimit (1) abgelehnt werden - der gescheiterte Anruf behaelt den Slot",
    );
    const secondBody = await second.json();
    assert.equal(secondBody.error, STUNDENLIMIT_KENNUNG, "die Stundenlimit-Sperre nennt in error die Kennung stundenlimit");

    const thirdOtherTenant = await postLocal(app.baseUrl, "+491711111112", TENANT_B);
    assert.ok(
      ORIGINATE_FAILURE_STATUSES.includes(thirdOtherTenant.status),
      `Mandant B darf NICHT durch Mandant A's Stundenlimit gesperrt sein, war: ${thirdOtherTenant.status}`,
    );
  } finally {
    await app.close();
  }
});

test("T5: Ziel-Cap zaehlt einen beendeten (gescheiterten) Anruf mit - zweiter Versuch am selben Ziel 429 ziel_limit", async () => {
  const store = speicherMitGates({ numbers: [{ tenantId: TENANT_T5, e164: "+491700000004" }] });
  const failingOriginate = async () => {
    throw new Error("Originate-Wurf (Test-Simulation)");
  };
  const target = "+491711111114";
  const app = await startTestApp({
    store,
    config: testConfig({ perTargetCallCap: 1 }),
    waehleWirft: failingOriginate,
  });
  try {
    const first = await postLocal(app.baseUrl, target, TENANT_T5);
    assert.ok(ORIGINATE_FAILURE_STATUSES.includes(first.status), `erster Anruf muss scheitern, war: ${first.status}`);
    assert.equal((await anrufeVon(TENANT_T5)).length, 1);

    const second = await postLocal(app.baseUrl, target, TENANT_T5);
    assert.equal(second.status, HTTP_TOO_MANY, "der Ziel-Cap (1) muss jetzt greifen");
    const secondBody = await second.json();
    assert.equal(secondBody.error, ZIEL_LIMIT_KENNUNG, "die Ziel-Sperre nennt in error die Kennung ziel_limit");
    assert.equal((await anrufeVon(TENANT_T5)).length, 1, "es darf KEIN zweiter Datensatz fuer dasselbe Ziel entstehen");
  } finally {
    await app.close();
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { makeVorspannAblauf } from "../../src/elevenlabs/vorspann-ablauf.ts";
import { makeLeitungsplaetze, vorspannZustand } from "../../src/store.js";
import { EL_OUTBOUND_CONFIG, schalteNebenkanaeleAb, seedState, tempDataDir } from "../helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { vorspannDiAttrappe, vorspannKonfig, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";

schalteNebenkanaeleAb();
process.env.DATA_DIR = tempDataDir(seedState({}));
const { makeCallRoutes } = await import("../../src/routes/api-calls.ts");
const { makeOutboundGates } = await import("../../src/telephony/outbound-gates.ts");

const TENANT = "t_6759_bein";
const CALL_ID = "call_6759_bein";
const CALLEE = "cc_callee_6759";
const EL = "cc_el_6759";
const TTL_MS = 60_000;

test("6759: legeAufgelegtAn meldet im Speicher, ob dieser Aufruf das Bein eingetragen hat", async () => {
  const ref = { tenantId: TENANT, callId: "call_6759_zustand" };
  await vorspannZustand.anlegen({ ...ref, token: "tok", text: "Satz", ttlMs: TTL_MS });
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" }), true);
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" }), false);
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "b" }), true);
  assert.equal(await vorspannZustand.legeAufgelegtAn({ tenantId: TENANT, callId: "call_6759_ohne_zeile", bein: "a" }), false);
  await vorspannZustand.loesche(ref);
});

async function hebeAbMitScheiterndemAnnehmen(beanspruchtBeinAuf) {
  const aufgelegt = [];
  const zeile = { calleeId: CALLEE, token: "tok", text: "Satz", stand: {}, aufgelegt: [], abgehoben: false, elBeinId: EL };
  const ablauf = makeVorspannAblauf({
    voiceControl: () => ({ endCallViaCallControl: async (bein) => void aufgelegt.push(bein) }),
    store: {
      markAnswered: async () => {
        throw new Error("Annehmen scheitert");
      },
      save: () => {},
    },
    config: {},
    ttsStore: {},
    vorspannZustand: {
      lade: async () => zeile,
      setzeCallee: async () => CALLEE,
      beanspruecheAbgehoben: async () => true,
      speichere: async () => {},
      legeAufgelegtAn: async () => beanspruchtBeinAuf,
      nimmAufgelegtWeg: async () => {},
    },
    now: () => 0,
  });
  const call = { id: CALL_ID, tenantId: TENANT, status: "active", provider: "telnyx", elCallControlId: EL };
  await ablauf.behandle({ call, ereignis: { ereignis: "abgehoben", callControlId: CALLEE }, zugang: { username: "u", password: "p" } });
  return aufgelegt;
}

test("6759: nur wer das Bein in der Zeile eintragen konnte, legt es auf", async (t) => {
  t.mock.method(console, "error", () => {});
  assert.deepEqual((await hebeAbMitScheiterndemAnnehmen(true)).sort(), [CALLEE, EL]);
  assert.deepEqual(await hebeAbMitScheiterndemAnnehmen(false), []);
});

const MANDANT = "T";
const ZIEL = "+491711234567";

function routenStore(ueberschreibungen) {
  return mitSperreGelesen({
    countOutboundCallsSince: () => 0,
    tenantPrivateNumber: () => null,
    tenantGeo: () => ({ country: "DE" }),
    load: () => ({ numbers: [vorspannSeedNummer({ tenantId: MANDANT, nummer: "+491700000000", registrierung: "phnum_6759" })] }),
    numberRecordByE164: (e164) => ({ e164, tenantId: MANDANT, providerAgentPhoneNumberId: "phnum_6759" }),
    kycReached: () => true,
    tenantContext: () => ({ ownerName: "Alice", settings: { allowResearch: false } }),
    resolveProfile: () => ({ unrestricted: true, allowedCountryCodes: null, maxCallsPerHour: null, allowedNumbers: [], allowConsult: false, allowLookup: false }),
    tenantInactive: () => false,
    billingHoldActive: () => null,
    tenantActiveSubscriber: () => true,
    tenantSubscription: () => ({}),
    planMinutesExceeded: () => false,
    budgetExceeded: () => false,
    withStoreLock: (fn) => fn(),
    tryReserveOutboundBudget: () => true,
    tenantBudgetSnapshot: () => ({ capCents: 1000, spentCents: 350, remainingCents: 650 }),
    reserveExceedsBudget: () => true,
    persistCall: async () => {},
    claimPlatformSpendWarning: () => null,
    activeCallsFor: () => [],
    activeCallsForSql: async () => [],
    releaseOutboundReserveCents: () => true,
    recordCostProfile: () => {},
    save: () => {},
    ...ueberschreibungen,
  });
}

async function waehleMitStore(speicher, steuerung) {
  const config = withConfigNamespaces({
    outboundFrozen: false,
    assistantContextEnabled: false,
    paymentEnabled: false,
    platformSpendCapCents: 800,
    allowedCountryCodes: ["+49"],
    maxCallsPerHour: 100,
    perTargetWindowMs: 3600000,
    perTargetCallCap: 100,
    multiTenant: false,
    diagnosticRetentionDays: 0,
    ownerSelfCallEnabled: false,
    ownerSelfCallTenantIds: [],
    ...vorspannKonfig([MANDANT], EL_OUTBOUND_CONFIG),
    telnyxAssistant: { enabled: false },
    telnyxElevenLabs: {},
    voiceEngine: "budget",
    publicUrl: "http://127.0.0.1:1",
  });
  const attrappe = vorspannDiAttrappe();
  const audit = () => {};
  const { gates, callQuotaDenial } = makeOutboundGates({ store: speicher, config, requestTenant: () => MANDANT, internalIdentity: () => null, OWNER_ID: "owner", TENANT_REJECT: "reject", audit });
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...attrappe,
      store: speicher,
      leitungsplaetze: makeLeitungsplaetze(),
      config,
      audit,
      outboundGates: gates,
      callQuotaDenial,
      voiceControl: () => steuerung,
      terminateAndBillCall: async () => {},
      hangUpAction: () => null,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      tenant: { requestTenant: () => MANDANT, requireTenant: () => MANDANT, tenantOwnsCall: () => true },
      consultDelivery: { waitForEvent: async () => ({}) },
      internalIdentity: () => null,
      OWNER_ID: "owner",
    }),
  );
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: ZIEL, objective: "Termin vereinbaren" }),
    });
    return { status: res.status, wahlen: attrappe.gewaehlt };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("6759: lehnt der Speicher die Call-Control-ID des gewaehlten Beins ab, wird genau dieses Bein aufgelegt und der Anruf nicht angenommen", async (t) => {
  t.mock.method(console, "error", () => {});
  const aufgelegt = [];
  const gespeichert = [];
  const speicher = routenStore({
    createCall: (felder) => ({ id: "call_6759_route", ...felder }),
    recordCallControlId: async (callId, kennung) => {
      gespeichert.push([callId, kennung]);
      throw new Error("Kennung abgelehnt");
    },
  });
  const { status, wahlen } = await waehleMitStore(speicher, { endCallViaCallControl: async (kennung) => void aufgelegt.push(kennung) });
  assert.equal(wahlen.length, 1);
  assert.deepEqual(gespeichert, [[wahlen[0], `cc_callee_${wahlen[0]}`]]);
  assert.deepEqual(aufgelegt, [`cc_callee_${wahlen[0]}`]);
  assert.notEqual(status, 200);
});

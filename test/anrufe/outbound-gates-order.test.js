import { test } from "node:test";
import assert from "node:assert/strict";
import { makeOutboundGates, runOutboundGates } from "../../src/anrufe/eingang.ts";
import { GatesBestanden } from "../../src/anrufe/gates-bestanden.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { maskNumber } from "../../src/utils/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { KONTINGENT_JE_TARIF, aboMitFreienMinuten, keineGebuchtenMinuten, kontingentAus } from "../helpers/freie-minuten.js";
import { makePgStore, makePgTestStore } from "../pg-helpers.js";

const EXPECTED_ORDER = [
  "outbound_frozen",
  "resolve_identity",
  "tenant_reject",
  "kunde_lesen",
  "klammer_im_sprechtext",
  "normalize_target",
  "kyc",
  "owner_name",
  "resolve_profile",
  "number_gate",
  "valid_text",
  "valid_mandate",
  "assistant_context",
  "resolve_outbound",
  "minutes",
];

const VALID_TO = "+491711234567";
const NANP_TARGET = "+12025550123";
const GLOBAL_CODES_INCLUDING_NANP = ["+49", "+33", "+44", "+1"];
const OFFENES_PROFIL = Object.freeze({
  unrestricted: true,
  allowedCountryCodes: null,
  maxCallsPerHour: null,
  allowedNumbers: [],
});
const KUNDE = Object.freeze({ ownerName: "Alice", firstName: "Alice", country: "DE", privateNumber: null, profile: OFFENES_PROFIL });

const PREIS_MIT_FAKTOR_1 = 40_100;

function defaultStore() {
  return {
    anrufpauseGelesen: async () => false,
    countOutboundCallsSince: () => 0,
    tenantPrivateNumber: () => null,
    tenantGeo: () => ({ country: "DE" }),
    load: () => ({
      numbers: [{ tenantId: "T", status: "active", provider: "telnyx", e164: "+491700000000" }],
    }),
    kycReached: () => true,
    tenantContext: () => ({ ownerName: "Alice" }),
    kunde: async () => KUNDE,
    resolveProfile: () => ({
      unrestricted: true,
      allowedCountryCodes: null,
      maxCallsPerHour: null,
      allowedNumbers: [],
    }),
    tenantInactive: () => false,
    billingHoldActive: () => null,
    tenantActiveSubscriber: () => true,
    tenantSubscription: () => aboMitFreienMinuten(),
    gebuchteSprachminuten: keineGebuchtenMinuten,
    zusatzminuten: async () => 0,
    activeCallsForSql: async () => [],
    preisliste: { preisJeMinute: async () => PREIS_MIT_FAKTOR_1 },
    budgetExceeded: () => false,
    withStoreLock: (fn) => fn(),
    tryReserveOutboundBudget: () => true,
    tenantBudgetSnapshot: () => ({ capCents: 1000, spentCents: 350, remainingCents: 650 }),
    reserveExceedsBudget: () => true,
    claimPlatformSpendWarning: () => null,
  };
}

function defaultConfig() {
  return {
    outboundFrozen: false,
    assistantContextEnabled: false,
    paymentEnabled: false,
    platformSpendCapCents: 800,
    allowedCountryCodes: ["+49"],
    maxCallsPerHour: 100,
    perTargetWindowMs: 3600000,
    perTargetCallCap: 100,
    minutenJeTarif: KONTINGENT_JE_TARIF,
  };
}

function mitAktiverNummer(store) {
  const aktiveNummerVon = async (tenantId) =>
    store.load().numbers.find((nummer) => nummer.tenantId === tenantId && nummer.status === "active") ?? null;
  return { aktiveNummerVon, ...store };
}

function makeDeps(o = {}) {
  return {
    store: mitSperreGelesen(mitAktiverNummer({ ...defaultStore(), ...o.store })),
    config: withConfigNamespaces({ ...defaultConfig(), ...o.config }),
    requestTenant: o.requestTenant ?? (() => "T"),
    internalIdentity: o.internalIdentity ?? (() => null),
    OWNER_ID: "owner",
    TENANT_REJECT: "reject",
    meldePreislisteAusfall: () => {},
  };
}

const gateBy = (gates, name) => gates.find((g) => g.name === name);

async function bisAbsender(gates, ctx) {
  const ablehnung = await gateBy(gates, "normalize_target").run(ctx);
  return ablehnung ?? gateBy(gates, "resolve_outbound").run(ctx);
}

function baseCtx(overrides = {}) {
  return {
    req: {},
    to: VALID_TO,
    objective: "Termin vereinbaren",
    koerper: {},
    requestedBy: "owner",
    tenantId: "T",
    kunde: KUNDE,
    profile: {
      unrestricted: true,
      allowedCountryCodes: null,
      maxCallsPerHour: null,
      allowedNumbers: [],
    },
    ...overrides,
  };
}

const profileWithCountryCodes = (codes) => ({ ...baseCtx().profile, allowedCountryCodes: codes });

test("Gate-Reihenfolge ist der eingefrorene Snapshot", () => {
  const { gates } = makeOutboundGates(makeDeps());
  assert.deepEqual(
    gates.map((g) => g.name),
    EXPECTED_ORDER,
  );
});

test("outbound_frozen: config.outboundFrozen -> 403 grund=frozen, kein requestedBy, Kurzschluss VOR resolve_identity", async () => {
  let requestTenantCalls = 0;
  const deps = makeDeps({
    config: { outboundFrozen: true },
    requestTenant: () => {
      requestTenantCalls++;
      return "T";
    },
  });
  const { gates } = makeOutboundGates(deps);
  const ctx = baseCtx();
  let denial = null;
  for (const gate of gates) {
    denial = await gate.run(ctx);
    if (denial) break;
  }
  assert.equal(denial.status, 403);
  assert.equal(denial.audit.detail, `to=${maskNumber(VALID_TO)} grund=frozen`);
  assert.equal(requestTenantCalls, 0, "outbound_frozen feuert VOR resolve_identity");
});

const PAUSENTEXT = "frozen";
const SPERRTEXT = "frozen";
const SPERRFAELLE = [
  { fall: "nur Anrufpause", frozen: false, pause: true, text: PAUSENTEXT, zusatz: " quelle=anrufpause" },
  { fall: "nur OUTBOUND_FROZEN", frozen: true, pause: false, text: SPERRTEXT, zusatz: "" },
  { fall: "beides an", frozen: true, pause: true, text: SPERRTEXT, zusatz: "" },
];

function sperrGates(frozen, pause, requestTenant = () => "T") {
  const deps = makeDeps({ config: { outboundFrozen: frozen }, store: { anrufpauseGelesen: async () => pause } });
  return makeOutboundGates({ ...deps, requestTenant }).gates;
}

test("outbound_frozen: Anrufpause und OUTBOUND_FROZEN sperren mit eigenem Text und Audit, OUTBOUND_FROZEN gewinnt", async () => {
  for (const { fall, frozen, pause, text, zusatz } of SPERRFAELLE) {
    const mandantenAbfragen = [];
    const gates = sperrGates(frozen, pause, () => mandantenAbfragen.push(fall));
    const denial = await runOutboundGates({ gates, ctx: baseCtx() });
    assert.equal(denial.status, 403, fall);
    assert.deepEqual(denial.body, { error: text }, fall);
    assert.deepEqual(
      denial.audit,
      { event: "place_call_denied", grund: "frozen", detail: `to=${maskNumber(VALID_TO)} grund=frozen${zusatz}` },
      fall,
    );
    assert.deepEqual(mandantenAbfragen, [], fall);
  }
});

test("outbound_frozen: ohne Anrufpause und ohne OUTBOUND_FROZEN laesst das Gate mit null durch", async () => {
  assert.equal(await gateBy(sperrGates(false, false), "outbound_frozen").run(baseCtx()), null);
  assert.equal(await gateBy(makeOutboundGates(makeDeps()).gates, "outbound_frozen").run(baseCtx()), null);
});

test("tenant_reject: unbekannte Identitaet -> 403 grund=tenant_unbekannt requestedBy=...", async () => {
  const { gates } = makeOutboundGates(makeDeps());
  const denial = await gateBy(gates, "tenant_reject").run(
    baseCtx({ tenantId: "reject", requestedBy: "alice" }),
  );
  assert.equal(denial.status, 403);
  assert.equal(denial.audit.detail, `to=${maskNumber(VALID_TO)} grund=tenant_unbekannt requestedBy=alice`);
});

test("kyc: store.kycReached=false -> 403 grund=kyc tenant=... requestedBy=...", async () => {
  const { gates } = makeOutboundGates(makeDeps({ store: { kycReached: () => false } }));
  const denial = await gateBy(gates, "kyc").run(baseCtx());
  assert.equal(denial.status, 403);
  assert.equal(denial.audit.detail, `to=${maskNumber(VALID_TO)} grund=kyc tenant=T requestedBy=owner`);
});

test("owner_name: kein registrierter Auftraggeber-Name -> 403 grund=keine_identitaet", async () => {
  const { gates } = makeOutboundGates(
    makeDeps({ store: { tenantContext: () => ({ ownerName: "" }), kunde: async () => ({ ...KUNDE, ownerName: "" }) } }),
  );
  const denial = await gateBy(gates, "owner_name").run(baseCtx({ kunde: { ...KUNDE, ownerName: "" } }));
  assert.equal(denial.status, 403);
  assert.equal(denial.audit.detail, `to=${maskNumber(VALID_TO)} grund=keine_identitaet tenant=T requestedBy=owner`);
});

test("number_gate: ungueltige Nummer, auch mit Null nach der Laendervorwahl -> 400 invalid_e164, Protokoll mit grund=format und maskierter Nummer", async () => {
  const { gates } = makeOutboundGates(makeDeps());
  for (const to of ["keine-nummer", "+4901737123456"]) {
    const denial = await gateBy(gates, "number_gate").run(baseCtx({ to }));
    assert.deepEqual(
      denial,
      {
        status: 400,
        body: { error: "invalid_e164" },
        audit: { event: "place_call_denied", grund: "format", detail: `to=${maskNumber(to)} grund=format requestedBy=owner` },
      },
      to,
    );
  }
});

test("number_gate: Satellitentelefon -> 403 grund=denylist mit Art der Nummer und requestedBy=..., kein tenant", async () => {
  const { gates } = makeOutboundGates(makeDeps());
  const ctx = baseCtx({ to: "+870773123456" });
  const denial = await gateBy(gates, "number_gate").run(ctx);
  assert.equal(denial.status, 403);
  assert.equal(denial.audit.detail, `to=${maskNumber(ctx.to)} grund=denylist art=NON_GEOGRAPHIC requestedBy=owner`);
  assert.ok(!denial.audit.detail.includes("tenant="));
});

test("number_gate: LAND-Gate (config.safety.allowedCountryCodes) -> 403 grund=land", async () => {
  const { gates } = makeOutboundGates(makeDeps());
  const ctx = baseCtx({ to: "+12125550147" });
  const denial = await gateBy(gates, "number_gate").run(ctx);
  assert.equal(denial.status, 403);
  assert.match(denial.audit.detail, /grund=land/);
});

test("Die Länderliste eines Kunden kann erlaubte Länder nur einschränken, nie erweitern", async () => {
  const narrowing = makeOutboundGates(makeDeps({ config: { allowedCountryCodes: GLOBAL_CODES_INCLUDING_NANP } }));
  const narrowGate = gateBy(narrowing.gates, "number_gate");
  const denial = await narrowGate.run(baseCtx({ to: NANP_TARGET, profile: profileWithCountryCodes(["+49"]) }));
  assert.equal(denial.status, 403, "global erlaubtes +1 wird vom engeren Profil gesperrt");
  assert.match(denial.audit.detail, /grund=land/);
  assert.equal(
    await narrowGate.run(baseCtx({ to: VALID_TO, profile: profileWithCountryCodes(["+49"]) })),
    null,
    "dasselbe Profil laesst sein eigenes Land weiterhin durch",
  );

  const widening = makeOutboundGates(makeDeps());
  for (const codes of [["+1"], ["*"], GLOBAL_CODES_INCLUDING_NANP]) {
    const blocked = await gateBy(widening.gates, "number_gate").run(
      baseCtx({ to: NANP_TARGET, profile: profileWithCountryCodes(codes) }),
    );
    assert.equal(blocked.status, 403, `Profil ${JSON.stringify(codes)} darf die globale Erlaubnis nicht erweitern`);
    assert.match(blocked.audit.detail, /grund=land/);
  }
});

test("Eine leere Länderliste des Kunden schränkt nichts zusätzlich ein und erlaubt nichts zusätzlich", async () => {
  const { gates } = makeOutboundGates(makeDeps());
  const numberGate = gateBy(gates, "number_gate");
  for (const codes of [[], undefined, null]) {
    assert.equal(
      await numberGate.run(baseCtx({ to: VALID_TO, profile: profileWithCountryCodes(codes) })),
      null,
      `leeres Profil (${JSON.stringify(codes)}) darf das global erlaubte Ziel nicht sperren`,
    );
    const blocked = await numberGate.run(baseCtx({ to: NANP_TARGET, profile: profileWithCountryCodes(codes) }));
    assert.equal(blocked.status, 403, `leeres Profil (${JSON.stringify(codes)}) oeffnet die globale Achse NICHT`);
  }
});

test("Verletzt ein Anruf mehrere Grenzen, entscheidet zuerst das Land, dann das Stundenlimit, dann das Limit je Ziel", async () => {
  const exhausted = { countOutboundCallsSince: () => Number.MAX_SAFE_INTEGER };
  const land = makeOutboundGates(
    makeDeps({
      config: { allowedCountryCodes: ["+49"], maxCallsPerHour: 0, perTargetCallCap: 0 },
      store: exhausted,
    }),
  );
  const landDenial = await gateBy(land.gates, "number_gate").run(baseCtx({ to: NANP_TARGET }));
  assert.equal(landDenial.status, 403);
  assert.match(landDenial.audit.detail, /grund=land/, "Land schlaegt Stundenlimit und Ziel-Cap");

  const hourly = makeOutboundGates(
    makeDeps({
      config: { allowedCountryCodes: ["+1"], maxCallsPerHour: 0, perTargetCallCap: 0 },
      store: exhausted,
    }),
  );
  const hourlyDenial = await gateBy(hourly.gates, "number_gate").run(baseCtx({ to: NANP_TARGET }));
  assert.equal(hourlyDenial.status, 429);
  assert.match(hourlyDenial.audit.detail, /grund=stundenlimit/, "erlaubtes Land -> naechstes Glied entscheidet");

  const perTarget = makeOutboundGates(
    makeDeps({
      config: { allowedCountryCodes: ["+1"], maxCallsPerHour: 100, perTargetCallCap: 0 },
      store: { countOutboundCallsSince: (_since, filter) => (filter?.to ? 1 : 0) },
    }),
  );
  const perTargetDenial = await gateBy(perTarget.gates, "number_gate").run(baseCtx({ to: NANP_TARGET }));
  assert.equal(perTargetDenial.status, 429);
  assert.match(perTargetDenial.audit.detail, /grund=ziel_limit/, "Stundenlimit frei -> Ziel-Cap entscheidet");
});

test("number_gate: STUNDENLIMIT (config.safety.maxCallsPerHour) -> 429, Gate feuert exakt am Blattwert", async () => {
  const { gates } = makeOutboundGates(
    makeDeps({
      config: { maxCallsPerHour: 5 },
      store: { countOutboundCallsSince: () => 5 },
    }),
  );
  const denial = await gateBy(gates, "number_gate").run(baseCtx());
  assert.equal(denial.status, 429);
  assert.match(denial.audit.detail, /grund=stundenlimit/);
  assert.ok(!/MAX_CALLS_PER_HOUR/.test(denial.body.error), "kein interner Env-Name im Kundentext");

  const { gates: below } = makeOutboundGates(
    makeDeps({
      config: { maxCallsPerHour: 5 },
      store: { countOutboundCallsSince: () => 4 },
    }),
  );
  assert.equal(
    await gateBy(below, "number_gate").run(baseCtx()),
    null,
    "ein Call unter dem Blattwert passiert - ein vertauschter Blattname faellt hier auf",
  );
});

test("number_gate: PER-ZIEL-CAP (config.safety.perTargetCallCap + perTargetWindowMs) -> 429 grund=ziel_limit", async () => {
  const { gates } = makeOutboundGates(
    makeDeps({
      config: { perTargetCallCap: 2 },
      store: { countOutboundCallsSince: (_since, filter) => (filter?.to ? 2 : 0) },
    }),
  );
  const denial = await gateBy(gates, "number_gate").run(baseCtx());
  assert.equal(denial.status, 429);
  assert.match(denial.audit.detail, /grund=ziel_limit/);
});

test("valid_text: ueberlanges objective -> 400, audit null", async () => {
  const { gates } = makeOutboundGates(makeDeps());
  const ctx = baseCtx({ objective: "x".repeat(501) });
  const denial = await gateBy(gates, "valid_text").run(ctx);
  assert.equal(denial.status, 400);
  assert.equal(denial.audit, null);
});

test("assistant_context: Flag an + ungueltiger Kontext -> 400, audit null", async () => {
  const { gates } = makeOutboundGates(makeDeps({ config: { assistantContextEnabled: true } }));
  const ctx = baseCtx({ koerper: { context: "kein-objekt" } });
  const denial = await gateBy(gates, "assistant_context").run(ctx);
  assert.equal(denial.status, 400);
  assert.equal(denial.audit, null);
});

test("resolve_outbound: keine aktive Tenant-Nummer -> 403 grund=keine_tenant_nummer", async () => {
  const { gates } = makeOutboundGates(makeDeps({ store: { load: () => ({ numbers: [] }) } }));
  const denial = await bisAbsender(gates, baseCtx());
  assert.equal(denial.status, 403);
  assert.equal(
    denial.audit.detail,
    `to=${maskNumber(VALID_TO)} grund=keine_tenant_nummer tenant=T requestedBy=owner`,
  );
});

test("Kostendecke erreicht und Reserve nicht moeglich, aber Restminuten frei: die Gate-Kette laesst den Anruf durch", async () => {
  const { gates } = makeOutboundGates(
    makeDeps({
      store: {
        budgetExceeded: () => true,
        tryReserveOutboundBudget: () => false,
        tenantBudgetSnapshot: () => ({ capCents: 0, spentCents: 0, remainingCents: 0 }),
      },
    }),
  );
  const ctx = baseCtx();
  const ablehnungen = [];
  for (const gate of gates) {
    const denial = await gate.run(ctx);
    if (denial) ablehnungen.push({ gate: gate.name, error: denial.body?.error });
  }
  assert.deepEqual(ablehnungen, [], "ein Kunde mit Restminuten wird nie wegen der Kostendecke oder der Reservierung abgelehnt");
});

const FREMDLAENDISCHE_DID = "+12025550123";

const FREMDES_ZIEL_GB = "+442071234567";
const US_DID_STORE = {
  load: () => ({
    numbers: [{ tenantId: "T", status: "active", provider: "telnyx", e164: FREMDLAENDISCHE_DID }],
  }),
};

const FREMDLAENDISCHE_DID_NICHT_KAUFBAR = "+33612345678";
const FR_DID_STORE = {
  load: () => ({
    numbers: [{ tenantId: "T", status: "active", provider: "telnyx", e164: FREMDLAENDISCHE_DID_NICHT_KAUFBAR }],
  }),
};

test("resolve_outbound: Herkunfts-Gate - DE-Tenant, DE-Ziel, US-DID -> 403 grund=herkunft", async () => {
  const { gates } = makeOutboundGates(makeDeps({ store: FR_DID_STORE }));
  const ctx = baseCtx();
  const denial = await bisAbsender(gates, ctx);
  assert.equal(denial.status, 403);
  assert.equal(denial.audit.detail, `to=${maskNumber(VALID_TO)} grund=herkunft tenant=T requestedBy=owner`);
  assert.equal(
    ctx.fromNumber,
    FREMDLAENDISCHE_DID_NICHT_KAUFBAR,
    "die Derivation wird von der Ablehnung nicht verschluckt",
  );
});

test("resolve_outbound: Glueckspfad - eigene DE-DID zum DE-Ziel bleibt erlaubt", async () => {
  const { gates } = makeOutboundGates(makeDeps());
  const ctx = baseCtx();
  assert.equal(await bisAbsender(gates, ctx), null);
  assert.equal(ctx.fromNumber, "+491700000000");
  assert.equal(ctx.outboundProvider, "telnyx");
  assert.ok(ctx.numberRecord, "numberRecord bleibt der Geo-Anker der Sprachaufloesung");
});

test("resolve_outbound: echter Auslandsanruf (DE-Tenant, GB-Ziel, DE-DID) bleibt erlaubt", async () => {
  const { gates } = makeOutboundGates(makeDeps());
  assert.equal(
    await bisAbsender(gates, baseCtx({ to: FREMDES_ZIEL_GB })),
    null,
    "die Sperre trifft NUR Inlandsanrufe - Auslandstelefonie bleibt unberuehrt",
  );
});

test("resolve_outbound: ohne bekanntes Tenant-Herkunftsland faellt kein Urteil", async () => {
  const { gates } = makeOutboundGates(
    makeDeps({ store: { ...US_DID_STORE, tenantGeo: () => ({ country: null }), kunde: async () => ({ ...KUNDE, country: null }) } }),
  );
  assert.equal(
    await bisAbsender(gates, baseCtx({ kunde: { ...KUNDE, country: null } })),
    null,
    "ein Anruf, von dem niemand weiss, ob er ein Inlandsanruf ist, wird nicht abgelehnt",
  );
});

test("resolve_outbound: gesetztes FORCE_NUMBER_COUNTRY ist der Betriebs-Ack -> kein Herkunfts-Deny", async () => {
  const { gates } = makeOutboundGates(makeDeps({ store: US_DID_STORE }));
  assert.equal(
    await bisAbsender(gates, baseCtx()),
    null,
    "der erklaerte Override haelt den Live-Pfad offen - die Sichtbarkeit traegt der Boot-Guard",
  );
});

test("resolve_identity: setzt ctx.requestedBy/ctx.tenantId, lehnt nie ab", async () => {
  const deps = makeDeps({ internalIdentity: () => null, requestTenant: () => "T" });
  const { gates } = makeOutboundGates(deps);
  const ctx = baseCtx({ requestedBy: undefined, tenantId: undefined });
  const denial = await gateBy(gates, "resolve_identity").run(ctx);
  assert.equal(denial, null);
  assert.equal(ctx.requestedBy, "owner");
  assert.equal(ctx.tenantId, "T");
});

const EXPECTED_CHAIN_LENGTH = 15;

test("die Gate-Kette hat 15 Glieder (OUT-14)", () => {
  const { gates } = makeOutboundGates(makeDeps());
  assert.equal(gates.length, EXPECTED_CHAIN_LENGTH);
});

const HTTP_SERVICE_UNAVAILABLE = 503;
const HTTP_FORBIDDEN = 403;

function ohneFassade(aufrufe) {
  const gelesen = (name, wert) => (...args) => {
    aufrufe.push([name, ...args]);
    return wert;
  };
  return {
    ...defaultStore(),
    kycReached: gelesen("kycReached", true),
    tenantInactive: gelesen("tenantInactive", false),
    billingHoldActive: gelesen("billingHoldActive", null),
    tenantActiveSubscriber: gelesen("tenantActiveSubscriber", true),
  };
}

const gatesMitSpeicher = (store) => makeOutboundGates({ ...makeDeps(), store }).gates;

test("Sperre ohne Fassade: das kyc-Gate liest nicht aus der Kopie, der Anruf wird nicht gestartet", async () => {
  const aufrufe = [];
  const gates = gatesMitSpeicher(ohneFassade(aufrufe)).filter((g) => g.name === "kyc");
  const ergebnis = await runOutboundGates({ gates, ctx: baseCtx() });
  assert.equal(ergebnis.status, HTTP_SERVICE_UNAVAILABLE);
  assert.equal(ergebnis.audit.detail, `to=${maskNumber(VALID_TO)} grund=gate_error gate=kyc`);
  assert.deepEqual(aufrufe, []);
});

test("Sperre ohne Fassade: das number_gate liest nicht aus der Kopie", async () => {
  const aufrufe = [];
  const gate = gateBy(gatesMitSpeicher(ohneFassade(aufrufe)), "number_gate");
  await assert.rejects(() => gate.run(baseCtx()), TypeError);
  assert.deepEqual(aufrufe, []);
});

test("Sperre mit Fassade: ein gesperrter Mandant lehnt ab, ein freier laesst durch, gefragt wird mit der Mandanten-Kennung", async () => {
  const gefragt = [];
  const mitSperre = (kycErreicht) => ({
    ...ohneFassade([]),
    mandantSperreGelesen: (id) => {
      gefragt.push(id);
      return { kycReached: () => kycErreicht };
    },
  });
  const kyc = (store) => gateBy(gatesMitSpeicher(store), "kyc");
  const gesperrt = await kyc(mitSperre(false)).run(baseCtx());
  assert.equal(gesperrt.status, HTTP_FORBIDDEN);
  assert.equal(gesperrt.audit.detail, `to=${maskNumber(VALID_TO)} grund=kyc tenant=T requestedBy=owner`);
  assert.equal(await kyc(mitSperre(true)).run(baseCtx()), null);
  assert.deepEqual(gefragt, ["T", "T"]);
});

const PERIODENBEGINN_ISO = "2026-01-01T00:00:00.000Z";
const IN_DER_PERIODE_ISO = "2026-01-02T00:00:00.000Z";
const VOR_DER_PERIODE_ISO = "2025-12-31T00:00:00.000Z";
const HTTP_PAYMENT_REQUIRED = 402;

const gebuchteMinuten = (menge, occurredAt = IN_DER_PERIODE_ISO) => ({
  id: `ue_T_${menge}_${occurredAt}`,
  tenantId: "T",
  callId: null,
  kind: "voice_minute",
  quantity: menge,
  costCents: 0,
  occurredAt,
  stripeMeterSent: false,
});

async function minutenUrteil(gates, ctx) {
  const ergebnis = await runOutboundGates({ gates, ctx });
  return ergebnis instanceof GatesBestanden ? null : ergebnis;
}

function minutenTor({ usageEvents = [], store = {}, minutenJeTarif = KONTINGENT_JE_TARIF } = {}) {
  const gefragt = [];
  const gebuchteSprachminuten = async (tenantId, abIso) => {
    gefragt.push([tenantId, abIso]);
    return usageEvents
      .filter((ereignis) => ereignis.tenantId === tenantId && ereignis.occurredAt >= abIso)
      .reduce((summe, ereignis) => summe + ereignis.quantity, 0);
  };
  const gates = makeOutboundGates(
    makeDeps({ store: { load: () => ({ numbers: [] }), gebuchteSprachminuten, ...store }, config: { minutenJeTarif } }),
  ).gates.filter((g) => g.name === "minutes");
  return { gefragt, urteil: () => minutenUrteil(gates, baseCtx()) };
}

test("minutes: 30 von 30 Minuten der Periode gebucht -> 402 grund=minutes tenant=..., kein requestedBy", async () => {
  const denial = await minutenTor({ usageEvents: [gebuchteMinuten(30)] }).urteil();
  assert.equal(denial?.status, HTTP_PAYMENT_REQUIRED, `0 Restminuten -> 402, bekommen ${JSON.stringify(denial)}`);
  assert.equal(denial.body.error, "minutes", "error ist der Sperrgrund, kein Satz");
  assert.equal(denial.audit.detail, `to=${maskNumber(VALID_TO)} grund=minutes tenant=T`);
});

test("minutes: 30 von 30 Minuten gebucht, 10 Minuten dazugekauft -> der Kunde kann wieder anrufen", async () => {
  const denial = await minutenTor({ usageEvents: [gebuchteMinuten(30)], store: { zusatzminuten: async () => 10 } }).urteil();
  assert.equal(denial, null);
});

test("minutes: 40 Minuten gebucht, 10 davon dazugekauft -> auch die gekauften sind verbraucht, das Tor sperrt", async () => {
  const denial = await minutenTor({ usageEvents: [gebuchteMinuten(40)], store: { zusatzminuten: async () => 10 } }).urteil();
  assert.equal(denial?.status, HTTP_PAYMENT_REQUIRED);
});

test("minutes: 29 von 30 Minuten gebucht, kein laufender Anruf -> 1 Restminute, das Tor laesst durch", async () => {
  const denial = await minutenTor({ usageEvents: [gebuchteMinuten(29)] }).urteil();
  assert.equal(denial, null, `1 Restminute -> durch, bekommen ${JSON.stringify(denial)}`);
});

test("minutes: Minuten vor dem Periodenbeginn zaehlen nicht - gelesen wird ab dem Periodenbeginn des Abos", async () => {
  const tor = minutenTor({ usageEvents: [gebuchteMinuten(30, VOR_DER_PERIODE_ISO)] });
  const denial = await tor.urteil();
  assert.deepEqual(tor.gefragt, [["T", PERIODENBEGINN_ISO]], "die gebuchten Minuten werden ab dem Periodenbeginn gelesen");
  assert.equal(denial, null, `30 Minuten der vorigen Periode -> volles Kontingent, bekommen ${JSON.stringify(denial)}`);
});

test("minutes: ohne gebuchte Minuten verbraucht allein ein laufender, abgehobener Anruf die Restminuten -> 402 grund=minutes", async () => {
  const laufend = [{ id: "call_laufend", answeredAt: PERIODENBEGINN_ISO, minutenfaktor: 1 }];
  const denial = await minutenTor({ store: { activeCallsForSql: async () => laufend } }).urteil();
  assert.equal(denial?.status, HTTP_PAYMENT_REQUIRED, `der laufende Anruf zaehlt seine angefangenen Minuten, bekommen ${JSON.stringify(denial)}`);
  assert.equal(denial.body.error, "minutes");
});

test("minutes: ein laufender, noch nicht abgehobener Anruf zaehlt keine Minute", async () => {
  const klingelt = [{ id: "call_klingelt", answeredAt: null, minutenfaktor: 1 }];
  const denial = await minutenTor({ store: { activeCallsForSql: async () => klingelt } }).urteil();
  assert.equal(denial, null, `Klingelzeit zaehlt nie, bekommen ${JSON.stringify(denial)}`);
});

test("minutes: das Kontingent kommt aus config.billing.minutenJeTarif - bei 35 gebuchten Minuten sperrt 30, 40 laesst durch", async () => {
  const usageEvents = [gebuchteMinuten(35)];
  const gesperrt = await minutenTor({ usageEvents, minutenJeTarif: kontingentAus({ MINUTEN_STARTER: "30", MINUTEN_PRO: "120" }) }).urteil();
  assert.equal(gesperrt?.status, HTTP_PAYMENT_REQUIRED, "starter=30, 35 gebucht -> 402");
  const frei = await minutenTor({ usageEvents, minutenJeTarif: kontingentAus({ MINUTEN_STARTER: "40", MINUTEN_PRO: "120" }) }).urteil();
  assert.equal(frei, null, `starter=40, 35 gebucht -> 5 Restminuten, bekommen ${JSON.stringify(frei)}`);
});

test("minutes: fehlt die Einstellung fuer den Tarif, ist das Kontingent 0 -> 402 grund=minutes", async () => {
  const denial = await minutenTor({ minutenJeTarif: kontingentAus({ MINUTEN_PRO: "120" }) }).urteil();
  assert.equal(denial?.status, HTTP_PAYMENT_REQUIRED, `ohne Einstellung -> 402, bekommen ${JSON.stringify(denial)}`);
  assert.equal(denial.body.error, "minutes");
});

test("minutes: ohne Periodenbeginn gibt es 0 Restminuten -> 402 grund=minutes", async () => {
  const denial = await minutenTor({ store: { tenantSubscription: () => ({ planSlug: "starter", zustand: "aktiv" }) } }).urteil();
  assert.equal(denial?.status, HTTP_PAYMENT_REQUIRED, `ohne Periode -> 402, bekommen ${JSON.stringify(denial)}`);
  assert.equal(denial.body.error, "minutes");
});

test("minutes: liest die gebuchten Minuten bei jedem Urteil frisch aus dem Speicher - Minuten aus einem anderen Prozess zaehlen", async () => {
  const gebucht = [];
  const tor = minutenTor({ usageEvents: gebucht });
  assert.equal(await tor.urteil(), null, "Vorbedingung: ohne gebuchte Minuten laesst das Tor durch");
  gebucht.push(gebuchteMinuten(30));
  const denial = await tor.urteil();
  assert.deepEqual(tor.gefragt, [["T", PERIODENBEGINN_ISO], ["T", PERIODENBEGINN_ISO]], "jedes Urteil liest ab dem Periodenbeginn des Abos");
  assert.equal(denial?.status, HTTP_PAYMENT_REQUIRED, `die inzwischen gebuchten 30 Minuten sperren, bekommen ${JSON.stringify(denial)}`);
});

test("minutes: scheitert das Lesen der gebuchten Minuten, lehnt das Tor ab und laesst nie durch", async () => {
  const denial = await minutenTor({
    store: {
      gebuchteSprachminuten: async () => {
        throw new Error("db weg");
      },
    },
  }).urteil();
  assert.ok(denial && denial.status >= HTTP_PAYMENT_REQUIRED, `Lesefehler -> Ablehnung, bekommen ${JSON.stringify(denial)}`);
});

test("minutes: scheitert das Lesen der laufenden Anrufe, lehnt das Tor ab und laesst nie durch", async () => {
  const denial = await minutenTor({
    store: {
      activeCallsForSql: async () => {
        throw new Error("db weg");
      },
    },
  }).urteil();
  assert.ok(denial && denial.status >= HTTP_PAYMENT_REQUIRED, `Lesefehler -> Ablehnung, bekommen ${JSON.stringify(denial)}`);
});

test("minutes: der Betreiber-Mandant ist ausgenommen", async () => {
  const gates = makeOutboundGates(
    makeDeps({ store: { tenantSubscription: () => ({}) }, config: { minutenJeTarif: kontingentAus({}) } }),
  ).gates.filter((g) => g.name === "minutes");
  const denial = await minutenUrteil(gates, baseCtx({ tenantId: BOOTSTRAP_TENANT_ID }));
  assert.equal(denial, null, "Betreiber ohne Abo und ohne Kontingent wird nicht minuten-gesperrt");
});

test("minutes: der Betreiber ruft auch an, wenn der Preis des Ziels nicht lesbar ist, ein Kunde nicht", async () => {
  const preisliste = {
    preisJeMinute: async () => {
      throw new Error("db weg");
    },
  };
  const gates = makeOutboundGates(makeDeps({ store: { preisliste } })).gates.filter((g) => g.name === "minutes");

  const betreiber = await minutenUrteil(gates, baseCtx({ tenantId: BOOTSTRAP_TENANT_ID }));
  const kunde = await minutenUrteil(gates, baseCtx());

  assert.deepEqual({ betreiber, kunde: kunde?.body.error }, { betreiber: null, kunde: "gate_error" });
});

test("kunde_lesen: Kette und zweite Quotenpruefung im Claim-Lock lesen den Kunden genau einmal je Anruf", async () => {
  const gelesen = [];
  const { gates, callQuotaDenial } = makeOutboundGates(
    makeDeps({
      store: {
        kunde: async (tenantId) => {
          gelesen.push(tenantId);
          return KUNDE;
        },
      },
    }),
  );
  const ctx = baseCtx({ kunde: undefined });
  const ergebnis = await runOutboundGates({ gates, ctx });
  assert.ok(ergebnis instanceof GatesBestanden, `die Kette laesst durch, bekommen ${JSON.stringify(ergebnis)}`);
  assert.equal(await callQuotaDenial(ctx, { zaehleAusgehend: async () => 0 }), null);
  assert.deepEqual(gelesen, ["T"]);
});

const PG_KUNDE = "t_minutentor_pg";
const PG_PERIODENBEGINN_SEKUNDEN = Date.parse("2026-01-01T00:00:00.000Z") / 1000;
const PG_GEBUCHT_ISO = "2026-01-03T10:00:00.000Z";
const PG_ABGEHOBEN_ISO = "2026-01-03T11:00:00.000Z";
const PG_BEENDET_ISO = "2026-01-03T11:10:00.000Z";
const PG_ZEITGRENZE = { timeout: 20_000 };
const PG_MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const PG_KUNDE_ANLEGEN = `INSERT INTO tenant (id, status, stripe_plan_slug, stripe_current_period_start, abo_zustand)
  VALUES ($1, 'active', 'starter', $2, 'aktiv')`;
const PG_BEENDETER_ANRUF = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, ended_at, billed_at)
  VALUES ($1, $2, $3, 'outbound', 'completed', $4, $4, $5, NULL)`;
const PG_ABGELEHNT = { status: HTTP_PAYMENT_REQUIRED, body: { error: "minutes" } };

function haltbareVerbindung(runner) {
  const zustand = { halt: null };
  const laeufer = {
    withClient: (arbeit) => {
      const { halt } = zustand;
      zustand.halt = null;
      if (!halt) return runner.withClient(arbeit);
      halt.erreicht();
      return halt.frei.then(() => runner.withClient(arbeit));
    },
  };
  function halteNaechste() {
    const halt = {};
    halt.erreichtVersprechen = new Promise((resolve) => {
      halt.erreicht = resolve;
    });
    halt.frei = new Promise((resolve) => {
      halt.freigeben = resolve;
    });
    zustand.halt = halt;
    return halt;
  }
  return { laeufer, halteNaechste };
}

async function pgSpeicher(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function pgMinutenTore() {
  const { db, runner } = await makePgTestStore();
  await db.query(PG_MANDANT_SETZEN, [PG_KUNDE]);
  await db.query(PG_KUNDE_ANLEGEN, [PG_KUNDE, PG_PERIODENBEGINN_SEKUNDEN]);
  const verbindung = haltbareVerbindung(runner);
  const a = await pgSpeicher(verbindung.laeufer);
  const b = await pgSpeicher(runner);
  const torVon = (store) => {
    const [minuten] = makeOutboundGates({ ...makeDeps({ config: { minutenJeTarif: KONTINGENT_JE_TARIF } }), store: { ...store, preisliste: defaultStore().preisliste } }).gates.filter((g) => g.name === "minutes");
    return () => minuten.run(baseCtx({ tenantId: PG_KUNDE }));
  };
  const bucht = (menge, kennung) =>
    b.recordUsageEventBestaetigt({ ...gebuchteMinuten(menge, PG_GEBUCHT_ISO), id: `ue_minutentor_pg_${kennung}`, tenantId: PG_KUNDE });
  return { db, a, b, torA: torVon(a), torB: torVon(b), bucht, halteNaechste: verbindung.halteNaechste };
}

function urteilVorFreigabe(t, urteil) {
  return new Promise((resolve, reject) => {
    const abbruch = () => reject(new Error("minutes: kein Urteil, solange das Buchen haengt"));
    if (t.signal.aborted) return abbruch();
    t.signal.addEventListener("abort", abbruch, { once: true });
    Promise.resolve(urteil)
      .then(resolve, reject)
      .finally(() => t.signal.removeEventListener("abort", abbruch));
  });
}

test("minutes mit echtem pg-Speicher: haengt das Buchen weiterer Minuten, laesst das Tor bei 10 von 30 gebuchten Minuten vor der Freigabe zu", PG_ZEITGRENZE, async (t) => {
  const { a, torA, bucht, halteNaechste } = await pgMinutenTore();
  await bucht(10, "zehn");
  const halt = halteNaechste();
  const gebucht = a.recordUsageEventBestaetigt({ ...gebuchteMinuten(20, PG_GEBUCHT_ISO), id: "ue_minutentor_pg_haengt", tenantId: PG_KUNDE });
  try {
    await halt.erreichtVersprechen;
    assert.equal(await urteilVorFreigabe(t, torA()), null, "20 Restminuten: zugelassen, ohne auf das Buchen zu warten");
  } finally {
    halt.freigeben();
    await gebucht;
  }
});

test("minutes mit echtem pg-Speicher: 20 gebuchte Minuten und ein beendeter, nicht abgerechneter 10-Minuten-Anruf ohne Buchung -> 402 minutes auf beiden Instanzen", PG_ZEITGRENZE, async () => {
  const { db, torA, torB, bucht } = await pgMinutenTore();
  await bucht(20, "zwanzig");
  await db.query(PG_MANDANT_SETZEN, [PG_KUNDE]);
  await db.query(PG_BEENDETER_ANRUF, ["call_minutentor_pg_offen", PG_KUNDE, "token_minutentor_pg", PG_ABGEHOBEN_ISO, PG_BEENDET_ISO]);

  assert.deepEqual(urteilKern(await torA()), PG_ABGELEHNT, "Instanz A zaehlt die geschuldeten 10 Minuten");
  assert.deepEqual(urteilKern(await torB()), PG_ABGELEHNT, "Instanz B zaehlt sie ebenso, nicht nur die Instanz, auf der die Buchung scheiterte");
});

function urteilKern(urteil) {
  return urteil && { status: urteil.status, body: urteil.body };
}

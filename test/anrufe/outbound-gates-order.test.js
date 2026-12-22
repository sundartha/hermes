import { test } from "node:test";
import assert from "node:assert/strict";
import { makeOutboundGates, runOutboundGates } from "../../src/telephony/outbound-gates.ts";
import { GatesBestanden } from "../../src/telephony/gates-bestanden.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { KONTINGENT_JE_TARIF, aboMitFreienMinuten, nutzungsereignisseNachgeladen } from "../helpers/freie-minuten.js";

const EXPECTED_ORDER = [
  "outbound_frozen",
  "resolve_identity",
  "tenant_reject",
  "kunde_lesen",
  "normalize_target",
  "trunk_zero_normalized",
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

function defaultStore() {
  return {
    anrufpauseGelesen: async () => false,
    countOutboundCallsSince: () => 0,
    tenantPrivateNumber: () => null,
    tenantGeo: () => ({ country: "DE" }),
    load: () => ({
      numbers: [{ tenantId: "T", status: "active", provider: "telnyx", e164: "+491700000000" }],
      usageEvents: [],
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
    nutzungsereignisseNachladen: nutzungsereignisseNachgeladen,
    activeCallsForSql: async () => [],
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
    b: {},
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
  assert.equal(denial.audit.detail, `to=${VALID_TO} grund=frozen`);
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
      { event: "place_call_denied", grund: "frozen", detail: `to=${VALID_TO} grund=frozen${zusatz}` },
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
  assert.equal(denial.audit.detail, `to=${VALID_TO} grund=tenant_unbekannt requestedBy=alice`);
});

test("trunk_zero_normalized: Trunk-0 nach Laendervorwahl im normalisierten to -> 400, audit null", async () => {
  const { gates } = makeOutboundGates(makeDeps());
  const ctx = baseCtx({ to: "+4901737123456" });
  const denial = await gateBy(gates, "trunk_zero_normalized").run(ctx);
  assert.equal(denial.status, 400);
  assert.equal(denial.audit, null);
});

test("kyc: store.kycReached=false -> 403 grund=kyc tenant=... requestedBy=...", async () => {
  const { gates } = makeOutboundGates(makeDeps({ store: { kycReached: () => false } }));
  const denial = await gateBy(gates, "kyc").run(baseCtx());
  assert.equal(denial.status, 403);
  assert.equal(denial.audit.detail, `to=${VALID_TO} grund=kyc tenant=T requestedBy=owner`);
});

test("owner_name: kein registrierter Auftraggeber-Name -> 403 grund=keine_identitaet", async () => {
  const { gates } = makeOutboundGates(
    makeDeps({ store: { tenantContext: () => ({ ownerName: "" }), kunde: async () => ({ ...KUNDE, ownerName: "" }) } }),
  );
  const denial = await gateBy(gates, "owner_name").run(baseCtx({ kunde: { ...KUNDE, ownerName: "" } }));
  assert.equal(denial.status, 403);
  assert.equal(denial.audit.detail, `to=${VALID_TO} grund=keine_identitaet tenant=T requestedBy=owner`);
});

test("number_gate: ungueltiges E.164-Format -> 400, audit null (Sonderfall)", async () => {
  const { gates } = makeOutboundGates(makeDeps());
  const ctx = baseCtx({ to: "keine-nummer" });
  const denial = await gateBy(gates, "number_gate").run(ctx);
  assert.equal(denial.status, 400);
  assert.equal(denial.audit, null);
});

test("number_gate: Denylist (Satelliten-Prefix) -> 403 grund=denylist requestedBy=..., kein tenant", async () => {
  const { gates } = makeOutboundGates(makeDeps());
  const ctx = baseCtx({ to: "+870123456789" });
  const denial = await gateBy(gates, "number_gate").run(ctx);
  assert.equal(denial.status, 403);
  assert.equal(denial.audit.detail, `to=${ctx.to} grund=denylist praefix=+870 requestedBy=owner`);
  assert.ok(!denial.audit.detail.includes("tenant="));
});

test("number_gate: LAND-Gate (config.safety.allowedCountryCodes) -> 403 grund=land", async () => {
  const { gates } = makeOutboundGates(makeDeps());
  const ctx = baseCtx({ to: "+15551234567" });
  const denial = await gateBy(gates, "number_gate").run(ctx);
  assert.equal(denial.status, 403);
  assert.match(denial.audit.detail, /grund=land/);
});

test("OUT-03 (Mechanismus, gruen) - das Tenant-Profil kann das Laender-Gate nur einschraenken, nie erweitern", async () => {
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

test("OUT-22 (Mechanismus, gruen) - leere/undefinierte Profil-allowedCountryCodes bedeuten keine Zusatz-Einschraenkung", async () => {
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

test("OUT-28 (Mechanismus, gruen) - bei einem gueltigen US-Ziel entscheidet deterministisch das erste verletzte Gate", async () => {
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
  const ctx = baseCtx({ b: { context: "kein-objekt" } });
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
    `to=${VALID_TO} grund=keine_tenant_nummer tenant=T requestedBy=owner`,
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

test("GAP-19 (SOLL, rot) - ein Anruf unter fremdlaendischer Absender-DID passiert die Gate-Kette nicht unbemerkt", async () => {
  const { gates } = makeOutboundGates(
    makeDeps({
      store: {
        load: () => ({
          numbers: [{ tenantId: "T", status: "active", provider: "telnyx", e164: FREMDLAENDISCHE_DID }],
        }),
      },
    }),
  );
  const ctx = baseCtx();
  let denial = null;
  for (const gate of gates) {
    denial = await gate.run(ctx);
    if (denial) break;
  }

  assert.equal(ctx.fromNumber, FREMDLAENDISCHE_DID, "Vorbedingung: der Absender ist wirklich die US-DID");
  assert.ok(
    denial,
    "kein Gate sieht, dass ein deutscher Tenant ein deutsches Ziel unter US-Nummer anruft - " +
      "weder Ablehnung noch Audit-Spur, obwohl genau diese Konstellation Zustellraten und Rufnummern-Reputation kostet",
  );
});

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
  assert.equal(denial.audit.detail, `to=${VALID_TO} grund=herkunft tenant=T requestedBy=owner`);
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
  assert.equal(ergebnis.audit.detail, `to=${VALID_TO} grund=gate_error gate=kyc`);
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
  assert.equal(gesperrt.audit.detail, `to=${VALID_TO} grund=kyc tenant=T requestedBy=owner`);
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
  const zustand = { numbers: [], usageEvents };
  const gates = makeOutboundGates(
    makeDeps({ store: { load: () => zustand, ...store }, config: { minutenJeTarif } }),
  ).gates.filter((g) => g.name === "minutes");
  return { zustand, urteil: () => minutenUrteil(gates, baseCtx()) };
}

test("minutes: 30 von 30 Minuten der Periode gebucht -> 402 grund=minutes tenant=..., kein requestedBy", async () => {
  const denial = await minutenTor({ usageEvents: [gebuchteMinuten(30)] }).urteil();
  assert.equal(denial?.status, HTTP_PAYMENT_REQUIRED, `0 Restminuten -> 402, bekommen ${JSON.stringify(denial)}`);
  assert.equal(denial.body.error, "minutes", "error ist der Sperrgrund, kein Satz");
  assert.equal(denial.audit.detail, `to=${VALID_TO} grund=minutes tenant=T`);
});

test("minutes: 29 von 30 Minuten gebucht, kein laufender Anruf -> 1 Restminute, das Tor laesst durch", async () => {
  const denial = await minutenTor({ usageEvents: [gebuchteMinuten(29)] }).urteil();
  assert.equal(denial, null, `1 Restminute -> durch, bekommen ${JSON.stringify(denial)}`);
});

test("minutes: Minuten vor dem Periodenbeginn zaehlen nicht", async () => {
  const denial = await minutenTor({ usageEvents: [gebuchteMinuten(30, VOR_DER_PERIODE_ISO)] }).urteil();
  assert.equal(denial, null, `30 Minuten der vorigen Periode -> volles Kontingent, bekommen ${JSON.stringify(denial)}`);
});

test("minutes: ohne gebuchte Minuten verbraucht allein ein laufender, abgehobener Anruf die Restminuten -> 402 grund=minutes", async () => {
  const laufend = [{ id: "call_laufend", answeredAt: PERIODENBEGINN_ISO }];
  const denial = await minutenTor({ store: { activeCallsForSql: async () => laufend } }).urteil();
  assert.equal(denial?.status, HTTP_PAYMENT_REQUIRED, `der laufende Anruf zaehlt seine angefangenen Minuten, bekommen ${JSON.stringify(denial)}`);
  assert.equal(denial.body.error, "minutes");
});

test("minutes: ein laufender, noch nicht abgehobener Anruf zaehlt keine Minute", async () => {
  const klingelt = [{ id: "call_klingelt", answeredAt: null }];
  const denial = await minutenTor({ store: { activeCallsForSql: async () => klingelt } }).urteil();
  assert.equal(denial, null, `Klingelzeit zaehlt nie, bekommen ${JSON.stringify(denial)}`);
});

test("minutes: das Kontingent kommt aus config.billing.minutenJeTarif - bei 35 gebuchten Minuten sperrt 30, 40 laesst durch", async () => {
  const usageEvents = [gebuchteMinuten(35)];
  const gesperrt = await minutenTor({ usageEvents, minutenJeTarif: { starter: 30, business: 120 } }).urteil();
  assert.equal(gesperrt?.status, HTTP_PAYMENT_REQUIRED, "starter=30, 35 gebucht -> 402");
  const frei = await minutenTor({ usageEvents, minutenJeTarif: { starter: 40, business: 120 } }).urteil();
  assert.equal(frei, null, `starter=40, 35 gebucht -> 5 Restminuten, bekommen ${JSON.stringify(frei)}`);
});

test("minutes: fehlt die Einstellung fuer den Tarif, ist das Kontingent 0 -> 402 grund=minutes", async () => {
  const denial = await minutenTor({ minutenJeTarif: { starter: undefined, business: 120 } }).urteil();
  assert.equal(denial?.status, HTTP_PAYMENT_REQUIRED, `ohne Einstellung -> 402, bekommen ${JSON.stringify(denial)}`);
  assert.equal(denial.body.error, "minutes");
});

test("minutes: ohne Periodenbeginn gibt es 0 Restminuten -> 402 grund=minutes", async () => {
  const denial = await minutenTor({ store: { tenantSubscription: () => ({ planSlug: "starter", zustand: "aktiv" }) } }).urteil();
  assert.equal(denial?.status, HTTP_PAYMENT_REQUIRED, `ohne Periode -> 402, bekommen ${JSON.stringify(denial)}`);
  assert.equal(denial.body.error, "minutes");
});

test("minutes: laedt die Nutzungsereignisse ab Periodenbeginn nach, bevor es entscheidet - Minuten aus einem anderen Prozess zaehlen", async () => {
  const nachgeladen = [];
  const tor = minutenTor({
    store: {
      nutzungsereignisseNachladen: async (tenantId, optionen) => {
        nachgeladen.push([tenantId, optionen]);
        tor.zustand.usageEvents.push(gebuchteMinuten(30));
        return true;
      },
    },
  });
  const denial = await tor.urteil();
  assert.deepEqual(nachgeladen, [["T", { abIso: PERIODENBEGINN_ISO }]], "nachgeladen wird ab dem Periodenbeginn des Abos");
  assert.equal(denial?.status, HTTP_PAYMENT_REQUIRED, `die nachgeladenen 30 Minuten sperren, bekommen ${JSON.stringify(denial)}`);
});

test("minutes: scheitert das Nachladen der gebuchten Minuten, lehnt das Tor ab und laesst nie durch", async () => {
  const denial = await minutenTor({
    store: {
      nutzungsereignisseNachladen: async () => {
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
    makeDeps({ store: { tenantSubscription: () => ({}) }, config: { minutenJeTarif: { starter: undefined, business: undefined } } }),
  ).gates.filter((g) => g.name === "minutes");
  const denial = await minutenUrteil(gates, baseCtx({ tenantId: BOOTSTRAP_TENANT_ID }));
  assert.equal(denial, null, "Betreiber ohne Abo und ohne Kontingent wird nicht minuten-gesperrt");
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

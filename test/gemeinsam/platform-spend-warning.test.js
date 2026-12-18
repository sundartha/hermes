import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  claimPlatformSpendWarning,
} from "../../src/store/state-ops.js";
import { emptyUsage } from "../../src/store.js";
import { makeOutboundGates } from "../../src/telephony/outbound-gates.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makePgTestStore } from "../pg-helpers.js";


const TENANT_A = "tenant_a";
const CFG = { platformSpendCapCents: 1000, platformSpendWarnPercent: 80 };
const JULY_ISO = "2026-07-15T10:00:00.000Z";
const AUGUST_ISO = "2026-08-01T00:00:00.000Z";

function buildState(costCents) {
  const s = makeDefaultState();
  s.usage[TENANT_A] = { ...emptyUsage(), costCents };
  return s;
}

test("T1 rot-vor-Fix (a): zwei aufeinanderfolgende Ueberschreitungen im selben Monat -> genau EIN Ereignis", () => {
  const s = buildState(900);
  const first = claimPlatformSpendWarning(s, CFG, JULY_ISO);
  assert.deepEqual(first, { totalCents: 900, monthKey: "2026-07" });
  const second = claimPlatformSpendWarning(s, CFG, JULY_ISO);
  assert.equal(second, null, "zweiter Aufruf im selben Monat ist ein No-op");
});

test("T2 rot-vor-Fix (b): Verbrauch knapp UNTER der Schwelle -> keine Meldung", () => {
  const s = buildState(799);
  assert.equal(claimPlatformSpendWarning(s, CFG, JULY_ISO), null);
});

test("T2b Grenzwert exakt an der Schwelle (>=, G3-Grenzfall) -> feuert", () => {
  const s = buildState(800);
  assert.deepEqual(claimPlatformSpendWarning(s, CFG, JULY_ISO), {
    totalCents: 800,
    monthKey: "2026-07",
  });
});

test("T3 rot-vor-Fix (c): Monatswechsel -> genau EIN weiteres Ereignis mit neuem Monatsschluessel", () => {
  const s = buildState(900);
  assert.ok(claimPlatformSpendWarning(s, CFG, JULY_ISO), "Juli meldet");
  const second = claimPlatformSpendWarning(s, CFG, AUGUST_ISO);
  assert.deepEqual(second, { totalCents: 900, monthKey: "2026-08" });
});

test("T4 rot-vor-Fix (e): PLATFORM_SPEND_WARN_PERCENT=0 -> Warnung AUS, byte-identisch zum Bestand", () => {
  const s = buildState(999_999);
  const cfgOff = { platformSpendCapCents: 1000, platformSpendWarnPercent: 0 };
  assert.equal(claimPlatformSpendWarning(s, cfgOff, JULY_ISO), null);
  assert.equal(s.platformSpendWarnedMonth, null, "Marker bleibt unangetastet");
});

test("T5 In-Flight-Reserven zaehlen mit (die Warnung sieht denselben Ist-Stand wie das Reserve-Gate)", () => {
  const settledOnly = buildState(700);
  assert.equal(claimPlatformSpendWarning(settledOnly, CFG, JULY_ISO), null);

  const withReserve = buildState(700);
  withReserve.reservations[TENANT_A] = 200;
  assert.deepEqual(claimPlatformSpendWarning(withReserve, CFG, JULY_ISO), {
    totalCents: 900,
    monthKey: "2026-07",
  });
});

test("T6 unlesbares nowIso zweimal -> ZWEI Ereignisse, Marker bleibt unangetastet (nie stumm)", () => {
  const s = buildState(900);
  const first = claimPlatformSpendWarning(s, CFG, "kaputt");
  assert.deepEqual(first, { totalCents: 900, monthKey: null });
  const second = claimPlatformSpendWarning(s, CFG, "kaputt");
  assert.deepEqual(second, { totalCents: 900, monthKey: null }, "kein gespeicherter Marker -> wieder laut");
  assert.equal(s.platformSpendWarnedMonth, null);
});

const MARKER_SPALTE = "platform_spend_warned_month";

async function datenbankInhalt(db) {
  const tabellen = (await db.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name",
  )).rows.map((zeile) => zeile.table_name);
  const inhalt = [];
  for (const tabelle of tabellen) {
    const zeilen = (await db.query(`SELECT row_to_json(t)::text AS zeile FROM "${tabelle}" t`)).rows;
    inhalt.push(...zeilen.map((zeile) => zeile.zeile));
  }
  return inhalt;
}

test("T7 Ephemeralitaet: platformSpendWarnedMonth erscheint NIE in der Datenbank", async () => {
  const { store, db } = await makePgTestStore();

  const s = store.load();
  s.usage[TENANT_A] = { ...emptyUsage(), costCents: 900 };

  const claimed = store.claimPlatformSpendWarning(CFG, JULY_ISO);
  assert.deepEqual(claimed, { totalCents: 900, monthKey: "2026-07" });

  await store.save();
  await store.drainFlushes();
  const spalten = (await db.query(
    "SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = $1",
    [MARKER_SPALTE],
  )).rows;
  assert.deepEqual(spalten, [], "platformSpendWarnedMonth ist strukturell von der Datenbank ausgeschlossen");
  assert.deepEqual(
    (await datenbankInhalt(db)).filter((zeile) => zeile.includes(claimed.monthKey)),
    [],
    "der Monatsschluessel der Warnung steht in keiner Zeile der Datenbank",
  );

  assert.equal(store.claimPlatformSpendWarning(CFG, JULY_ISO), null);
});

const VALID_TO = "+491711234567";
const TENANT = "T";

function baseCtx(overrides = {}) {
  return {
    to: VALID_TO,
    tenantId: TENANT,
    requestedBy: "owner",
    fromNumber: "+491700000000",
    outboundProvider: "telnyx",
    ...overrides,
  };
}

function makeGateDeps(o = {}) {
  return {
    store: {
      withStoreLock: (fn) => fn(),
      ...o.store,
    },
    config: withConfigNamespaces({ platformAlertSmsTo: "", ...o.config }),
    requestTenant: () => TENANT,
    internalIdentity: () => null,
    OWNER_ID: "owner",
    TENANT_REJECT: "reject",
    audit: o.audit ?? (() => {}),
    messaging: o.messaging ?? (() => ({ sendSms: () => Promise.resolve() })),
  };
}

test("T19: erreicht der Kunde das Stundenlimit, nennt der Audit-Zusatz den Anfragenden", async () => {
  const deps = makeGateDeps({
    store: { countOutboundCallsSince: () => 5 },
    config: { maxCallsPerHour: 3 },
  });
  const { callQuotaDenial } = makeOutboundGates(deps);
  const ergebnis = await callQuotaDenial(baseCtx({ profile: { maxCallsPerHour: 1 } }));
  assert.equal(ergebnis.status, 429);
  assert.equal(ergebnis.audit.grund, "stundenlimit");
  assert.equal(ergebnis.audit.detail, `to=${VALID_TO} grund=stundenlimit requestedBy=owner`);
});

test("T20: ist der Kunde bei den Leitungsplaetzen voll, nennt der Audit-Zusatz Mandant und Anfragenden", async () => {
  const { leitungsplatzAblehnung } = await import("../../src/telephony/outbound-gates.ts");
  const { LEITUNGSPLATZ_ENTSCHEIDUNG } = await import("../../src/store.js");
  const ergebnis = leitungsplatzAblehnung({ ctx: baseCtx(), entscheidung: LEITUNGSPLATZ_ENTSCHEIDUNG.KUNDE_VOLL });
  assert.equal(ergebnis.status, 429);
  assert.equal(ergebnis.audit.detail, `to=${VALID_TO} grund=gleichzeitig_limit tenant=${TENANT} requestedBy=owner`);
});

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
import { starteBetterStackAttrappe } from "./better-stack-attrappe.mjs";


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
const DEFAULT_WARNING = { totalCents: 1005, monthKey: "2026-07" };

function baseCtx(overrides = {}) {
  return {
    to: VALID_TO,
    tenantId: TENANT,
    requestedBy: "owner",
    reserveCents: 60,
    fromNumber: "+491700000000",
    outboundProvider: "telnyx",
    ...overrides,
  };
}

function makeGateDeps(o = {}) {
  return {
    store: {
      withStoreLock: (fn) => fn(),
      tryReserveOutboundBudget: () => true,
      reserveExceedsBudget: () => false,
      tenantBudgetSnapshot: () => ({ capCents: 1000, spentCents: 0, remainingCents: 1000 }),
      claimPlatformSpendWarning: () => DEFAULT_WARNING,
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

const gateBy = (gates, name) => gates.find((g) => g.name === name);

test("T8 rot-vor-Fix (d): Warnung feuert -> audit genau 1x, Detail traegt NUR Summe+Monat", async () => {
  const auditCalls = [];
  const deps = makeGateDeps({
    audit: (event, req, detail) => auditCalls.push({ event, req, detail }),
  });
  const { gates } = makeOutboundGates(deps);
  await gateBy(gates, "reserve_budget").run(baseCtx());

  assert.equal(auditCalls.length, 1);
  assert.deepEqual(auditCalls[0], {
    event: "platform_spend_warning",
    req: null,
    detail: "summe_cents=1005 monat=2026-07",
  });
  assert.ok(!auditCalls[0].detail.includes("tenant"), "keine tenantId im Audit-Detail");
  assert.ok(!auditCalls[0].detail.includes("to="), "kein Ziel im Audit-Detail");
  assert.ok(!auditCalls[0].detail.includes(TENANT), "kein Tenant-Token im Audit-Detail");
});

test("T9: der Call bleibt erlaubt (null), obwohl die Warnung feuert", async () => {
  const { gates } = makeOutboundGates(makeGateDeps());
  const result = await gateBy(gates, "reserve_budget").run(baseCtx());
  assert.equal(result, null);
});

test("T10: abgelehnte Better-Stack-Meldung (HTTP 500) beeintraechtigt den Anruf NICHT, der Fehler wird geloggt", async () => {
  const logs = [];
  const origError = console.error;
  const eingang = await starteBetterStackAttrappe({ antwortStatus: 500 });
  try {
    const deps = makeGateDeps({ config: { betterstackAlertUrl: eingang.url } });
    const { gates } = makeOutboundGates(deps);
    console.error = (...a) => logs.push(a.map(String).join(" "));
    const result = await gateBy(gates, "reserve_budget").run(baseCtx());
    assert.equal(result, null, "der Anruf laeuft normal weiter");
    await eingang.aufMeldungen(1);
    await eingang.schranke();
    assert.ok(logs.some((l) => l.includes("spend-warning:2026-07 nicht zugestellt: HTTP 500")), "der Fehler wurde geloggt");
  } finally {
    console.error = origError;
    await eingang.close();
  }
});

test("T11: synchron werfendes messaging() beeintraechtigt den Anruf NICHT", async () => {
  const deps = makeGateDeps({
    config: { platformAlertSmsTo: "+491234567890" },
    messaging: () => {
      throw new Error("boom-sync");
    },
  });
  const { gates } = makeOutboundGates(deps);
  const result = await gateBy(gates, "reserve_budget").run(baseCtx());
  assert.equal(result, null);
});

test("T12: werfendes claimPlatformSpendWarning -> KEIN 402, KEINE haengende Reserve", async () => {
  const deps = makeGateDeps({
    store: {
      claimPlatformSpendWarning: () => {
        throw new Error("boom-claim");
      },
    },
  });
  const { gates } = makeOutboundGates(deps);
  const result = await gateBy(gates, "reserve_budget").run(baseCtx());
  assert.equal(result, null, "der Anruf laeuft normal weiter, keine Ablehnung");
});

test("T13: PLATFORM_ALERT_SMS_TO leer -> nur Audit, messaging() wird NIE aufgerufen", async () => {
  const auditCalls = [];
  let messagingCalls = 0;
  const deps = makeGateDeps({
    audit: (event, req, detail) => auditCalls.push({ event, req, detail }),
    messaging: () => {
      messagingCalls++;
      return { sendSms: () => Promise.resolve() };
    },
    config: { platformAlertSmsTo: "" },
  });
  const { gates } = makeOutboundGates(deps);
  await gateBy(gates, "reserve_budget").run(baseCtx());
  assert.equal(auditCalls.length, 1);
  assert.equal(messagingCalls, 0);
});

test("T14: claimPlatformSpendWarning liefert null (keine Ueberschreitung) -> weder Audit noch SMS", async () => {
  const auditCalls = [];
  let messagingCalls = 0;
  const deps = makeGateDeps({
    store: { claimPlatformSpendWarning: () => null },
    audit: (event, req, detail) => auditCalls.push({ event, req, detail }),
    messaging: () => {
      messagingCalls++;
      return { sendSms: () => Promise.resolve() };
    },
    config: { platformAlertSmsTo: "+491234567890" },
  });
  const { gates } = makeOutboundGates(deps);
  const result = await gateBy(gates, "reserve_budget").run(baseCtx());
  assert.equal(result, null, "Gate-Verhalten bleibt byte-identisch");
  assert.equal(auditCalls.length, 0);
  assert.equal(messagingCalls, 0);
});

test("T15: im Folgemonat geht genau ein weiterer Vorfall mit neuem incident.id, im selben Monat keiner, keine SMS", async () => {
  const eingang = await starteBetterStackAttrappe();
  const warnungen = [
    { totalCents: 900, monthKey: "2026-11" },
    null,
    { totalCents: 950, monthKey: "2026-12" },
  ];
  try {
    const deps = makeGateDeps({
      store: { claimPlatformSpendWarning: () => warnungen.shift() },
      config: { betterstackAlertUrl: eingang.url, platformAlertSmsTo: "+491234567890" },
      messaging: () => assert.fail("keine SMS"),
    });
    const { gates } = makeOutboundGates(deps);
    for (let i = 0; i < 3; i++) await gateBy(gates, "reserve_budget").run(baseCtx());
    await eingang.aufMeldungen(2);
    await eingang.schranke();
    assert.deepEqual(
      eingang.meldungen.map(({ id, status, text }) => [id, status, text]),
      [
        ["spend-warning:2026-11", "alert", "[Hermes] Plattform-Warnschwelle erreicht: summe_cents=900 monat=2026-11"],
        ["spend-warning:2026-12", "alert", "[Hermes] Plattform-Warnschwelle erreicht: summe_cents=950 monat=2026-12"],
      ],
    );
  } finally {
    await eingang.close();
  }
});

test("T16: ohne Warnung (null) bleibt die Reservierung still: kein Fehlerlog, kein Audit, Anruf erlaubt", async () => {
  const origError = console.error;
  const logs = [];
  const auditCalls = [];
  try {
    console.error = (...a) => logs.push(a.map(String).join(" "));
    const deps = makeGateDeps({
      store: { claimPlatformSpendWarning: () => null },
      audit: (event) => auditCalls.push(event),
    });
    const { gates } = makeOutboundGates(deps);
    const result = await gateBy(gates, "reserve_budget").run(baseCtx());
    assert.equal(result, null);
  } finally {
    console.error = origError;
  }
  assert.deepEqual(logs, []);
  assert.deepEqual(auditCalls, []);
});

async function laufMitWerfendemAudit(t, geworfen) {
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile.map(String).join(" ")));
  const deps = makeGateDeps({
    audit: () => {
      throw geworfen;
    },
  });
  const { gates } = makeOutboundGates(deps);
  const ergebnis = await gateBy(gates, "reserve_budget").run(baseCtx());
  return { ergebnis, zeilen };
}

test("T12: Fehler der Ausgabenwarnung ohne Error-Typ steht mit Text im Betreiber-Log, der Anruf bleibt erlaubt", async (t) => {
  const { ergebnis, zeilen } = await laufMitWerfendemAudit(t, "kaputt-als-text");
  assert.equal(ergebnis, null);
  assert.deepEqual(zeilen, ["[platform_spend_warning] kaputt-als-text"]);
});

test("T13: Error der Ausgabenwarnung meldet seine Nachricht im Betreiber-Log", async (t) => {
  const { zeilen } = await laufMitWerfendemAudit(t, new Error("audit-boom"));
  assert.deepEqual(zeilen, ["[platform_spend_warning] audit-boom"]);
});


test("T14: scheitert die Reservierung mit einem Error, steht dessen Nachricht im Betreiber-Log und der Anruf wird mit reserve_error abgelehnt", async (t) => {
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile.map(String).join(" ")));
  const deps = makeGateDeps({
    store: {
      tryReserveOutboundBudget: () => {
        throw new Error("speicher-defekt");
      },
    },
  });
  const ergebnis = await gateBy(makeOutboundGates(deps).gates, "reserve_budget").run(baseCtx());
  assert.equal(ergebnis.status, 402);
  assert.equal(ergebnis.audit.grund, "reserve_error");
  assert.equal(ergebnis.body.error, "reserve_error", "error ist der Sperrgrund, kein Satz");
  assert.deepEqual(zeilen, [`[place_call] reserve fehlgeschlagen tenant=${TENANT}: speicher-defekt`]);
});

test("T15: meldet die Datenbank-Reservierung die Decke ohne Restwert, bleibt es bei der Meldung, dass der Stand nicht lesbar ist", async () => {
  const deps = {
    ...makeGateDeps({ store: { releaseOutboundReserveCents: () => {} } }),
    budgetReservierung: { reservieren: async () => ({ reserviert: false, grund: "decke" }) },
  };
  const ergebnis = await gateBy(makeOutboundGates(deps).gates, "reserve_budget").run(baseCtx());
  assert.equal(ergebnis.status, 402);
  assert.equal(ergebnis.audit.grund, "reserve_erschoepft");
  assert.equal(
    ergebnis.body.error,
    "reserve_erschoepft",
    "error ist der Sperrgrund, kein Satz",
  );
});

test("T16: meldet die Datenbank-Reservierung die Decke mit Restwert, lehnt der Anruf mit reserve_ueber_rest ab", async () => {
  const deps = {
    ...makeGateDeps({ store: { releaseOutboundReserveCents: () => {} } }),
    budgetReservierung: { reservieren: async () => ({ reserviert: false, grund: "decke", verbleibendCents: 25 }) },
  };
  const ergebnis = await gateBy(makeOutboundGates(deps).gates, "reserve_budget").run(baseCtx());
  assert.equal(ergebnis.status, 402);
  assert.equal(ergebnis.audit.grund, "reserve_ueber_rest");
});

test("T17: scheitert die Meldung der Ausgabenwarnung samt Log-Ausgabe, steht der Fehler im Log und der Anruf laeuft weiter", async (t) => {
  const eingang = await starteBetterStackAttrappe({ antwortStatus: 500 });
  const zeilen = [];
  let gesehen;
  const erwartet = new Promise((bereit) => {
    gesehen = bereit;
  });
  t.mock.method(console, "error", (...teile) => {
    const zeile = teile.map(String).join(" ");
    zeilen.push(zeile);
    if (zeile.startsWith("[platform_spend_warning]")) gesehen();
    if (zeile.includes("nicht zugestellt")) throw new Error("log-senke-defekt");
  });
  try {
    const { gates } = makeOutboundGates(makeGateDeps({ config: { betterstackAlertUrl: eingang.url } }));
    const ergebnis = await gateBy(gates, "reserve_budget").run(baseCtx());
    await erwartet;
    assert.equal(ergebnis, null);
    assert.ok(zeilen.includes("[platform_spend_warning] log-senke-defekt"));
  } finally {
    await eingang.close();
  }
});

test("T18: wirft die Reservierung null, wird der Anruf mit reserve_error (402) abgelehnt", async (t) => {
  t.mock.method(console, "error", () => {});
  const deps = makeGateDeps({
    store: {
      tryReserveOutboundBudget: () => {
        throw null;
      },
    },
  });
  const ergebnis = await gateBy(makeOutboundGates(deps).gates, "reserve_budget").run(baseCtx());
  assert.equal(ergebnis.status, 402);
  assert.equal(ergebnis.audit.grund, "reserve_error");
});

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

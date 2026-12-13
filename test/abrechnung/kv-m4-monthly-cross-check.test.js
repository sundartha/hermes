import { test } from "node:test";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  createCall,
  recordUsageEvent,
  recordCallCostEvidence,
  crossCheckDueMonthKey,
} from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { REIFE, USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { KOSTENART } from "../../src/billing/kostenarten.ts";
import { makeCostCrossCheck } from "../../src/billing/cost-cross-check.ts";
import { runSweepTick } from "../../src/boot.js";
import { makeStubStore, fakeConfig, fakeVoiceControl } from "../cost-truing-harness.js";
import { captureConsole } from "../helpers.js";
import { fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";
import { warteBis } from "../pg-helpers.js";

const NON_TELNYX_PROVIDER = "altanbieter";
const ZEITGRENZE_MS = 120_000;

const NOW_ISO = "2026-08-15T12:00:00.000Z";
const DUE_MONTH_KEY = "2026-07";
const OTHER_MONTH_KEY = "2026-06";

function makeTruedCall(state, { monthKey, actualCostMicroCents, provider = PROVIDER.TELNYX, costTruedAt = "2026-07-20T00:00:00.000Z" }) {
  const call = createCall(state, {
    direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID, provider,
  });
  call.estimatedCostSpendMonthKey = monthKey;
  call.costTruedAt = costTruedAt;
  call.actualCostMicroCents = actualCostMicroCents;
  return call;
}

const TELNYX_BUCH_MICRO_CENTS = 40_100;
const EL_BUCH_MICRO_CENTS = 560_000;
const RAUSCHEN_MICRO_CENTS = 999_999;

function seedBuchzeile(state, { callId, traeger, mikroCents }) {
  return recordCallCostEvidence(state, {
    callId, traeger, reife: REIFE.BELEGT, betragMikroCents: mikroCents, waehrung: "USD", quelle: "sweep_kostenbeleg",
  }).evidence;
}

function makeLedgerEvent(state, { kind, costCents, occurredAt }) {
  return recordUsageEvent(state, {
    tenantId: BOOTSTRAP_TENANT_ID, kind, quantity: 1, costCents, occurredAt,
  });
}

test("KV-M4-1 Rechnungstest mit gestellten Zahlen: drei Rohwerte und zwei Differenzen exakt, inkl. Waehrungs-Umrechnung mit NICHT-neutraler Rate", async () => {
  const state = makeDefaultState();

  makeTruedCall(state, { monthKey: DUE_MONTH_KEY, actualCostMicroCents: 600_000_000 });
  makeTruedCall(state, { monthKey: DUE_MONTH_KEY, actualCostMicroCents: 598_000_000 });
  makeTruedCall(state, { monthKey: OTHER_MONTH_KEY, actualCostMicroCents: 999_000_000 });
  makeTruedCall(state, { monthKey: DUE_MONTH_KEY, actualCostMicroCents: 777_000_000, provider: NON_TELNYX_PROVIDER });
  makeTruedCall(state, { monthKey: DUE_MONTH_KEY, actualCostMicroCents: 555_000_000, costTruedAt: null });

  makeLedgerEvent(state, { kind: USAGE_EVENT_KIND.VOICE_MINUTE, costCents: 400, occurredAt: "2026-07-05T00:00:00.000Z" });
  makeLedgerEvent(state, { kind: USAGE_EVENT_KIND.VOICE_MINUTE, costCents: 520, occurredAt: "2026-07-25T00:00:00.000Z" });
  makeLedgerEvent(state, { kind: USAGE_EVENT_KIND.VOICE_MINUTE, costCents: 300, occurredAt: "2026-06-10T00:00:00.000Z" });
  makeLedgerEvent(state, { kind: USAGE_EVENT_KIND.AI_TOKEN, costCents: 999, occurredAt: "2026-07-10T00:00:00.000Z" });

  const store = makeStubStore(state);
  const RATE_MICRO = 920_000;
  const config = fakeConfig({ providerToBucketRateMicro: RATE_MICRO });
  const invoiceTotalMicroCents = 1_245_000_000;
  const voiceControl = fakeVoiceControl({
    telnyx: {
      async fetchMonthlyInvoiceTotal({ month }) {
        assert.equal(month, DUE_MONTH_KEY, "die Gegenprobe fragt exakt den faelligen Monat ab");
        return { ok: true, totalMicroCents: invoiceTotalMicroCents, currency: "USD" };
      },
    },
  });
  const { runMonthlyCrossCheck } = makeCostCrossCheck({ store, config, voiceControl });

  let result;
  const logs = await captureConsole(async () => {
    result = await runMonthlyCrossCheck(NOW_ISO);
  });

  assert.deepEqual(result, { skipped: false, monthKey: DUE_MONTH_KEY });

  const expectedLine =
    "[cost-cross-check] monat=2026-07 telnyx_rechnung_usd_micro_cent=1245000000 " +
    "ist_telnyx_usd_micro_cent=null diff_rechnung_minus_ist=nicht_verfuegbar(reason=kein_kostenbuch) " +
    "ist_je_traeger=keine " +
    "ist_gesamt_usd_micro_cent=1198000000 gate_carrier_eur_cent=920 " +
    "ist_konvertiert_eur_cent(rate=920000)=1103 " +
    "diff_ist_minus_gate_eur_cent=183";
  assert.ok(logs.includes(expectedLine), `Log-Zeile weicht ab.\nErwartet: ${expectedLine}\nErhalten: ${logs.join("\n")}`);
});

test("KV2-8 (f) zwei Traeger im Kosten-Buch: die Rechnungs-Differenz enthaelt den EL-Betrag NICHT", async () => {
  const state = makeDefaultState();
  const telnyxCall = makeTruedCall(state, { monthKey: DUE_MONTH_KEY, actualCostMicroCents: 0 });
  const elCall = makeTruedCall(state, { monthKey: DUE_MONTH_KEY, actualCostMicroCents: 0 });
  const fremderMonat = makeTruedCall(state, { monthKey: OTHER_MONTH_KEY, actualCostMicroCents: 0 });
  const offen = makeTruedCall(state, { monthKey: DUE_MONTH_KEY, actualCostMicroCents: 0, costTruedAt: null });

  seedBuchzeile(state, { callId: telnyxCall.id, traeger: KOSTENART.TELNYX_CALL_RECORDS, mikroCents: TELNYX_BUCH_MICRO_CENTS });
  seedBuchzeile(state, { callId: elCall.id, traeger: KOSTENART.ELEVENLABS_CONVAI, mikroCents: EL_BUCH_MICRO_CENTS });
  seedBuchzeile(state, { callId: fremderMonat.id, traeger: KOSTENART.TELNYX_SIP, mikroCents: RAUSCHEN_MICRO_CENTS });
  seedBuchzeile(state, { callId: offen.id, traeger: KOSTENART.TELNYX_SIP, mikroCents: RAUSCHEN_MICRO_CENTS });

  const store = makeStubStore(state);
  const config = fakeConfig({ providerToBucketRateMicro: 1_000_000 });
  const invoiceTotalMicroCents = 900_000;
  const voiceControl = fakeVoiceControl({
    telnyx: { async fetchMonthlyInvoiceTotal() { return { ok: true, totalMicroCents: invoiceTotalMicroCents, currency: "USD" }; } },
  });
  const { runMonthlyCrossCheck } = makeCostCrossCheck({ store, config, voiceControl });

  const logs = await captureConsole(async () => {
    await runMonthlyCrossCheck(NOW_ISO);
  });

  const zeile = logs.find((eintrag) => eintrag.startsWith("[cost-cross-check] monat="));
  assert.ok(zeile, `keine Gegenprobe-Zeile: ${logs.join("\n")}`);
  const erwarteteDiff = invoiceTotalMicroCents - TELNYX_BUCH_MICRO_CENTS;
  assert.ok(zeile.includes(`ist_telnyx_usd_micro_cent=${TELNYX_BUCH_MICRO_CENTS}`), zeile);
  assert.ok(zeile.includes(`diff_rechnung_minus_ist_usd_micro_cent=${erwarteteDiff}`), zeile);
  assert.ok(
    !zeile.includes(`diff_rechnung_minus_ist_usd_micro_cent=${invoiceTotalMicroCents - (TELNYX_BUCH_MICRO_CENTS + EL_BUCH_MICRO_CENTS)}`),
    `die Mischdifferenz (Telnyx-Rechnung gegen Telnyx+EL) darf NICHT in der Zeile stehen: ${zeile}`,
  );
  assert.ok(
    zeile.includes(`ist_je_traeger=${KOSTENART.ELEVENLABS_CONVAI}(${EL_BUCH_MICRO_CENTS}),${KOSTENART.TELNYX_CALL_RECORDS}(${TELNYX_BUCH_MICRO_CENTS})`),
    zeile,
  );
  assert.ok(zeile.includes("ist_gesamt_usd_micro_cent=0"), zeile);
  assert.notEqual(TELNYX_BUCH_MICRO_CENTS, 0, "Vorbedingung: ist_telnyx !== ist_gesamt");
});

test("KV2-8 (f) leeres Kosten-Buch: ist_je_traeger=keine und KEINE erfundene Rechnungs-Differenz", async () => {
  const state = makeDefaultState();
  makeTruedCall(state, { monthKey: DUE_MONTH_KEY, actualCostMicroCents: 4_010_000 });
  const store = makeStubStore(state);
  const config = fakeConfig();
  const voiceControl = fakeVoiceControl({
    telnyx: { async fetchMonthlyInvoiceTotal() { return { ok: true, totalMicroCents: 5_000_000, currency: "USD" }; } },
  });
  const { runMonthlyCrossCheck } = makeCostCrossCheck({ store, config, voiceControl });

  const logs = await captureConsole(async () => {
    await runMonthlyCrossCheck(NOW_ISO);
  });

  const zeile = logs.find((eintrag) => eintrag.startsWith("[cost-cross-check] monat="));
  assert.ok(zeile.includes("ist_je_traeger=keine"), zeile);
  assert.ok(zeile.includes("diff_rechnung_minus_ist=nicht_verfuegbar(reason=kein_kostenbuch)"), zeile);
  assert.ok(!zeile.includes("diff_rechnung_minus_ist_usd_micro_cent="), `keine erfundene Differenz: ${zeile}`);
  assert.ok(zeile.includes("ist_gesamt_usd_micro_cent=4010000"), `ist_gesamt kommt weiterhin von der call-Ebene: ${zeile}`);
});

test("KV-M4-2 Idempotenz: zwei Sweeps im selben Kalendermonat loesen genau EINEN Provider-Aufruf aus", async () => {
  const state = makeDefaultState();
  const store = makeStubStore(state);
  const config = fakeConfig();
  let invoiceCalls = 0;
  const voiceControl = fakeVoiceControl({
    telnyx: {
      async fetchMonthlyInvoiceTotal() {
        invoiceCalls++;
        return { ok: false, reason: "amount_not_exposed_by_provider" };
      },
    },
  });
  const { runMonthlyCrossCheck } = makeCostCrossCheck({ store, config, voiceControl });

  const first = await runMonthlyCrossCheck(NOW_ISO);
  const second = await runMonthlyCrossCheck(NOW_ISO);

  assert.deepEqual(first, { skipped: false, monthKey: DUE_MONTH_KEY });
  assert.deepEqual(second, { skipped: true });
  assert.equal(invoiceCalls, 1, "der zweite Sweep im selben Monat loest KEINEN weiteren Provider-Aufruf aus");
});

test("KV-M4-3 Idempotenz ueberlebt einen Neustart (JSON-Serialisierungs-Roundtrip, nicht nur In-Memory)", async () => {
  const stateBeforeRestart = makeDefaultState();
  const storeBeforeRestart = makeStubStore(stateBeforeRestart);
  const config = fakeConfig();
  let invoiceCalls = 0;
  const countingVoiceControl = fakeVoiceControl({
    telnyx: {
      async fetchMonthlyInvoiceTotal() {
        invoiceCalls++;
        return { ok: false, reason: "amount_not_exposed_by_provider" };
      },
    },
  });

  const run1 = makeCostCrossCheck({ store: storeBeforeRestart, config, voiceControl: countingVoiceControl });
  const firstResult = await run1.runMonthlyCrossCheck(NOW_ISO);
  assert.deepEqual(firstResult, { skipped: false, monthKey: DUE_MONTH_KEY });
  assert.equal(invoiceCalls, 1);

  const stateAfterRestart = JSON.parse(JSON.stringify(stateBeforeRestart));
  assert.equal(
    stateAfterRestart.costCrossCheck.lastCheckedMonthKey,
    DUE_MONTH_KEY,
    "der Riegel muss den Serialisierungs-Roundtrip tragen",
  );

  const storeAfterRestart = makeStubStore(stateAfterRestart);
  const run2 = makeCostCrossCheck({ store: storeAfterRestart, config, voiceControl: countingVoiceControl });
  const secondResult = await run2.runMonthlyCrossCheck(NOW_ISO);

  assert.deepEqual(secondResult, { skipped: true });
  assert.equal(invoiceCalls, 1, "nach dem simulierten Neustart loest derselbe Monat KEINEN weiteren Provider-Aufruf aus");
});

test("KV-M4-4 Provider antwortet mit Fehler: kein Wurf, Log zeigt nicht_verfuegbar, Monat gilt als geprueft", async () => {
  const state = makeDefaultState();
  makeTruedCall(state, { monthKey: DUE_MONTH_KEY, actualCostMicroCents: 100 });
  const store = makeStubStore(state);
  const config = fakeConfig();
  let invoiceCalls = 0;
  const voiceControl = fakeVoiceControl({
    telnyx: {
      async fetchMonthlyInvoiceTotal() {
        invoiceCalls++;
        throw new Error("kv-m4-4-netzfehler");
      },
    },
  });
  const { runMonthlyCrossCheck } = makeCostCrossCheck({ store, config, voiceControl });

  let result;
  const logs = await captureConsole(async () => {
    result = await runMonthlyCrossCheck(NOW_ISO);
  });

  assert.deepEqual(result, { skipped: false, monthKey: DUE_MONTH_KEY }, "runMonthlyCrossCheck wirft NICHT weiter");
  assert.ok(
    logs.some((zeile) => zeile === "[cost-cross-check] monat=2026-07 telnyx_rechnung=nicht_verfuegbar(reason=provider_error) ist_je_traeger=keine ist_gesamt_usd_micro_cent=100 gate_carrier_eur_cent=0"),
    `unerwartete Log-Zeile: ${logs.join("\n")}`,
  );

  const second = await runMonthlyCrossCheck(NOW_ISO);
  assert.deepEqual(second, { skipped: true }, "der Monat gilt trotz Fehlschlag als geprueft - kein zweiter Versuch im selben Monat");
  assert.equal(invoiceCalls, 1);
});

test("KV-M4-5 Provider liefert keine Rechnung fuer den Monat: dieselbe Behandlung wie ein harter Fehler", async () => {
  const state = makeDefaultState();
  const store = makeStubStore(state);
  const config = fakeConfig();
  const voiceControl = fakeVoiceControl({
    telnyx: {
      async fetchMonthlyInvoiceTotal() {
        return { ok: false, reason: "invoice_not_found" };
      },
    },
  });
  const { runMonthlyCrossCheck } = makeCostCrossCheck({ store, config, voiceControl });

  let result;
  const logs = await captureConsole(async () => {
    result = await runMonthlyCrossCheck(NOW_ISO);
  });

  assert.deepEqual(result, { skipped: false, monthKey: DUE_MONTH_KEY });
  assert.ok(
    logs.some((zeile) => zeile.includes("telnyx_rechnung=nicht_verfuegbar(reason=invoice_not_found)")),
    `unerwartete Log-Zeile: ${logs.join("\n")}`,
  );

  const second = await runMonthlyCrossCheck(NOW_ISO);
  assert.deepEqual(second, { skipped: true }, "kein zweiter Versuch im selben Monat");
});

test("KV-M4-6 Leerer Monat: keine Calls, keine Ledger-Belege -> beide Summen 0 (nicht null), kein Wurf", async () => {
  const state = makeDefaultState();
  const store = makeStubStore(state);
  const config = fakeConfig();
  const voiceControl = fakeVoiceControl({
    telnyx: { async fetchMonthlyInvoiceTotal() { return { ok: false, reason: "invoice_not_found" }; } },
  });
  const { runMonthlyCrossCheck } = makeCostCrossCheck({ store, config, voiceControl });

  let result;
  const logs = await captureConsole(async () => {
    result = await runMonthlyCrossCheck(NOW_ISO);
  });

  assert.deepEqual(result, { skipped: false, monthKey: DUE_MONTH_KEY });
  assert.ok(
    logs.some((zeile) => zeile === "[cost-cross-check] monat=2026-07 telnyx_rechnung=nicht_verfuegbar(reason=invoice_not_found) ist_je_traeger=keine ist_gesamt_usd_micro_cent=0 gate_carrier_eur_cent=0"),
    `unerwartete Log-Zeile: ${logs.join("\n")}`,
  );
});

test("KV-M4-7 erster Lauf ueberhaupt: crossCheckDueMonthKey liefert den Vormonat, nicht null", () => {
  const state = makeDefaultState();
  assert.equal(state.costCrossCheck.lastCheckedMonthKey, null, "Vorbedingung: noch nie geprueft");
  assert.equal(crossCheckDueMonthKey(state, NOW_ISO), DUE_MONTH_KEY);
});

const WERFENDE_ZWEIGE = [
  { zweig: "costCrossCheck", methode: "runMonthlyCrossCheck", logPraefix: "[cost-cross-check]", fehler: "kv-m4-8-boom" },
  { zweig: "outageWatch", methode: "runRecoverySweep", logPraefix: "[outage-watch]", fehler: "kv-m4-8-outage-boom" },
  { zweig: "outageWatch", methode: "runAlertChannelSelfTest", logPraefix: "[outage-watch]", fehler: "kv-m4-8-self-test-boom" },
  { zweig: "outageWatch", methode: "runHoldEscalationSweep", logPraefix: "[outage-watch]", fehler: "kv-m4-8-hold-escalation-boom" },
  { zweig: "paidWithoutNumberWatch", methode: "runPaidWithoutNumberSweep", logPraefix: "[paid-no-number]", fehler: "kv-m4-8-paid-no-number-boom" },
  { zweig: "provisionRetryWatch", methode: "runProvisionRetrySweep", logPraefix: "[provision-retry-sweep]", fehler: "kv-m4-8-provision-retry-boom" },
  { zweig: "priceDriftWatch", methode: "runPriceDriftSweep", logPraefix: "[price-drift]", fehler: "kv-m4-8-price-drift-boom" },
];

const STILLE_ZWEIGE = [
  { zweig: "costTruing", methode: "runCostTruingSweep" },
  { zweig: "provisioning", methode: "settleDueNumberMonthMeters" },
];

const laufSchluessel = ({ zweig, methode }) => `${zweig}.${methode}`;

function baueSweepAttrappen() {
  const gerufen = {};
  const zweige = {};
  const meldungen = new EventEmitter();
  const attrappe = (eintrag, rumpf) => {
    zweige[eintrag.zweig] = zweige[eintrag.zweig] || {};
    zweige[eintrag.zweig][eintrag.methode] = async () => {
      gerufen[laufSchluessel(eintrag)] = true;
      meldungen.emit("aenderung", "attrappe");
      return rumpf();
    };
  };
  for (const eintrag of STILLE_ZWEIGE) attrappe(eintrag, () => ({}));
  for (const eintrag of WERFENDE_ZWEIGE)
    attrappe(eintrag, () => {
      throw new Error(eintrag.fehler);
    });
  return { zweige, gerufen, meldungen };
}

function fehlerzeilenZaehlen(meldungen) {
  const umgeleitet = console.error;
  const stand = { zeilen: 0 };
  console.error = (...teile) => {
    umgeleitet(...teile);
    stand.zeilen += 1;
    meldungen.emit("aenderung", "fehlerausgabe");
  };
  return stand;
}

const alleZweigeGerufen = (gerufen) => [...STILLE_ZWEIGE, ...WERFENDE_ZWEIGE].every((eintrag) => gerufen[laufSchluessel(eintrag)] === true);

test("KV-M4-8 Sweep-Isolation: ein werfender Zweig haelt keinen der uebrigen auf (Test gegen die boot.js-Verdrahtung selbst)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { zweige, gerufen, meldungen } = baueSweepAttrappen();

  const errorLogs = await fehlerausgabeVonAsync(async () => {
    const fehlerzeilen = fehlerzeilenZaehlen(meldungen);
    assert.doesNotThrow(() => runSweepTick(zweige));
    await warteBis(t, { quellen: [meldungen] }, () => alleZweigeGerufen(gerufen) && fehlerzeilen.zeilen >= WERFENDE_ZWEIGE.length);
  });

  for (const eintrag of STILLE_ZWEIGE)
    assert.equal(gerufen[laufSchluessel(eintrag)], true, `${laufSchluessel(eintrag)} lief trotz der Wuerfe der uebrigen Zweige nicht`);

  for (const eintrag of WERFENDE_ZWEIGE) {
    assert.equal(gerufen[laufSchluessel(eintrag)], true, `${laufSchluessel(eintrag)} lief trotz der Wuerfe der uebrigen Zweige nicht`);
    assert.ok(
      errorLogs.some((zeile) => zeile === `${eintrag.logPraefix} ${eintrag.fehler}`),
      `${laufSchluessel(eintrag)}: der Wurf wird geloggt, nicht verschluckt: ${errorLogs.join("\n")}`,
    );
  }
});

async function abgleichZeile(voiceControl) {
  const { runMonthlyCrossCheck } = makeCostCrossCheck({
    store: makeStubStore(makeDefaultState()),
    config: fakeConfig(),
    voiceControl,
  });
  const logs = await captureConsole(async () => {
    await runMonthlyCrossCheck(NOW_ISO);
  });
  return logs.find((zeile) => zeile.startsWith("[cost-cross-check] monat="));
}

test("h4b: Anbieter ohne Rechnungsabruf nennt port_missing in der Abgleichzeile", async () => {
  const zeile = await abgleichZeile(fakeVoiceControl({ telnyx: {} }));
  assert.equal(
    zeile,
    "[cost-cross-check] monat=2026-07 telnyx_rechnung=nicht_verfuegbar(reason=port_missing) ist_je_traeger=keine ist_gesamt_usd_micro_cent=0 gate_carrier_eur_cent=0",
  );
});

test("h4b: fehlender Telnyx-Anschluss nennt no_telnyx_adapter in der Abgleichzeile", async () => {
  const zeile = await abgleichZeile(fakeVoiceControl({}));
  assert.equal(
    zeile,
    "[cost-cross-check] monat=2026-07 telnyx_rechnung=nicht_verfuegbar(reason=no_telnyx_adapter) ist_je_traeger=keine ist_gesamt_usd_micro_cent=0 gate_carrier_eur_cent=0",
  );
});

test("h4b: Rechnung da, aber ohne Kostenbuch nennt kein_kostenbuch und null als Umrechnung", async () => {
  const zeile = await abgleichZeile(
    fakeVoiceControl({ telnyx: { fetchMonthlyInvoiceTotal: async () => ({ ok: true, totalMicroCents: 500 }) } }),
  );
  assert.match(zeile, /ist_telnyx_usd_micro_cent=null diff_rechnung_minus_ist=nicht_verfuegbar\(reason=kein_kostenbuch\) ist_je_traeger=keine /);
});

test("h4b: nicht umrechenbarer Ist-Betrag nennt null als Umrechnung und null als Differenz zum Gate", async () => {
  const state = makeDefaultState();
  makeTruedCall(state, { monthKey: DUE_MONTH_KEY, actualCostMicroCents: 600_000_000 });
  makeLedgerEvent(state, { kind: USAGE_EVENT_KIND.VOICE_MINUTE, costCents: 400, occurredAt: "2026-07-05T00:00:00.000Z" });
  const { runMonthlyCrossCheck } = makeCostCrossCheck({
    store: makeStubStore(state),
    config: fakeConfig({ providerToBucketRateMicro: 1_000_000_000_000 }),
    voiceControl: fakeVoiceControl({
      telnyx: { fetchMonthlyInvoiceTotal: async () => ({ ok: true, totalMicroCents: 500, currency: "USD" }) },
    }),
  });
  const logs = await captureConsole(async () => {
    await runMonthlyCrossCheck(NOW_ISO);
  });
  const zeile = logs.find((eintrag) => eintrag.startsWith("[cost-cross-check] monat="));
  assert.match(zeile, /ist_konvertiert_eur_cent\(rate=1000000000000\)=null diff_ist_minus_gate_eur_cent=null$/);
});

test("Gegenprobe: ein Wurf beim Merken des Versuchs bricht den Monatsabgleich ab", async () => {
  const state = makeDefaultState();
  const call = createCall(state, {
    direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID, provider: PROVIDER.TELNYX,
  });
  call.estimatedCostSpendMonthKey = "2026-07";
  call.costTruedAt = "2026-07-20T00:00:00.000Z";
  call.actualCostMicroCents = 1_000;
  const store = makeStubStore(state);
  const versuche = [];
  store.markCostCrossCheckAttempted = (monthKey) => {
    versuche.push(monthKey);
    throw new Error("merken kaputt");
  };
  const voiceControl = fakeVoiceControl({
    telnyx: { async fetchMonthlyInvoiceTotal() { return { ok: true, totalMicroCents: 1_000, currency: "USD" }; } },
  });
  const { runMonthlyCrossCheck } = makeCostCrossCheck({ store, config: fakeConfig({}), voiceControl });
  await assert.rejects(runMonthlyCrossCheck("2026-08-15T12:00:00.000Z"), /merken kaputt/);
  assert.deepEqual(versuche, ["2026-07"]);
});

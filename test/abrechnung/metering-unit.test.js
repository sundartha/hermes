import { test } from "node:test";
import assert from "node:assert/strict";
import { makeMetering } from "../../src/billing/eingang.ts";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { makeDefaultState } from "../../src/store/state-ops.js";
import { DOMESTIC_TEST_NUMBER } from "../helpers.js";

const TENANT_A = "tenant_a";
const MONTHLY_RENT_CENTS = 92;
const MONTHLY_RENT_CENTS_B = 137;

function fakeStore() {
  const usageEvents = [];
  return {
    usageEvents,
    async recordUsageEventBestaetigt(ev) {
      usageEvents.push(ev);
    },
  };
}

function makeCall(overrides = {}) {
  return {
    id: "call_1",
    tenantId: TENANT_A,
    to: "+491701234567",
    from: DOMESTIC_TEST_NUMBER.e164,
    direction: "outbound",
    minutenfaktor: 1,
    answeredAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:01:00.000Z",
    ...overrides,
  };
}

test("voiceMinutesOf: nie beantwortet (answeredAt ODER endedAt fehlt) -> 0", () => {
  const { voiceMinutesOf } = makeMetering({ store: fakeStore() });
  assert.equal(voiceMinutesOf(makeCall({ answeredAt: null })), 0);
  assert.equal(voiceMinutesOf(makeCall({ endedAt: null })), 0);
});

test("voiceMinutesOf: answeredAt == endedAt -> 0", () => {
  const { voiceMinutesOf } = makeMetering({ store: fakeStore() });
  const t = "2026-01-01T00:00:00.000Z";
  assert.equal(voiceMinutesOf(makeCall({ answeredAt: t, endedAt: t })), 0);
});

test("voiceMinutesOf: ceil-Rand (60001 ms Differenz -> 2 Minuten)", () => {
  const { voiceMinutesOf } = makeMetering({ store: fakeStore() });
  const call = makeCall({
    answeredAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:01:00.001Z",
  });
  assert.equal(voiceMinutesOf(call), 2);
});

test("recordVoiceMinuteMeter: 0 Minuten -> kein Event", () => {
  const store = fakeStore();
  const { recordVoiceMinuteMeter } = makeMetering({ store });
  recordVoiceMinuteMeter(makeCall({ answeredAt: null }));
  assert.equal(store.usageEvents.length, 0);
});

for (const direction of ["outbound", "inbound"]) {
  test(`recordVoiceMinuteMeter: N Minuten (${direction}) -> Event mit kind und quantity`, () => {
    const store = fakeStore();
    const { recordVoiceMinuteMeter } = makeMetering({ store });
    const call = makeCall({ direction });
    recordVoiceMinuteMeter(call);
    assert.equal(store.usageEvents.length, 1);
    const [ev] = store.usageEvents;
    assert.equal(ev.tenantId, TENANT_A);
    assert.equal(ev.callId, call.id);
    assert.equal(ev.kind, USAGE_EVENT_KIND.VOICE_MINUTE);
    assert.equal(ev.quantity, 1);
  });
}

function makeNumber({ id = "num_1", tenantId = TENANT_A, monthlyCostCents } = {}) {
  return {
    id,
    tenantId,
    country: "DE",
    status: NUMBER_STATUS.ACTIVE,
    ...(monthlyCostCents === undefined ? {} : { monthlyCostCents }),
  };
}

const MONATE = Object.freeze([
  "2026-01-15T09:00:00.000Z",
  "2026-02-15T09:00:00.000Z",
  "2026-03-15T09:00:00.000Z",
]);
const [ERSTER_MONAT] = MONATE;

const belegeJeZustand = new WeakMap();

function gebuchteMonateAus(s) {
  return async (tenantId) =>
    belegeJeZustand
      .get(s)
      .filter((e) => e.kind === USAGE_EVENT_KIND.NUMBER_MONTH && e.tenantId === tenantId && e.numberId)
      .map((e) => ({ numberId: e.numberId, occurredAt: e.occurredAt }));
}

function stateWithNumbers(numbers) {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  s.numbers = numbers;
  const belege = [];
  belegeJeZustand.set(s, belege);
  const buchen = async (ev) => {
    if (!belege.some((beleg) => beleg.id === ev.id)) belege.push({ stripeMeterSent: false, ...ev });
  };
  return { s, store: { recordUsageEventBestaetigt: buchen, gebuchteNummernmonate: gebuchteMonateAus(s) } };
}

const monatslauf = (recordDueNumberMonthMeters, s) => (nowIso, tenantId = TENANT_A) =>
  recordDueNumberMonthMeters({ nowIso, tenantId, bild: s });

function numberMonthBelege(s) {
  return belegeJeZustand.get(s).filter((e) => e.kind === USAGE_EVENT_KIND.NUMBER_MONTH);
}

test("recordNumberMonthMeter: undefined (uebersprungener Job) -> kein Event", () => {
  const store = fakeStore();
  const { recordNumberMonthMeter } = makeMetering({ store });
  recordNumberMonthMeter(undefined, ERSTER_MONAT, []);
  assert.equal(store.usageEvents.length, 0);
});

test("recordNumberMonthMeter: Number -> Event mit kind/quantity/costCents aus number.monthlyCostCents", () => {
  const store = fakeStore();
  const { recordNumberMonthMeter } = makeMetering({ store });
  const number = makeNumber({ monthlyCostCents: MONTHLY_RENT_CENTS });
  recordNumberMonthMeter(number, ERSTER_MONAT, []);
  assert.equal(store.usageEvents.length, 1);
  const [ev] = store.usageEvents;
  assert.equal(ev.tenantId, TENANT_A);
  assert.equal(ev.numberId, number.id, "der Beleg identifiziert die Nummer (Idempotenz-Anker)");
  assert.equal(ev.kind, USAGE_EVENT_KIND.NUMBER_MONTH);
  assert.equal(ev.quantity, 1);
  assert.equal(ev.costCents, MONTHLY_RENT_CENTS, "die gelernte Miete, NICHT die Einrichtungsgebuehr");
  assert.equal(ev.occurredAt, ERSTER_MONAT, "gestempelt wird die Uhr der Faelligkeits-Pruefung");
});

test("recordNumberMonthMeter: ohne gelernten Preis -> kein Event (fail-closed)", () => {
  const store = fakeStore();
  const { recordNumberMonthMeter } = makeMetering({ store });
  recordNumberMonthMeter(makeNumber(), ERSTER_MONAT, []);
  assert.equal(
    store.usageEvents.length,
    0,
    "die Einrichtungsgebuehr ist ausdruecklich kein Miet-Fallback",
  );
});

test("Die Monatsmiete einer Nummer wird über drei Monate genau dreimal gebucht, einmal je Monat", async () => {
  const { s, store } = stateWithNumbers([makeNumber({ monthlyCostCents: MONTHLY_RENT_CENTS })]);
  const lauf = monatslauf(makeMetering({ store }).recordDueNumberMonthMeters, s);

  for (const nowIso of MONATE) await lauf(nowIso);

  const belege = numberMonthBelege(s);
  assert.equal(belege.length, MONATE.length, "ein Beleg je Kalendermonat");
  assert.deepEqual(
    belege.map((e) => e.occurredAt.slice(0, "YYYY-MM".length)),
    MONATE.map((iso) => iso.slice(0, "YYYY-MM".length)),
    "je Monat genau einer, in der Reihenfolge der Monate",
  );
  for (const beleg of belege) {
    assert.equal(beleg.numberId, "num_1");
    assert.equal(beleg.costCents, MONTHLY_RENT_CENTS);
  }
});

test("Läuft die Buchung im selben Monat mehrmals, entsteht nur ein Beleg", async () => {
  const { s, store } = stateWithNumbers([makeNumber({ monthlyCostCents: MONTHLY_RENT_CENTS })]);
  const lauf = monatslauf(makeMetering({ store }).recordDueNumberMonthMeters, s);

  await lauf(ERSTER_MONAT);
  await lauf(ERSTER_MONAT);
  await lauf("2026-01-28T23:59:59.000Z");

  assert.equal(numberMonthBelege(s).length, 1);
});

test("Ist die Miete beim Kauf schon gebucht, bucht der Monatslauf sie im selben Monat nicht noch einmal", async () => {
  const number = makeNumber({ monthlyCostCents: MONTHLY_RENT_CENTS });
  const { s, store } = stateWithNumbers([number]);
  const { recordNumberMonthMeter, recordDueNumberMonthMeters } = makeMetering({ store });

  recordNumberMonthMeter(number, ERSTER_MONAT, []);
  const bilanz = await monatslauf(recordDueNumberMonthMeters, s)(ERSTER_MONAT);

  assert.equal(bilanz.faellig, 0, "die Nummer ist in diesem Monat nicht mehr faellig");
  assert.equal(numberMonthBelege(s).length, 1, "beide Ausloeser zusammen -> genau EIN Beleg");
});

test("zwei aktive Nummern, eine ohne gelernten Preis: die andere wird NIE doppelt gebucht", async () => {
  const { s, store } = stateWithNumbers([
    makeNumber({ id: "num_a" }),
    makeNumber({ id: "num_b", monthlyCostCents: MONTHLY_RENT_CENTS_B }),
  ]);
  const lauf = monatslauf(makeMetering({ store }).recordDueNumberMonthMeters, s);

  await lauf(ERSTER_MONAT);
  const bilanz = await lauf(ERSTER_MONAT);

  const belege = numberMonthBelege(s);
  assert.equal(belege.length, 1, "genau ein Beleg insgesamt");
  assert.equal(belege[0].numberId, "num_b");
  assert.equal(belege[0].costCents, MONTHLY_RENT_CENTS_B);
  assert.equal(bilanz.ohnePreis, 1, "die preislose Nummer bleibt faellig und wird sichtbar gezaehlt");
});

test("ein Fehler an EINER Nummer beendet den Lauf nicht", async () => {
  const { s, store } = stateWithNumbers([
    makeNumber({ id: "num_a", monthlyCostCents: MONTHLY_RENT_CENTS }),
    makeNumber({ id: "num_b", monthlyCostCents: MONTHLY_RENT_CENTS_B }),
  ]);
  const echtesRecord = store.recordUsageEventBestaetigt;
  store.recordUsageEventBestaetigt = (ev) => {
    if (ev.numberId === "num_a") throw new Error("Ledger-Schreibung fehlgeschlagen");
    return echtesRecord(ev);
  };
  const fehler = test.mock.method(console, "error", () => {});
  const bilanz = await monatslauf(makeMetering({ store }).recordDueNumberMonthMeters, s)(ERSTER_MONAT).finally(() => fehler.mock.restore());

  assert.equal(bilanz.fehler, 1);
  assert.equal(bilanz.gebucht, 1, "die zweite Nummer wurde trotzdem gebucht");
  assert.deepEqual(
    numberMonthBelege(s).map((e) => e.numberId),
    ["num_b"],
  );
});

test("eine freigegebene Nummer erzeugt keine Miete mehr", async () => {
  const released = makeNumber({ monthlyCostCents: MONTHLY_RENT_CENTS });
  released.status = NUMBER_STATUS.RELEASED;
  const { s, store } = stateWithNumbers([released]);

  const bilanz = await monatslauf(makeMetering({ store }).recordDueNumberMonthMeters, s)(ERSTER_MONAT);

  assert.equal(bilanz.faellig, 0);
  assert.equal(numberMonthBelege(s).length, 0);
});

test("Modul bucht ungated: ohne jedes config-Gate im Modul (Gate liegt beim Aufrufer)", () => {
  const store = fakeStore();
  const { recordVoiceMinuteMeter, recordNumberMonthMeter } = makeMetering({ store });
  recordVoiceMinuteMeter(makeCall());
  recordNumberMonthMeter(makeNumber({ monthlyCostCents: MONTHLY_RENT_CENTS }), ERSTER_MONAT, []);
  assert.equal(store.usageEvents.length, 2, "Voice-Minute- + Number-Month-Event trotz paymentEnabled=false");
});

test("Belegfehler an einer Nummer wird mit Nummer-Id und Fehlertext geloggt", async () => {
  const { s, store } = stateWithNumbers([makeNumber({ id: "num_a", monthlyCostCents: MONTHLY_RENT_CENTS })]);
  store.recordUsageEventBestaetigt = () => {
    throw new Error("Ledger weg");
  };
  const { recordDueNumberMonthMeters } = makeMetering({ store });
  const fehler = test.mock.method(console, "error", () => {});
  try {
    await monatslauf(recordDueNumberMonthMeters, s)(ERSTER_MONAT);
    assert.deepEqual(
      fehler.mock.calls.map((aufruf) => aufruf.arguments),
      [["[number-month] Beleg fehlgeschlagen number=num_a:", "Ledger weg"]],
    );
  } finally {
    fehler.mock.restore();
  }
});

test("voiceMinutesOf: Zeitpunkte als Zahl oder Date ergeben dieselben Minuten wie als Text", () => {
  const { voiceMinutesOf } = makeMetering({ store: fakeStore() });
  const start = Date.parse("2026-01-01T00:00:00.000Z");
  assert.equal(voiceMinutesOf({ answeredAt: start, endedAt: start + 90_000, minutenfaktor: 1 }), 2);
  assert.equal(voiceMinutesOf({ answeredAt: new Date(start), endedAt: new Date(start + 90_000), minutenfaktor: 1 }), 2);
  assert.equal(voiceMinutesOf({ answeredAt: "kein Datum", endedAt: "2026-01-01T00:01:00.000Z", minutenfaktor: 1 }), 0);
});

function leererZustand(numbers) {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  s.numbers = numbers;
  return s;
}

const lauffuer = (recordDueNumberMonthMeters, tenantId, numbers = []) =>
  recordDueNumberMonthMeters({ nowIso: ERSTER_MONAT, tenantId, bild: leererZustand(numbers) });

async function mitZweiUnbestaetigten() {
  const schreibversuche = [];
  const ausfall = new Set(["ue_numbermonth_num_a_2026-01", "ue_numbermonth_num_b_2026-01"]);
  const store = {
    gebuchteNummernmonate: async () => [],
    recordUsageEventBestaetigt(beleg) {
      schreibversuche.push(beleg.tenantId);
      return ausfall.has(beleg.id) ? Promise.reject(new Error("Ledger weg")) : Promise.resolve();
    },
  };
  const metering = makeMetering({ store });
  const nummern = [makeNumber({ id: "num_a", tenantId: "A", monthlyCostCents: MONTHLY_RENT_CENTS }), makeNumber({ id: "num_b", tenantId: "B", monthlyCostCents: MONTHLY_RENT_CENTS })];
  const fehlkonsole = test.mock.method(console, "error", () => {});
  try {
    await lauffuer(metering.recordDueNumberMonthMeters, "A", nummern);
    await lauffuer(metering.recordDueNumberMonthMeters, "B", nummern);
  } finally {
    fehlkonsole.mock.restore();
  }
  schreibversuche.length = 0;
  return { ...metering, schreibversuche, ausfall };
}

test("Mandantenfilter: der Aufruf fuer A wiederholt nur Belege von A und zaehlt B nicht mit", async () => {
  const { recordDueNumberMonthMeters, schreibversuche, ausfall } = await mitZweiUnbestaetigten();
  ausfall.delete("ue_numbermonth_num_a_2026-01");

  const bilanz = await lauffuer(recordDueNumberMonthMeters, "A");

  assert.deepEqual(schreibversuche, ["A"]);
  assert.equal(bilanz.faellig, 1);
  assert.equal(bilanz.gebucht, 1);
  assert.equal(bilanz.fehler, 0);
  assert.equal(bilanz.abgelehnt, undefined);
});

test("Mandantenfilter: ein unbestaetigter Beleg von A wird bei tenantId A weiter wiederholt und zaehlt in faellig", async () => {
  const { recordDueNumberMonthMeters, schreibversuche } = await mitZweiUnbestaetigten();

  const bilanz = await lauffuer(recordDueNumberMonthMeters, "A");

  assert.deepEqual(schreibversuche, ["A"]);
  assert.equal(bilanz.faellig, 1);
  assert.equal(bilanz.fehler, 1);
});

test("Nachholliste: nachzuholendeMandanten nennt die Kunden mit unbestaetigten Belegen, auch ohne aktive Nummer, und der Lauf fuer B holt dessen Beleg nach", async () => {
  const { recordDueNumberMonthMeters, nachzuholendeMandanten, schreibversuche, ausfall } = await mitZweiUnbestaetigten();
  assert.deepEqual([...nachzuholendeMandanten()].sort(), ["A", "B"], "beide Belege sind unbestaetigt");
  ausfall.clear();

  await lauffuer(recordDueNumberMonthMeters, "A");
  assert.deepEqual(schreibversuche, ["A"]);
  assert.deepEqual(nachzuholendeMandanten(), ["B"], "nach dem Aufruf fuer A wartet nur noch der Beleg von B");
  schreibversuche.length = 0;

  const bilanz = await lauffuer(recordDueNumberMonthMeters, "B");

  assert.deepEqual(schreibversuche, ["B"]);
  assert.equal(bilanz.faellig, 1);
  assert.equal(bilanz.gebucht, 1);
  assert.equal(bilanz.abgelehnt, undefined);
  assert.deepEqual(nachzuholendeMandanten(), [], "nichts mehr nachzuholen");
});

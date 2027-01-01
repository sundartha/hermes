import { afterEach, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { platformHoldEscalationCandidates } from "../../src/nummern/nummern-regeln.ts";
import { makeOutageWatch, runPlatformHoldEscalationSweep, runOutageRecoverySweep } from "../../src/anrufe/eingang.ts";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { PROVIDER, PLATFORM_NUMBER_PURPOSE, NUMBER_HOLD_REASON } from "../../src/begriffe/nummern-vergabe.ts";
import { ausfallSpeicher } from "../gemeinsam/ausfall-speicher.js";
import { legeNummernAn } from "../pg-helpers.js";

const SCHWELLE_MS = 86400000;
const EINE_STUNDE_MS = 3600000;
const NOW_ISO = "2026-08-27T16:45:00Z";
const NOW_MS = Date.parse(NOW_ISO);
const ALT_SUSPENDED_AT = "2026-08-26T15:45:00Z";
const NUMMER_E164 = "+493012345000";
const SENDER_E164 = "+15005550006";
const echtesFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = echtesFetch;
});

const CONFIG = Object.freeze({
  billing: {
    platformHoldEscalationMaxAgeMs: SCHWELLE_MS,
    platformAlertSmsTo: "+12025550143",
    betterstackAlertUrl: "https://eingang.example.test/geheimer-eingang-q7x9",
  },
  mail: { platformAlertMailTo: "ops@example.test" },
});

function seed({ suspendedAt, holdReason = NUMBER_HOLD_REASON.PLATFORM_IN_USE, numberReleasePending = true } = {}) {
  const foreignBindingPurpose =
    holdReason === NUMBER_HOLD_REASON.PLATFORM_IN_USE ? "outbound_ani" : null;
  return {
    tenants: [{ id: "t1", numberReleasePending, suspendedAt }],
    numbers: [
      {
        id: "n1", tenantId: "t1", status: NUMBER_STATUS.ACTIVE,
        provider: holdReason === NUMBER_HOLD_REASON.NON_TELNYX ? "altanbieter" : PROVIDER.TELNYX,
        providerNumberId: "ext_1", e164: NUMMER_E164,
      },
    ],
    calls: [],
    platformNumberUse: [
      {
        id: "pnu_sender", e164: SENDER_E164, purpose: PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER,
        provider: "telnyx", tenantId: null, providerNumberId: null,
        boundAt: NOW_ISO, releasedAt: null, note: null,
      },
      ...(foreignBindingPurpose
        ? [
            {
              id: "pnu_hold", e164: NUMMER_E164, purpose: foreignBindingPurpose,
              provider: "telnyx", tenantId: null, providerNumberId: null,
              boundAt: ALT_SUSPENDED_AT, releasedAt: null, note: null,
            },
          ]
        : []),
    ],
  };
}

function seedMehrere(nummern) {
  const tenantIds = [...new Set(nummern.map((nummer) => nummer.tenantId))];
  return {
    tenants: tenantIds.map((id) => ({ id, numberReleasePending: true, suspendedAt: ALT_SUSPENDED_AT })),
    numbers: nummern.map((nummer) => ({
      id: nummer.id, tenantId: nummer.tenantId, status: NUMBER_STATUS.ACTIVE,
      provider: PROVIDER.TELNYX, providerNumberId: `ext_${nummer.id}`, e164: nummer.e164,
    })),
    calls: [],
    platformNumberUse: [
      {
        id: "pnu_sender", e164: SENDER_E164, purpose: PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER,
        provider: "telnyx", tenantId: null, providerNumberId: null,
        boundAt: NOW_ISO, releasedAt: null, note: null,
      },
      ...nummern.map((nummer) => ({
        id: `pnu_hold_${nummer.id}`, e164: nummer.e164, purpose: "outbound_ani",
        provider: "telnyx", tenantId: null, providerNumberId: null,
        boundAt: ALT_SUSPENDED_AT, releasedAt: null, note: null,
      })),
    ],
  };
}

const MANDANT_MIT_RUECKGABE_SQL = `INSERT INTO tenant (id, status, number_release_pending, suspended_at)
  VALUES ($1, 'active', $2, $3) ON CONFLICT (id) DO NOTHING`;

async function mandantenInDatenbank(db, mandanten) {
  for (const { id, numberReleasePending = null, suspendedAt = null } of mandanten) {
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [id]);
    await db.query(MANDANT_MIT_RUECKGABE_SQL, [id, numberReleasePending, suspendedAt]);
  }
}

async function makeStore(state, { db } = {}) {
  const { calls, numbers, ...rest } = state;
  const speicher = await ausfallSpeicher({ calls, zustand: rest, db });
  await mandantenInDatenbank(speicher.db, rest.tenants ?? []);
  await legeNummernAn(speicher.db, { numbers });
  return Object.assign(speicher.store, { marken: speicher.marken, db: speicher.db });
}

function makeSpies() {
  const auditCalls = [];
  const mailCalls = [];
  const smsCalls = [];
  const vorfaelle = [];
  const audit = (action, req, detail) => auditCalls.push({ action, detail });
  const mailer = { async sendMail(args) { mailCalls.push(args); } };
  const messaging = () => ({ async sendSms(args) { smsCalls.push(args); } });
  globalThis.fetch = async (adresse, anfrage) => {
    const koerper = JSON.parse(anfrage.body);
    vorfaelle.push({ adresse, id: koerper.incident.id, status: koerper.incident.status, text: koerper.text });
    return new Response(null, { status: 200 });
  };
  return { auditCalls, mailCalls, smsCalls, vorfaelle, audit, mailer, messaging };
}

for (const { fall, haelt } of [
  { fall: "sie gehört einem anderen Anbieter als Telnyx", haelt: { suspendedAt: ALT_SUSPENDED_AT, holdReason: NUMBER_HOLD_REASON.NON_TELNYX } },
  { fall: "niemand weiß, seit wann sie festhängt", haelt: { suspendedAt: null } },
])
  test(`Eine Nummer, die nach der Kündigung nicht frei wird, geht nicht als Meldung an den Betreiber, wenn ${fall}`, () => {
    assert.deepEqual(platformHoldEscalationCandidates(seed(haelt), { nowMs: NOW_MS, maxAgeMs: SCHWELLE_MS }), []);
  });

const sweep = (store, spies, { config = CONFIG, nowMs = NOW_MS } = {}) =>
  runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs });

describe("Hängt eine Nummer länger als die Frist an der Plattform fest, erfährt es der Betreiber", () => {
  let spies;
  let marken;

  before(async () => {
    const store = await makeStore(seed({ suspendedAt: ALT_SUSPENDED_AT }));
    spies = makeSpies();
    await sweep(store, spies);
    marken = await store.marken();
  });

  test("C8 (b): genau eine Meldung über den Alarm-Eingang, keine Mail, keine SMS", () => {
    assert.deepEqual(spies.auditCalls.map(({ action }) => action), ["platform_hold_escalation"]);
    assert.deepEqual(spies.vorfaelle.map(({ id, status }) => ({ id, status })), [{ id: "hold:platform_number_in_use:n1", status: "alert" }]);
    assert.deepEqual({ mails: spies.mailCalls, sms: spies.smsCalls }, { mails: [], sms: [] });
  });

  test("C8 (b): die Meldung bleibt als zugestellt und offen vermerkt", () => {
    assert.deepEqual(marken.map(({ code, closedAt }) => ({ code, closedAt })), [{ code: "hold:platform_number_in_use:n1", closedAt: null }]);
    assert.ok(marken[0].reportedAt, "der Eingang hat die Meldung angenommen");
  });

  test("C8-PII: die Meldung nennt den Grund, aber keine Rufnummer, keinen Kunden und keine Kennung der Nummer", () => {
    const [{ text }] = spies.vorfaelle;
    assert.ok(text.includes("platform_number_in_use"), text);
    assert.doesNotMatch(text, /\+?\d{7,}|\bt1\b|\bn1\b/);
  });
});

test("Hängt eine Nummer erst 23 Stunden an der Plattform fest, erfährt der Betreiber noch nichts, nach 25 Stunden bekommt er eine Meldung", async () => {
  const store = await makeStore(seed({ suspendedAt: "2026-08-26T12:00:00Z" }));
  const spies = makeSpies();
  await sweep(store, spies, { nowMs: Date.parse("2026-08-27T11:00:00Z") });
  assert.deepEqual(spies.vorfaelle.map(({ id }) => id), [], "nach 23 Stunden");
  await sweep(store, spies, { nowMs: Date.parse("2026-08-27T13:00:00Z") });
  assert.deepEqual(spies.vorfaelle.map(({ id }) => id), ["hold:platform_number_in_use:n1"], "nach 25 Stunden");
});

test("C8 (d) Neustart zwischen den Sweeps -> immer noch KEIN zweiter Befund (Marker ueberlebt den Prozess-Neustart)", async () => {
  const stateVorNeustart = seed({ suspendedAt: ALT_SUSPENDED_AT });
  const storeVorNeustart = await makeStore(stateVorNeustart);
  const spiesVorNeustart = makeSpies();
  await runPlatformHoldEscalationSweep({
    holdInZustellung: new Set(),
    store: storeVorNeustart, config: CONFIG, audit: spiesVorNeustart.audit,
    messaging: spiesVorNeustart.messaging, mailer: spiesVorNeustart.mailer, nowMs: NOW_MS,
  });
  assert.equal(spiesVorNeustart.auditCalls.length, 1);

  const stateNachNeustart = JSON.parse(JSON.stringify(stateVorNeustart));
  delete stateNachNeustart.platformNumberUse;
  delete stateNachNeustart.numbers;
  const storeNachNeustart = await makeStore(stateNachNeustart, { db: storeVorNeustart.db });
  const spiesNachNeustart = makeSpies();
  await runPlatformHoldEscalationSweep({
    holdInZustellung: new Set(),
    store: storeNachNeustart, config: CONFIG, audit: spiesNachNeustart.audit,
    messaging: spiesNachNeustart.messaging, mailer: spiesNachNeustart.mailer, nowMs: NOW_MS,
  });
  assert.equal(spiesNachNeustart.auditCalls.length, 0, "der ueberlebende Marker verhindert einen zweiten Befund nach dem Neustart");
  assert.equal(spiesNachNeustart.vorfaelle.length, 0);
  assert.equal(spiesNachNeustart.smsCalls.length, 0);
  assert.equal((await storeNachNeustart.marken()).length, 1, "kein zweiter Marker nach dem Neustart");
});

test("C8-Aus: platformHoldEscalationMaxAgeMs=0 haelt die Eskalation komplett aus (Rollback-Hebel)", async () => {
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT });
  const store = await makeStore(state);
  const spies = makeSpies();
  const configAus = { ...CONFIG, billing: { ...CONFIG.billing, platformHoldEscalationMaxAgeMs: 0 } };
  await sweep(store, spies, { config: configAus });
  assert.equal(spies.auditCalls.length, 0);
  assert.equal((await store.marken()).length, 0);
});

test("C8-Regression (Review Runde 2): alter HOLD + erfolgreicher Anruf im Fenster -> ueber zwei Sweep-Ticks GENAU EIN Befund, KEINE outage_recovered-Zeile auf dem HOLD-Code", async () => {
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT });
  state.calls = [
    {
      id: "call_ok", tenantId: "t_andere", direction: "outbound",
      endedAt: "2026-08-27T16:44:00Z", answeredAt: "2026-08-27T16:43:50Z",
      failureReason: null, to: "+12025550199",
    },
  ];
  const store = await makeStore(state);
  const spies = makeSpies();
  const configVoll = {
    ...CONFIG,
    billing: {
      ...CONFIG.billing,
      outageAlertWindowMs: EINE_STUNDE_MS,
      outageAlertMinFailures: 3,
      outageAlertMinAttempts: 20,
      outageAlertFailSharePercent: 20,
      outageAlertDebounceMs: 21600000,
      outageAlertRetryMs: 900000,
    },
  };

  await sweep(store, spies, { config: configVoll });
  await runOutageRecoverySweep({ store, config: configVoll, audit: spies.audit, nowMs: NOW_MS });
  assert.equal(spies.auditCalls.length, 1, "genau ein Befund nach Tick 1 (Regression: der Erholungs-Sweep schloss den HOLD-Marker im selben Tick faelschlich)");
  assert.equal(spies.auditCalls[0].action, "platform_hold_escalation");

  const tick2 = NOW_MS + EINE_STUNDE_MS;
  await runOutageRecoverySweep({ store, config: configVoll, audit: spies.audit, nowMs: tick2 });
  await sweep(store, spies, { config: configVoll, nowMs: tick2 });
  assert.equal(spies.auditCalls.length, 1, "kein zweiter Befund nach Tick 2 (Regression: outage_recovered schloss den Marker, die Eskalation wiederholte sich)");
  assert.ok(!spies.auditCalls.some((eintrag) => eintrag.action === "outage_recovered"), "keine outage_recovered-Zeile auf einem hold:-Code");
  const [marker] = await store.marken();
  assert.equal(marker.code, `hold:${NUMBER_HOLD_REASON.PLATFORM_IN_USE}:n1`);
  assert.equal(marker.closedAt, null, "der HOLD-Marker bleibt dauerhaft offen - kein Erholungs-Uebergang fuer HOLD-Codes");
});

test("Hängen mehrere Nummern fest, nennt jede Meldung die Zahl aller betroffenen Kündigungen und Nummern", async () => {
  const store = await makeStore(
    seedMehrere([
      { id: "n1", tenantId: "t1", e164: "+493012345001" },
      { id: "n2", tenantId: "t1", e164: "+493012345002" },
      { id: "n3", tenantId: "t2", e164: "+493012345003" },
    ]),
  );
  const spies = makeSpies();
  await sweep(store, spies);
  assert.equal(spies.vorfaelle.length, 3, "je Nummer eine Meldung");
  for (const { text } of spies.vorfaelle) assert.match(text, /kuendigungen=2 nummern=3\b/);
});

test("C8-Wiederholung: lehnt der Eingang ab, gilt die Wiederholfrist genau - eine Millisekunde davor nichts, zur Frist dieselbe Meldung erneut", async () => {
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT });
  const store = await makeStore(state);
  const spies = makeSpies();
  const abgelehnt = [];
  globalThis.fetch = async (adresse, anfrage) => {
    abgelehnt.push(JSON.parse(anfrage.body).incident.id);
    return new Response(null, { status: 500 });
  };
  const config = { ...CONFIG, billing: { ...CONFIG.billing, outageAlertRetryMs: 900000 } };
  const lauf = (nowMs) => sweep(store, spies, { config, nowMs });
  await lauf(NOW_MS);
  assert.equal(abgelehnt.length, 1);
  assert.equal((await store.marken())[0].reportedAt, null);
  await lauf(NOW_MS + 899999);
  assert.equal(abgelehnt.length, 1, "eine Millisekunde vor der Frist: nichts");
  await lauf(NOW_MS + 900000);
  assert.equal(abgelehnt.length, 2, "zur Frist: erneut");
  assert.equal(abgelehnt[1], abgelehnt[0]);
});

test("HOLD-Eskalation: lehnt Better Stack die Meldung erst ab und nimmt die Wiederholung an, kommt auch 30 Tage später keine weitere", async () => {
  const store = await makeStore(seed({ suspendedAt: ALT_SUSPENDED_AT }));
  const antworten = [500, 200];
  const erhalten = [];
  globalThis.fetch = async (adresse, anfrage) => {
    const { id, status } = JSON.parse(anfrage.body).incident;
    erhalten.push({ id, status });
    return new Response(null, { status: antworten[erhalten.length - 1] ?? 200 });
  };
  const config = { ...CONFIG, billing: { ...CONFIG.billing, outageAlertRetryMs: 900000, outageAlertDebounceMs: 21600000 } };
  const lauf = (zeitpunkt) =>
    runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config, audit: () => {}, nowMs: Date.parse(zeitpunkt) });
  await lauf("2026-08-27T16:45:00Z");
  await lauf("2026-08-27T17:45:00Z");
  await lauf("2026-08-27T18:45:00Z");
  await lauf("2026-09-26T16:45:00Z");
  assert.deepEqual(erhalten, [
    { id: "hold:platform_number_in_use:n1", status: "alert" },
    { id: "hold:platform_number_in_use:n1", status: "alert" },
  ]);
});

test("HOLD-Eskalation: zwei ueberlappende Laeufe derselben Wache melden dieselbe Nummer nur einmal", async () => {
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT });
  const spies = makeSpies();
  const ohneWiederholfrist = { ...CONFIG, billing: { ...CONFIG.billing, outageAlertRetryMs: 0 } };
  const angekommen = Promise.withResolvers();
  const freigabe = Promise.withResolvers();
  const nurErsteWartet = [freigabe.promise];
  const zugestellt = [];
  globalThis.fetch = async (adresse, anfrage) => {
    zugestellt.push(JSON.parse(anfrage.body).incident.id);
    angekommen.resolve();
    await nurErsteWartet.shift();
    return new Response(null, { status: 500 });
  };
  const wache = makeOutageWatch({ store: await makeStore(state), config: ohneWiederholfrist, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer });
  const ersterLauf = wache.runHoldEscalationSweep();
  await Promise.race([angekommen.promise, ersterLauf]);
  await wache.runHoldEscalationSweep();
  freigabe.resolve();
  await ersterLauf;
  assert.deepEqual(zugestellt, [`hold:${NUMBER_HOLD_REASON.PLATFORM_IN_USE}:n1`], "waehrend der erste Lauf zustellt, meldet der zweite Lauf derselben Wache die Nummer nicht noch einmal");
});

test("HOLD-Eskalation liest frisch: in der Datenbank schon released -> KEIN Befund", async () => {
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT });
  const [veraltet] = state.numbers;
  const store = await makeStore({ ...state, numbers: [{ ...veraltet, status: NUMBER_STATUS.RELEASED, e164: null }] });
  const spies = makeSpies();
  await sweep(store, spies);
  assert.deepEqual(spies.auditCalls, [], "eine in der Datenbank freigegebene Nummer wird nicht nach der veralteten Kopie eskaliert");
  assert.deepEqual(spies.vorfaelle, []);
  assert.deepEqual(await store.marken(), []);
});

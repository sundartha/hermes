import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { platformHoldEscalationCandidates } from "../../src/store/state-ops.js";
import { makeOutageWatch, runPlatformHoldEscalationSweep, runOutageRecoverySweep } from "../../src/anrufe/eingang.ts";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { PROVIDER, PLATFORM_NUMBER_PURPOSE, NUMBER_HOLD_REASON } from "../../src/begriffe/nummern-vergabe.ts";
import { ausfallSpeicher } from "../gemeinsam/ausfall-speicher.js";
import { legeNummernAn } from "../pg-helpers.js";

const SCHWELLE_MS = 86400000;
const ZWEI_MELDUNGEN = 2;
const EINE_STUNDE_MS = 3600000;
const WEIT_UEBER_JEDE_FRIST_VIELFACHES = 30;
const NOW_ISO = "2026-08-27T16:45:00Z";
const NOW_MS = Date.parse(NOW_ISO);
const ALT_SUSPENDED_AT = "2026-08-26T15:45:00Z";
const JUNG_SUSPENDED_AT = "2026-08-27T15:45:00Z";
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

test("Selektor: HOLD juenger als die Schwelle -> KEIN Kandidat (Positiv-Kontrolle der Gegenrichtung)", () => {
  const state = seed({ suspendedAt: JUNG_SUSPENDED_AT });
  const candidates = platformHoldEscalationCandidates(state, { nowMs: NOW_MS, maxAgeMs: SCHWELLE_MS });
  assert.deepEqual(candidates, []);
});

test("Selektor: HOLD aelter als die Schwelle -> GENAU EIN Kandidat", () => {
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT });
  const candidates = platformHoldEscalationCandidates(state, { nowMs: NOW_MS, maxAgeMs: SCHWELLE_MS });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].id, "n1");
});

test("Selektor-Gegenprobe: HOLD-Grund NON_TELNYX (nicht platform_number_in_use) -> KEIN Kandidat, obwohl alt", () => {
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT, holdReason: NUMBER_HOLD_REASON.NON_TELNYX });
  const candidates = platformHoldEscalationCandidates(state, { nowMs: NOW_MS, maxAgeMs: SCHWELLE_MS });
  assert.deepEqual(candidates, [], "nur platform_number_in_use eskaliert - kein anderer HOLD-Grund");
});

test("Selektor-Gegenprobe: numberReleasePending=false -> KEIN Kandidat (nichts haengt)", () => {
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT, numberReleasePending: false });
  const candidates = platformHoldEscalationCandidates(state, { nowMs: NOW_MS, maxAgeMs: SCHWELLE_MS });
  assert.deepEqual(candidates, []);
});

test("Selektor: kein Zeitanker (suspendedAt fehlt) -> fail-closed KEIN Kandidat", () => {
  const state = seed({ suspendedAt: null });
  const candidates = platformHoldEscalationCandidates(state, { nowMs: NOW_MS, maxAgeMs: SCHWELLE_MS });
  assert.deepEqual(candidates, []);
});

test("C8 (a) HOLD juenger als die Schwelle -> KEIN Befund", async () => {
  const state = seed({ suspendedAt: JUNG_SUSPENDED_AT });
  const store = await makeStore(state);
  const spies = makeSpies();
  await runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS });
  assert.equal(spies.auditCalls.length, 0);
  assert.equal(spies.vorfaelle.length, 0);
  assert.equal(spies.smsCalls.length, 0);
  assert.equal((await store.marken()).length, 0, "kein Marker angelegt, solange die Schwelle nicht ueberschritten ist");
});

test("C8 (b) HOLD aelter als die Schwelle -> GENAU EIN Befund ueber denselben Meldeweg", async () => {
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT });
  const store = await makeStore(state);
  const spies = makeSpies();
  await runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS });
  assert.equal(spies.auditCalls.length, 1);
  assert.equal(spies.auditCalls[0].action, "platform_hold_escalation");
  assert.equal(spies.vorfaelle.length, 1, "genau ein Vorfall ging an den Eingang");
  assert.equal(spies.vorfaelle[0].status, "alert");
  assert.equal(spies.vorfaelle[0].id, `hold:${NUMBER_HOLD_REASON.PLATFORM_IN_USE}:n1`);
  assert.equal(spies.mailCalls.length, 0, "keine Mail");
  assert.equal(spies.smsCalls.length, 0, "keine SMS");
  const [marker] = await store.marken();
  assert.equal(marker.code, `hold:${NUMBER_HOLD_REASON.PLATFORM_IN_USE}:n1`);
  assert.equal(marker.closedAt, null, "der Marker schliesst sich nicht selbst (dauerhaft entprellt, kein Erholungs-Uebergang)");
  assert.ok(marker.reportedAt, "reportedAt gesetzt (Eingang hat angenommen)");
});

test("C8 (c) zweiter Sweep unmittelbar danach -> KEIN weiterer Befund (permanent entprellt, nicht nur eine Frist)", async () => {
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT });
  const store = await makeStore(state);
  const spies = makeSpies();
  await runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS });
  assert.equal(spies.auditCalls.length, 1, "erster Sweep meldet");
  const vielSpaeter = NOW_MS + WEIT_UEBER_JEDE_FRIST_VIELFACHES * SCHWELLE_MS;
  await runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: vielSpaeter });
  assert.equal(spies.auditCalls.length, 1, "kein zweiter Befund im selben Prozess");
  assert.equal(spies.vorfaelle.length, 1);
  assert.equal(spies.smsCalls.length, 0);
  assert.equal((await store.marken()).length, 1, "kein zweiter Marker angelegt");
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

test("C8-PII: der Betreiber-Befund traegt keine Rufnummer/Tenant-ID/Nummern-ID", async () => {
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT });
  const store = await makeStore(state);
  const spies = makeSpies();
  await runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS });
  const body = spies.vorfaelle[0].text;
  assert.ok(!/\+?\d{7,}/.test(body), `keine Rufnummer im Body: ${body}`);
  assert.ok(!/\bt1\b/.test(body), `keine Tenant-ID im Body: ${body}`);
  assert.ok(!/\bn1\b/.test(body), `keine Nummern-ID im Body: ${body}`);
  assert.ok(body.includes("platform_number_in_use"), body);
});

test("C8-Aus: platformHoldEscalationMaxAgeMs=0 haelt die Eskalation komplett aus (Rollback-Hebel)", async () => {
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT });
  const store = await makeStore(state);
  const spies = makeSpies();
  const configAus = { ...CONFIG, billing: { ...CONFIG.billing, platformHoldEscalationMaxAgeMs: 0 } };
  await runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config: configAus, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS });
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

  await runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config: configVoll, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS });
  await runOutageRecoverySweep({ store, config: configVoll, audit: spies.audit, nowMs: NOW_MS });
  assert.equal(spies.auditCalls.length, 1, "genau ein Befund nach Tick 1 (Regression: der Erholungs-Sweep schloss den HOLD-Marker im selben Tick faelschlich)");
  assert.equal(spies.auditCalls[0].action, "platform_hold_escalation");

  const tick2 = NOW_MS + EINE_STUNDE_MS;
  await runOutageRecoverySweep({ store, config: configVoll, audit: spies.audit, nowMs: tick2 });
  await runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config: configVoll, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: tick2 });
  assert.equal(spies.auditCalls.length, 1, "kein zweiter Befund nach Tick 2 (Regression: outage_recovered schloss den Marker, die Eskalation wiederholte sich)");
  assert.ok(!spies.auditCalls.some((eintrag) => eintrag.action === "outage_recovered"), "keine outage_recovered-Zeile auf einem hold:-Code");
  const [marker] = await store.marken();
  assert.equal(marker.code, `hold:${NUMBER_HOLD_REASON.PLATFORM_IN_USE}:n1`);
  assert.equal(marker.closedAt, null, "der HOLD-Marker bleibt dauerhaft offen - kein Erholungs-Uebergang fuer HOLD-Codes");
});

test("B-1: zwei Tenants mit je einem alten HOLD -> Vorfall-Text enthaelt kuendigungen=2 nummern=2", async () => {
  const state = seedMehrere([
    { id: "n1", tenantId: "t1", e164: "+493012345001" },
    { id: "n2", tenantId: "t2", e164: "+493012345002" },
  ]);
  const store = await makeStore(state);
  const spies = makeSpies();
  await runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS });
  assert.equal(spies.vorfaelle.length, ZWEI_MELDUNGEN, "zwei Nummern -> zwei Meldungen (je Nummer eine, s. Modul-Kommentar)");
  for (const mail of spies.vorfaelle) {
    assert.match(mail.text, /kuendigungen=2 nummern=2/, `Body traegt die GESAMTzahlen: ${mail.text}`);
  }
});

test("B-2: ein Tenant mit zwei gehaltenen Nummern -> kuendigungen=1 nummern=2", async () => {
  const state = seedMehrere([
    { id: "n1", tenantId: "t1", e164: "+493012345001" },
    { id: "n2", tenantId: "t1", e164: "+493012345002" },
  ]);
  const store = await makeStore(state);
  const spies = makeSpies();
  await runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS });
  assert.equal(spies.vorfaelle.length, ZWEI_MELDUNGEN);
  for (const mail of spies.vorfaelle) {
    assert.match(mail.text, /kuendigungen=1 nummern=2/, `EIN Tenant, zwei Nummern: ${mail.text}`);
  }
});

test("B-3: PII-Nachweis fuer die neue Zaehler-Zeile - keine Rufnummer, keine Tenant-/Nummern-ID", async () => {
  const state = seedMehrere([
    { id: "n1", tenantId: "t1", e164: "+493012345001" },
    { id: "n2", tenantId: "t2", e164: "+493012345002" },
  ]);
  const store = await makeStore(state);
  const spies = makeSpies();
  await runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS });
  for (const mail of spies.vorfaelle) {
    assert.ok(!/\+?\d{7,}/.test(mail.text), `keine Rufnummer im Body: ${mail.text}`);
    assert.ok(!/\bt1\b/.test(mail.text) && !/\bt2\b/.test(mail.text), `keine Tenant-ID im Body: ${mail.text}`);
    assert.ok(!/\bn1\b/.test(mail.text) && !/\bn2\b/.test(mail.text), `keine Nummern-ID im Body: ${mail.text}`);
  }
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
  const lauf = (nowMs) => runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs });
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

const SPEICHER_FEHLER = [
  ["Error", new Error("speicher kaputt"), "speicher kaputt"],
  ["Text", "speicher als text", "speicher als text"],
];

for (const [art, wurf, text] of SPEICHER_FEHLER) {
  test("HOLD-Eskalation: ein Speicherfehler (" + art + ") steht mit seinem Text im Betreiber-Log", async (t) => {
    const zeilen = [];
    t.mock.method(console, "error", (...teile) => zeilen.push(teile));
    const store = await makeStore(seed({ suspendedAt: ALT_SUSPENDED_AT }));
    store.bewachteAnrufe = () => {
      throw wurf;
    };
    await runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config: CONFIG, audit: () => {}, nowMs: NOW_MS });
    assert.deepEqual(zeilen, [["[outage] HOLD-Eskalation fehlgeschlagen:", text]]);
  });
}

test("HOLD-Eskalation: ohne Doppelmelde-Schutz bricht der Lauf mit einem Fehler ab, statt still im Log zu enden", async (t) => {
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile));
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT });
  const spies = makeSpies();
  const store = await makeStore(state);
  await assert.rejects(
    runPlatformHoldEscalationSweep({ store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS }),
    "ohne holdInZustellung soll runPlatformHoldEscalationSweep mit einem Fehler abbrechen",
  );
  assert.deepEqual(zeilen, [], "der Abbruch geschieht vor dem try und landet nicht im Betreiber-Log");
  assert.equal(spies.auditCalls.length, 0, "ohne Schutz geht keine Meldung hinaus");
  assert.equal(spies.vorfaelle.length, 0);
  assert.equal((await store.marken()).length, 0);
});

test("HOLD-Eskalation: zwei ueberlappende Laeufe derselben Wache melden dieselbe Nummer nur einmal", async () => {
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT });
  const spies = makeSpies();
  const ohneWiederholfrist = { ...CONFIG, billing: { ...CONFIG.billing, outageAlertRetryMs: 0 } };
  const angekommen = Promise.withResolvers();
  const freigabe = Promise.withResolvers();
  const zugestellt = [];
  globalThis.fetch = async (adresse, anfrage) => {
    zugestellt.push(JSON.parse(anfrage.body).incident.id);
    angekommen.resolve();
    await freigabe.promise;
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

test("HOLD-Eskalation liest frisch: die gehaltene Nummer steht in der Datenbank -> genau ein Befund", async () => {
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT });
  const store = await makeStore(state);
  const spies = makeSpies();
  await runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS });
  assert.deepEqual(spies.auditCalls.map((eintrag) => eintrag.action), ["platform_hold_escalation"], "die Nummer aus der Datenbank wird eskaliert");
  assert.deepEqual(spies.vorfaelle.map((vorfall) => vorfall.id), [`hold:${NUMBER_HOLD_REASON.PLATFORM_IN_USE}:n1`]);
});

test("HOLD-Eskalation liest frisch: in der Datenbank schon released -> KEIN Befund", async () => {
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT });
  const [veraltet] = state.numbers;
  const store = await makeStore({ ...state, numbers: [{ ...veraltet, status: NUMBER_STATUS.RELEASED, e164: null }] });
  const spies = makeSpies();
  await runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS });
  assert.deepEqual(spies.auditCalls, [], "eine in der Datenbank freigegebene Nummer wird nicht nach der veralteten Kopie eskaliert");
  assert.deepEqual(spies.vorfaelle, []);
  assert.deepEqual(await store.marken(), []);
});

test("HOLD-Eskalation liest frisch: sind die Nummern in der Datenbank nicht lesbar -> KEIN Befund, Fehler im Betreiber-Log", async (t) => {
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile));
  const state = seed({ suspendedAt: ALT_SUSPENDED_AT });
  const store = await makeStore(state);
  store.alleNummern = async () => {
    throw new Error("nummern nicht lesbar");
  };
  const spies = makeSpies();
  await runPlatformHoldEscalationSweep({ holdInZustellung: new Set(), store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS });
  assert.deepEqual(spies.auditCalls, [], "ohne lesbaren Stand der Datenbank keine Eskalation");
  assert.deepEqual(spies.vorfaelle, []);
  assert.deepEqual(zeilen, [["[outage] HOLD-Eskalation fehlgeschlagen:", "nummern nicht lesbar"]]);
});

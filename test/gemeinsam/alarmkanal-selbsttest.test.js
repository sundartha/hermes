import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { runAlertChannelSelfTest, runOutageRecoverySweep } from "../../src/anrufe/eingang.ts";
import { PLATFORM_NUMBER_PURPOSE } from "../../src/begriffe/nummern-vergabe.ts";
import { ausfallSpeicher } from "./ausfall-speicher.js";
import { stoereDatenbank } from "./datenbank-stoerung.js";

const CONFIG = Object.freeze({
  billing: {
    outageAlertSelfTestIntervalMs: 2592000000,
    platformAlertSmsTo: "+12025550143",
    betterstackAlertUrl: "https://eingang.example.test/geheimer-eingang-q7x9",
  },
  mail: { platformAlertMailTo: "ops@example.test" },
});
const CONFIG_AUS = Object.freeze({
  billing: { ...CONFIG.billing, outageAlertSelfTestIntervalMs: 0 },
  mail: CONFIG.mail,
});
const AUSFALL = "not-placed:invite-403";
const CONFIG_MIT_AUSFALLWACHE = Object.freeze({
  billing: { ...CONFIG.billing, outageAlertWindowMs: 3600000, outageAlertDebounceMs: 21600000, outageAlertRetryMs: 900000 },
  mail: CONFIG.mail,
});
const SENDER_E164 = "+15005550006";
const NOW_ISO = "2026-08-27T16:45:00Z";
const NOW_MS = Date.parse(NOW_ISO);
const echtesFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = echtesFetch;
});

function makeStore({ calls = [], outageAlerts = [], platformNumberUse = [] } = {}) {
  return ausfallSpeicher({ calls, outageAlerts, zustand: { platformNumberUse } });
}

function boundSender() {
  return [{
    id: "pnu_1", e164: SENDER_E164, purpose: PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER,
    provider: "telnyx", tenantId: null, providerNumberId: null,
    boundAt: NOW_ISO, releasedAt: null, note: null,
  }];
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

test("S1: kein Marker (nie gelaufen) -> Selbsttest feuert genau einmal als Vorfall, keine Mail, keine SMS, Marker gesetzt", async () => {
  const spies = makeSpies();
  const { store, marken } = await makeStore({ platformNumberUse: boundSender() });
  await runAlertChannelSelfTest({
    store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS,
  });
  assert.equal(spies.vorfaelle.length, 1);
  assert.equal(spies.vorfaelle[0].id, "self-test:alert-channel");
  assert.equal(spies.vorfaelle[0].status, "alert");
  assert.equal(spies.mailCalls.length, 0);
  assert.equal(spies.smsCalls.length, 0);
  assert.equal(spies.auditCalls.length, 1);
  assert.equal(spies.auditCalls[0].action, "alert_channel_self_test");
  const marker = (await marken()).find((alert) => alert.code === "self-test:alert-channel");
  assert.ok(marker, "Marker wurde angelegt");
  assert.ok(marker.lastAttemptAt, "lastAttemptAt gesetzt");
  assert.ok(marker.reportedAt, "reportedAt gesetzt (Eingang hat angenommen)");
});

test("S2: NOCH nicht faellig (letzter Versuch vor 30 Tagen minus 1 ms) -> kein zweiter Versand", async () => {
  const spies = makeSpies();
  const knappZuFrueh = new Date(NOW_MS - 2591999999).toISOString();
  const { store } = await makeStore({
    outageAlerts: [{
      id: "otg_st", code: "self-test:alert-channel", firstSeenAt: knappZuFrueh, lastSeenAt: knappZuFrueh,
      lastAttemptAt: knappZuFrueh, reportedAt: knappZuFrueh, deliveredChannels: "mail", closedAt: null,
    }],
    platformNumberUse: boundSender(),
  });
  await runAlertChannelSelfTest({
    store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS,
  });
  assert.equal(spies.vorfaelle.length, 0);
  assert.equal(spies.smsCalls.length, 0);
  assert.equal(spies.auditCalls.length, 0);
});

test("S3: Intervall abgelaufen -> feuert erneut", async () => {
  const spies = makeSpies();
  const vorLangem = new Date(NOW_MS - CONFIG.billing.outageAlertSelfTestIntervalMs - 1).toISOString();
  const { store } = await makeStore({
    outageAlerts: [{
      id: "otg_st", code: "self-test:alert-channel", firstSeenAt: vorLangem, lastSeenAt: vorLangem,
      lastAttemptAt: vorLangem, reportedAt: vorLangem, deliveredChannels: "mail", closedAt: null,
    }],
    platformNumberUse: boundSender(),
  });
  await runAlertChannelSelfTest({
    store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS,
  });
  assert.equal(spies.vorfaelle.length, 1);
  assert.equal(spies.smsCalls.length, 0);
});

test("S4: outageAlertSelfTestIntervalMs=0 (Rollback-Hebel) -> nie faellig, kein Versand, kein Wurf", async () => {
  const spies = makeSpies();
  const { store } = await makeStore({ platformNumberUse: boundSender() });
  await assert.doesNotReject(() =>
    runAlertChannelSelfTest({
      store, config: CONFIG_AUS, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS,
    }),
  );
  assert.equal(spies.vorfaelle.length, 0);
  assert.equal(spies.smsCalls.length, 0);
  assert.equal(spies.auditCalls.length, 0);
});

test("S5 (G26-Muster): zwei gleichzeitige Sweep-Ticks senden GENAU EINMAL (Reservierung vor Versand)", async () => {
  const spies = makeSpies();
  const { store } = await makeStore({ platformNumberUse: boundSender() });
  await Promise.all([
    runAlertChannelSelfTest({ store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS }),
    runAlertChannelSelfTest({ store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS }),
  ]);
  assert.equal(spies.vorfaelle.length, 1, "genau EIN Vorfall trotz zweier gleichzeitiger Ticks");
  assert.equal(spies.smsCalls.length, 0, "keine SMS");
});

function gelungenerAnruf(id, endedAt) {
  return { id, tenantId: "t_user_01ABC", direction: "outbound", to: "+12025550199", answeredAt: endedAt, endedAt, failureReason: null };
}

test("S7: laufen Selbsttest und Erholungspruefung fuenf Stunden lang stuendlich, meldet Hermes die Erholung "
  + "eines echten Ausfalls, den Selbsttest aber nur einmal und nie als erholt", async () => {
  const spies = makeSpies();
  const stunden = ["2026-08-27T16:45:00Z", "2026-08-27T17:45:00Z", "2026-08-27T18:45:00Z", "2026-08-27T19:45:00Z", "2026-08-27T20:45:00Z"];
  const { store, marken } = await makeStore({
    calls: stunden.map((endedAt, nummer) => gelungenerAnruf(`call_${nummer}`, endedAt)),
    outageAlerts: [{ id: "otg_ausfall", code: AUSFALL, firstSeenAt: "2026-08-27T15:00:00Z", lastAttemptAt: "2026-08-27T15:00:00Z", reportedAt: "2026-08-27T15:00:00Z" }],
    platformNumberUse: boundSender(),
  });
  for (const stunde of stunden) {
    const lauf = { store, config: CONFIG_MIT_AUSFALLWACHE, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: Date.parse(stunde) };
    await runAlertChannelSelfTest(lauf);
    await runOutageRecoverySweep(lauf);
  }
  assert.deepEqual(spies.vorfaelle.map(({ id, status }) => ({ id, status })), [
    { id: "self-test:alert-channel", status: "alert" },
    { id: AUSFALL, status: "resolved" },
  ]);
  assert.equal(spies.smsCalls.length, 0, "keine Selbsttest-SMS");
  const offen = (await marken()).filter(({ closedAt }) => closedAt === null).map(({ code }) => code);
  assert.deepEqual(offen, ["self-test:alert-channel"]);
});

test("S6: PII-Regex - der Selbsttest-Body traegt keine Rufnummer/Tenant-ID", async () => {
  const spies = makeSpies();
  const { store } = await makeStore({ platformNumberUse: boundSender() });
  await runAlertChannelSelfTest({
    store, config: CONFIG, audit: spies.audit, messaging: spies.messaging, mailer: spies.mailer, nowMs: NOW_MS,
  });
  const body = spies.vorfaelle[0].text;
  assert.ok(!/\+?\d{7,}/.test(body), `keine Rufnummer im Body: ${body}`);
  assert.ok(!/t_user_/.test(body), `keine Tenant-ID im Body: ${body}`);
});

test("Alarmkanal-Selbsttest: laesst sich der Vermerk nicht speichern, geht keine Meldung hinaus und nichts bricht ab; danach geht der Selbsttest genau einmal hinaus", async (t) => {
  const spies = makeSpies();
  const { store, db } = await makeStore();
  const selbsttest = () => runAlertChannelSelfTest({ store, config: CONFIG, audit: spies.audit, nowMs: NOW_MS });
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "outage_alert", bei: "INSERT" });

  await assert.doesNotReject(selbsttest());
  assert.deepEqual(spies.vorfaelle, []);
  await stoerung.beheben();
  await selbsttest();
  await selbsttest();

  assert.deepEqual(spies.vorfaelle.map(({ id, status }) => ({ id, status })), [{ id: "self-test:alert-channel", status: "alert" }]);
});

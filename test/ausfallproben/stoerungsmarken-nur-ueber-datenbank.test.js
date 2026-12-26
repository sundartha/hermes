import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { makeCallFinish } from "../../src/anrufe/eingang.ts";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { bisAngehalten, ohneZuWarten } from "../gemeinsam/speicher-mit-haltestellen.js";
import { markeSaeen, markenLesen } from "../gemeinsam/ausfall-speicher.js";

const EINGANG_URL = "https://eingang.example.test/stoerung-eingang";
const CODE_GLEICHZEITIG = "not-placed:invite-403";
const CODE_BEI_HAENGENDEM_ANRUF = "not-placed:invite-404";
const KUNDE = "t_user_01ABC";
const ANRUF_ANLEGEN = /INSERT\s+INTO\s+call\b/i;
const ZEITGRENZE = { timeout: 120_000 };
const CONFIG = Object.freeze({
  privacy: {},
  server: { publicUrl: "https://hermes.example.test" },
  billing: {
    paymentEnabled: false,
    smsCostCents: 0,
    outageAlertWindowMs: 3_600_000,
    outageAlertMinFailures: 3,
    outageAlertMinAttempts: 20,
    outageAlertFailSharePercent: 20,
    outageAlertDebounceMs: 21_600_000,
    outageAlertRetryMs: 900_000,
    platformAlertSmsTo: "+12025550143",
    betterstackAlertUrl: EINGANG_URL,
  },
  mail: { platformAlertMailTo: "ops@example.test" },
});
const echtesFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = echtesFetch;
});

function gescheiterteAnrufe(code) {
  return ["16:43", "16:44", "16:45"].map((uhr, i) => ({
    id: `call_${code}_${i}`, tenantId: KUNDE, direction: "outbound", status: "failed", transcript: [],
    endedAt: `2026-08-27T${uhr}:00.000Z`, answeredAt: null, failureReason: `${code}-D51`, to: "+12025550199",
  }));
}

function versandZaehlen() {
  const gesendet = { vorfaelle: [], mails: [], sms: [] };
  globalThis.fetch = async (adresse, anfrage) => {
    gesendet.vorfaelle.push({ adresse, status: JSON.parse(anfrage.body).incident?.status });
    return new Response(null, { status: 200 });
  };
  const mailer = { async sendMail(mail) { gesendet.mails.push(mail); } };
  const messaging = () => ({ async sendSms(sms) { gesendet.sms.push(sms); } });
  return { gesendet, mailer, messaging };
}

const ABSCHLUSS_NEBENWEGE = Object.freeze({
  releaseOutboundReserve: async () => {},
  addNotification: () => {},
  purgeTranscript: () => {},
  tenantContext: () => ({ settings: { agentName: "Hermes" } }),
  recordUsageEventBestaetigt: async () => {},
  markBilled: () => {},
  markInboxEntry: () => {},
  markSummaryMailSent: () => {},
  markSummarySmsSent: () => {},
});

function anrufBeenden({ store, call, mailer, messaging }) {
  const finish = makeCallFinish({
    store: new Proxy(store, { get: (ziel, name) => (Object.hasOwn(ABSCHLUSS_NEBENWEGE, name) ? ABSCHLUSS_NEBENWEGE[name] : Reflect.get(ziel, name)) }),
    config: CONFIG,
    metering: { recordVoiceMinuteMeter: () => {}, reconcileVoiceBudget: () => {} },
    messaging,
    summarizeCall: async () => ({ summary: "", actionItems: [] }),
    planSummarySms: () => ({ send: false, reason: null }),
    audit: () => {},
    mailer,
    accountsRef: { current: { accountByTenant: async () => null } },
  });
  return finish.finishCall(call);
}

function mitAnrufen(speicher, calls) {
  return new Proxy(speicher, {
    get: (ziel, name) => (name === "exportTenantDataGelesen" ? async () => ({ calls }) : Reflect.get(ziel, name)),
  });
}

function runnerMitHaltbaremAnruf(db) {
  let schlange = Promise.resolve();
  const halt = { an: false, angekommen: Promise.withResolvers(), ende: Promise.withResolvers() };

  function verbindung(platzFreigeben) {
    let getrennt = false;
    return {
      query: async (text, werte) => {
        if (getrennt) throw new Error("Verbindung getrennt (Test)");
        if (!halt.an || !ANRUF_ANLEGEN.test(text)) return db.query(text, werte);
        getrennt = true;
        await db.query("ROLLBACK");
        platzFreigeben();
        halt.angekommen.resolve();
        await halt.ende.promise;
        throw new Error("Verbindung getrennt (Test)");
      },
      exec: (sql) => db.exec(sql),
    };
  }

  return {
    withClient: (arbeit) => {
      const platz = Promise.withResolvers();
      const lauf = schlange.then(() => arbeit(verbindung(platz.resolve)));
      schlange = Promise.race([lauf.then(() => {}, () => {}), platz.promise]);
      return lauf;
    },
    anrufAnlegenHaelt: () => {
      halt.an = true;
      return { angekommen: halt.angekommen.promise, abbrechen: halt.ende.resolve };
    },
  };
}

const db = await pgliteAlsRolleOhneSuperuser();
const runner = runnerMitHaltbaremAnruf(db);
const a = makePgStoreMitSperre(runner);
await a.init();
const b = makePgStoreMitSperre(runner);
await b.init();

async function stoerungAufBeidenInstanzen(code) {
  const seit = "2026-08-27T16:00:00.000Z";
  await markeSaeen(db, { code, firstSeenAt: seit, lastSeenAt: seit });
  const calls = gescheiterteAnrufe(code);
  const { gesendet, mailer, messaging } = versandZaehlen();
  const beenden = () => Promise.all([a, b].map((instanz) => anrufBeenden({ store: mitAnrufen(instanz, calls), call: calls.at(-1), mailer, messaging })));
  return { gesendet, beenden };
}

async function pruefeGenauEineMeldung(gesendet, code) {
  assert.deepEqual(gesendet, { vorfaelle: [{ adresse: EINGANG_URL, status: "alert" }], mails: [], sms: [] }, "genau eine Meldung geht hinaus");
  const offen = (await markenLesen(db)).filter((marke) => marke.code === code && marke.closedAt === null);
  assert.equal(offen.length, 1, "es gibt eine offene Störungsmarke");
  assert.equal(offen[0].deliveredChannels, "better-stack", "die Marke hält fest, dass gemeldet ist");
}

function konsoleStumm(t) {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
}

test("Störungsmeldung: sehen zwei Instanzen dieselbe Störung gleichzeitig, geht genau eine Meldung hinaus", ZEITGRENZE, async (t) => {
  konsoleStumm(t);
  const { gesendet, beenden } = await stoerungAufBeidenInstanzen(CODE_GLEICHZEITIG);

  await beenden();

  await pruefeGenauEineMeldung(gesendet, CODE_GLEICHZEITIG);
});

test("Störungsmeldung: hängt auf einer Instanz das Schreiben eines Anrufs, geht die Meldung trotzdem sofort und genau einmal hinaus", ZEITGRENZE, async (t) => {
  konsoleStumm(t);
  const { gesendet, beenden } = await stoerungAufBeidenInstanzen(CODE_BEI_HAENGENDEM_ANRUF);
  const halt = runner.anrufAnlegenHaelt();
  const call = a.createCall({ direction: "outbound", from: "+49", to: "+4915112345678", tenantId: KUNDE });
  const haengend = a.persistCall(call.id);
  haengend.catch(() => {});
  try {
    await bisAngehalten(halt, haengend);

    await ohneZuWarten(beenden(), "die Störungsmeldung wartet auf das hängende Schreiben eines Anrufs");

    await pruefeGenauEineMeldung(gesendet, CODE_BEI_HAENGENDEM_ANRUF);
  } finally {
    halt.abbrechen();
    await haengend.catch(() => {});
  }
});

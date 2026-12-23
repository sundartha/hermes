import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { speicherBereiche } from "../../src/store.js";
import { makeCallFinish } from "../../src/telephony/call-finish.ts";
import { makePgStore, makePgStoreMitSperre, makePgTestStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { markeSaeen, markenLesen } from "../gemeinsam/ausfall-speicher.js";

const EINGANG_URL = "https://eingang.example.test/stoerung-eingang";
const BUCKET = "not-placed:invite-403";
const MELDER_FEHLER = "[outage] Ausfall-Melder fehlgeschlagen:";
const WARTEZEIT_MS = 2000;
const KOPIE_UND_SPERRE = Object.freeze(["load", "save", "withStoreLock"]);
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
const OFFENE_MARKE = Object.freeze({
  id: "otg_offen", code: BUCKET, firstSeenAt: "2026-08-27T16:00:00.000Z", lastSeenAt: "2026-08-27T16:00:00.000Z",
});
const AUSFALL_FUNKTIONEN_MIT_EINGABE = Object.freeze({
  sendeplatzReserviert: [{ bucket: BUCKET, nowMs: 1 }],
  sendeplatzReservieren: [{ bucket: BUCKET, nowMs: 1, frei: () => true }],
  urteilClaimen: [{ bucket: BUCKET, nowMs: 1, beurteile: () => ({ alarm: true }), istAlarm: () => true }],
  alarmVersendet: [{ code: BUCKET, nowMs: 1, channels: [] }],
  notizClaimen: [{ code: BUCKET, nowMs: 1 }],
  markerSchliessen: [{ code: BUCKET, nowMs: 1 }],
  holdEskalationClaimen: [{ bucket: BUCKET, nowMs: 1 }],
  selbsttestClaimen: [{ bucket: BUCKET, nowMs: 1, faellig: () => true }],
  offeneMarkerSchliessen: [{ istZuSchliessen: () => true, nowMs: 1 }],
  offenerMarker: [{ code: BUCKET }],
  offeneAusfallZustand: [],
  offeneMarkerListe: [],
  beanspruchMarker: [{ code: BUCKET, nowMs: 1, istFaellig: () => true }],
});

const echtesFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = echtesFetch;
});

function ausfallAnrufe() {
  return ["16:43", "16:44", "16:45"].map((uhr, i) => ({
    id: `call_stoerung_${i}`, tenantId: "t_user_01ABC", direction: "outbound", status: "failed", transcript: [],
    endedAt: `2026-08-27T${uhr}:00.000Z`, answeredAt: null, failureReason: `${BUCKET}-D51`, to: "+12025550199",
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
  tenantNewsletterConsent: () => ({ consent: false }),
  confirmedNewsletterRecipients: () => [],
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

function mitAnrufen(speicher, calls, ersetzt = {}) {
  return new Proxy(speicher, {
    get: (ziel, name) => {
      if (name === "exportTenantDataGelesen") return async () => ({ calls });
      if (Object.hasOwn(ersetzt, name)) return ersetzt[name];
      return Reflect.get(ziel, name);
    },
  });
}

function fehlerzeilen(t) {
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile.map(String).join(" ")));
  t.mock.method(console, "warn", () => {});
  return zeilen;
}

function mitFrist(versprechen, was) {
  const signal = AbortSignal.timeout(WARTEZEIT_MS);
  const frist = new Promise((_, ablehnen) => {
    signal.addEventListener("abort", () => ablehnen(new Error(`${was} wartet auf ein haengendes Schreiben der Schreibreihe`)), { once: true });
  });
  return Promise.race([versprechen, frist]);
}

async function neuGeoeffnet(db) {
  const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) };
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  return speicher;
}

async function zweiInstanzenAnEinerDatenbank() {
  const gemeinsam = await pgliteAlsRolleOhneSuperuser();
  let schlange = Promise.resolve();
  const runner = {
    withClient: (arbeit) => {
      const lauf = schlange.then(() => arbeit({ query: (text, werte) => gemeinsam.query(text, werte), exec: (sql) => gemeinsam.exec(sql) }));
      schlange = lauf.then(() => {}, () => {});
      return lauf;
    },
  };
  const a = makePgStoreMitSperre(runner);
  await a.init();
  const b = makePgStoreMitSperre(runner);
  await b.init();
  return { a, b, db: gemeinsam };
}

test("Störungsmeldung: ohne Datenbank-Weg für die Störungsmarken geht keine Nachricht raus, und der Melder schreibt eine Fehlerzeile", async (t) => {
  const { db } = await makePgTestStore();
  await markeSaeen(db, OFFENE_MARKE);
  const store = await neuGeoeffnet(db);
  const calls = ausfallAnrufe();
  const ohneSql = mitAnrufen(store, calls, { ausfallSql: undefined });
  const { gesendet, mailer, messaging } = versandZaehlen();
  const fehler = fehlerzeilen(t);

  await anrufBeenden({ store: ohneSql, call: calls[2], mailer, messaging }).catch(() => {});

  assert.deepEqual(gesendet, { vorfaelle: [], mails: [], sms: [] }, "ohne lesbare Störungsmarke darf keine Nachricht rausgehen");
  assert.ok(fehler.some((zeile) => zeile.startsWith(MELDER_FEHLER)), `keine Fehlerzeile des Melders:\n${fehler.join("\n")}`);
  const [marke] = await markenLesen(db);
  assert.equal(marke.lastAttemptAt, null, "die Marke in der Datenbank ist unberührt");
});

test("Störungsmarken: ohne Datenbank-Weg lehnt jede Ausfall-Funktion ab, statt aus einer Kopie zu lesen oder zu schreiben", async () => {
  const { store } = await makePgTestStore();
  const ausfall = speicherBereiche(mitAnrufen(store, [], { ausfallSql: undefined })).ausfall;
  for (const [name, eingabe] of Object.entries(AUSFALL_FUNKTIONEN_MIT_EINGABE)) {
    await assert.rejects(Promise.resolve().then(() => ausfall[name](...eingabe)), Error, `${name} lief ohne ausfallSql durch`);
  }
});

test("Störungsmeldung: melden zwei Instanzen dieselbe Störung gleichzeitig, geht genau eine Nachricht raus", async (t) => {
  const { a, b, db } = await zweiInstanzenAnEinerDatenbank();
  await markeSaeen(db, OFFENE_MARKE);
  const calls = ausfallAnrufe();
  const { gesendet, mailer, messaging } = versandZaehlen();
  fehlerzeilen(t);

  await Promise.all(
    [a, b].map((instanz) =>
      anrufBeenden({ store: mitAnrufen(instanz, calls), call: calls[2], mailer, messaging }),
    ),
  );

  assert.deepEqual(gesendet.vorfaelle, [{ adresse: EINGANG_URL, status: "alert" }]);
  const offen = (await markenLesen(db)).filter((marke) => marke.code === BUCKET && marke.closedAt === null);
  assert.equal(offen.length, 1);
  assert.equal(offen[0].deliveredChannels, "better-stack");
});

test("Störungsmarken: hängt ein Schreiben in der Schreibreihe, werden Marken trotzdem sofort geschrieben und gelesen", async () => {
  const { db } = await makePgTestStore();
  let freigeben;
  const anrufAnlegenHaelt = new Promise((weiter) => {
    freigeben = weiter;
  });
  const runner = {
    withClient: (arbeit) =>
      arbeit({
        query: async (text, werte) => {
          if (/INSERT\s+INTO\s+call\b/i.test(text)) await anrufAnlegenHaelt;
          return db.query(text, werte);
        },
        exec: (sql) => db.exec(sql),
      }),
  };
  const speicher = makePgStore(runner);
  await speicher.init();
  const call = speicher.createCall({ direction: "outbound", from: "+49", to: "+4915112345678", tenantId: "t_user_01ABC" });
  const haengend = speicher.persistCall(call.id).catch(() => {});
  const ausfall = speicherBereiche(mitAnrufen(speicher, [])).ausfall;
  try {
    assert.equal(await mitFrist(ausfall.sendeplatzReservieren({ bucket: BUCKET, nowMs: 1000, frei: () => true }), "sendeplatzReservieren"), true);
    await mitFrist(ausfall.alarmVersendet({ code: BUCKET, nowMs: 2000, channels: ["better-stack"] }), "alarmVersendet");
    const marke = await mitFrist(ausfall.offenerMarker({ code: BUCKET }), "offenerMarker");
    assert.equal(marke.deliveredChannels, "better-stack");
    await mitFrist(ausfall.markerSchliessen({ code: BUCKET, nowMs: 3000 }), "markerSchliessen");
    assert.equal(await mitFrist(ausfall.offenerMarker({ code: BUCKET }), "offenerMarker"), undefined);
  } finally {
    freigeben();
    await haengend;
  }
});

test("Störungsmarken: die Ausfall-Wege kommen ohne Kopie, Sperre und save() des Speichers aus", async () => {
  const { store, db } = await makePgTestStore();
  await markeSaeen(db, OFFENE_MARKE);
  const verboten = (name) => () => {
    throw new Error(`Ausfall-Weg benutzt ${name}()`);
  };
  const ausfall = speicherBereiche(
    mitAnrufen(store, ausfallAnrufe(), Object.fromEntries(KOPIE_UND_SPERRE.map((name) => [name, verboten(name)]))),
  ).ausfall;
  for (const [name, eingabe] of Object.entries(AUSFALL_FUNKTIONEN_MIT_EINGABE)) {
    await assert.doesNotReject(Promise.resolve().then(() => ausfall[name](...eingabe)), `${name} braucht die Kopie`);
  }
});

test("Störungsmarken: der Speicher führt keine Kopie der Marken, weder nach dem Laden noch nach einem Neustart", async () => {
  const { store, db } = await makePgTestStore();
  await markeSaeen(db, OFFENE_MARKE);
  const neu = await neuGeoeffnet(db);

  assert.equal(neu.load().outageAlerts, undefined);
  assert.equal(store.load().outageAlerts, undefined);
  assert.equal((await speicherBereiche(neu).ausfall.offenerMarker({ code: BUCKET })).id, OFFENE_MARKE.id);
});

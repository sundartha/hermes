import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makePgStore, makePgTestStore } from "../pg-helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { KONTINGENT_JE_TARIF, kontingentAus } from "../helpers/freie-minuten.js";
import { liesRestminuten, liesRestsekunden, makeMetering } from "../../src/billing/eingang.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import { SESSION_COOKIE_NAME, makeAccounts, makeSessions, signValue, webAuth, webAuthAllowPending } from "../../src/kundenkonto/web-auth.js";

const ZEITGRENZE_MS = 20_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const SITZUNGS_GEHEIMNIS = "restminuten-db-sitzung-0123456789";
const ANMELDUNG = "restminuten-db";
const KUNDE = `t_${ANMELDUNG}`;
const KONTINGENT = 30;
const SEKUNDEN_JE_MINUTE = 60;
const MS_JE_SEKUNDE = 1000;
const HTTP_OK = 200;
const SITZUNG_SEKUNDEN = 3600;

const PERIODENBEGINN_ISO = "2026-01-01T00:00:00.000Z";
const periodenbeginnSekunden = Date.parse(PERIODENBEGINN_ISO) / MS_JE_SEKUNDE;
const IN_DER_PERIODE_ISO = "2026-01-02T10:00:00.000Z";
const VOR_DER_PERIODE_ISO = "2025-12-20T10:00:00.000Z";
const B_BUCHT_ISO = "2026-01-03T10:00:00.000Z";
const JETZT_MS = Date.parse("2026-01-04T10:00:00.000Z");

const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const ABO_SETZEN = `UPDATE tenant SET stripe_plan_slug = 'starter', stripe_current_period_start = $2, abo_zustand = 'aktiv'
  WHERE id = $1`;
const EREIGNIS_ANLEGEN = `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at)
  VALUES ($1, $2, NULL, $3, $4, 0, $5)`;
const EREIGNISSE_NICHT_LESBAR = "ALTER TABLE usage_event RENAME TO usage_event_weg";
const FREMDER_KUNDE = "t_restminuten_fremd";
const FREMDEN_ANLEGEN = "INSERT INTO tenant (id, status) VALUES ($1, 'active')";
const BELIEBIGES_EREIGNIS_ANLEGEN = `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at, stripe_meter_sent)
  VALUES ($1, $2, NULL, $3, $4, 0, $5, $6)`;

function macheLaeufer(runner) {
  const zustand = { halt: null };
  const laeufer = {
    withClient: (arbeit) => {
      const halt = zustand.halt;
      zustand.halt = null;
      if (!halt) return runner.withClient(arbeit);
      halt.erreicht();
      return halt.frei.then(() => runner.withClient(arbeit));
    },
  };
  function halteNaechsteVerbindung() {
    const halt = {};
    halt.erreichtVersprechen = new Promise((resolve) => {
      halt.erreicht = resolve;
    });
    halt.frei = new Promise((resolve) => {
      halt.freigeben = resolve;
    });
    zustand.halt = halt;
    return halt;
  }
  return { laeufer, halteNaechsteVerbindung };
}

async function oeffneSpeicher(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function inMandant(db, { sql, werte }) {
  await db.query(MANDANT_SETZEN, [KUNDE]);
  return db.query(sql, werte);
}

async function sprachminutenGebucht(db, { id, menge, occurredAt = IN_DER_PERIODE_ISO }) {
  await inMandant(db, { sql: EREIGNIS_ANLEGEN, werte: [id, KUNDE, USAGE_EVENT_KIND.VOICE_MINUTE, menge, occurredAt] });
}

async function kundeMitAbo(runner, db) {
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  await accounts.upsertOnFirstLogin({ sub: ANMELDUNG, email: "kunde@restminuten.invalid" });
  await accounts.setStatus(KUNDE, "active");
  await inMandant(db, { sql: ABO_SETZEN, werte: [KUNDE, periodenbeginnSekunden] });
  const { id: sitzung } = await sessions.create({ sub: ANMELDUNG, tenantId: KUNDE, ttlSeconds: SITZUNG_SEKUNDEN });
  return { accounts, sessions, cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sitzung, SITZUNGS_GEHEIMNIS))}` };
}

async function zweiInstanzen({ gebuchtInPeriode = 0, gebuchtDavor = 0 } = {}) {
  const { db, runner } = await makePgTestStore();
  const anmeldung = await kundeMitAbo(runner, db);
  if (gebuchtInPeriode) await sprachminutenGebucht(db, { id: "ue_restminuten_periode", menge: gebuchtInPeriode });
  if (gebuchtDavor)
    await sprachminutenGebucht(db, {
      id: "ue_restminuten_davor",
      menge: gebuchtDavor,
      occurredAt: VOR_DER_PERIODE_ISO,
    });
  const a = macheLaeufer(runner);
  const storeA = await oeffneSpeicher(a.laeufer);
  const storeB = await oeffneSpeicher(runner);
  return { db, runner, a: { ...a, store: storeA }, storeB, anmeldung };
}

async function bBucht(storeB, menge, kennung) {
  await storeB.recordUsageEventBestaetigt({
    id: `ue_restminuten_b_${kennung}`,
    tenantId: KUNDE,
    callId: null,
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: menge,
    costCents: 0,
    occurredAt: B_BUCHT_ISO,
  });
}

const restminutenVon = (store) =>
  liesRestminuten({ store, minutenJeTarif: KONTINGENT_JE_TARIF, tenantId: KUNDE, jetztMs: JETZT_MS });

const restsekundenVon = (store) =>
  liesRestsekunden({ store, minutenJeTarif: KONTINGENT_JE_TARIF, tenantId: KUNDE, jetztMs: JETZT_MS });

async function speichernHaengt(t, instanz) {
  const halt = instanz.halteNaechsteVerbindung();
  const gespeichert = instanz.store.setKycLevel(KUNDE, "card");
  await halt.erreichtVersprechen;
  t.after(async () => {
    halt.freigeben();
    await Promise.allSettled([gespeichert]);
  });
  return halt;
}

function vorDerFreigabe(t, lesen, was) {
  return new Promise((resolve, reject) => {
    const abbruch = () => reject(new Error(`${was}: kein Ergebnis, solange das Speichern haengt`));
    if (t.signal.aborted) return abbruch();
    t.signal.addEventListener("abort", abbruch, { once: true });
    Promise.resolve(lesen)
      .then(resolve, reject)
      .finally(() => t.signal.removeEventListener("abort", abbruch));
  });
}

test("Haengt das Speichern, liefert liesRestminuten (Lesung fuer Minuten-Tor und eingehenden Anruf) trotzdem 20 Restminuten aus der Datenbank", GRENZE, async (t) => {
  const { a } = await zweiInstanzen({ gebuchtInPeriode: 10 });
  await speichernHaengt(t, a);

  const rest = await vorDerFreigabe(t, restminutenVon(a.store), "Restminuten fuer Tor und eingehenden Anruf");

  assert.equal(rest, KONTINGENT - 10, "30 Minuten Kontingent, 10 gebucht: 20 Restminuten, der Anruf wird zugelassen bzw. angenommen");
});

test("Haengt das Speichern, liefert liesRestsekunden (Lesung der Minuten-Wache) trotzdem 1200 Restsekunden aus der Datenbank", GRENZE, async (t) => {
  const { a } = await zweiInstanzen({ gebuchtInPeriode: 10 });
  await speichernHaengt(t, a);

  const sekunden = await vorDerFreigabe(t, restsekundenVon(a.store), "Restsekunden der Minuten-Wache");

  assert.equal(sekunden, (KONTINGENT - 10) * SEKUNDEN_JE_MINUTE, "20 Restminuten sind 1200 Restsekunden, der Anruf laeuft weiter");
});

const PREISE = kontingentAus({ MINUTEN_STARTER: "20,25,30", STRIPE_STARTER_PRICE_ID: "price_starter_neu,price_starter_mittel,price_starter_alt" });

test("22 Minuten gebucht: ein Starter-Kunde behält das Kontingent seines Preises, auf dem neuen Preis mit 20 Minuten bleiben 0, auf dem vorigen mit 25 bleiben 3, auf dem ältesten mit 30 bleiben 8, und die Sperre im laufenden Gespräch rechnet genauso", GRENZE, async () => {
  const { storeB } = await zweiInstanzen({ gebuchtInPeriode: 22 });
  const restAuf = async (preisKennung) => {
    await storeB.setTenantSubscription(KUNDE, { preisKennung });
    const auftrag = { store: storeB, minutenJeTarif: PREISE, tenantId: KUNDE, jetztMs: JETZT_MS };
    return { minuten: await liesRestminuten(auftrag), sekunden: await liesRestsekunden(auftrag) };
  };

  assert.deepEqual(await restAuf("price_starter_neu"), { minuten: 0, sekunden: 0 });
  assert.deepEqual(await restAuf("price_starter_mittel"), { minuten: 3, sekunden: 180 });
  assert.deepEqual(await restAuf("price_starter_alt"), { minuten: 8, sekunden: 480 });
});

const MONATSBELEG_ANLEGEN = `INSERT INTO usage_event (id, tenant_id, call_id, number_id, kind, quantity, cost_cents, occurred_at)
  VALUES ($1, $2, NULL, $3, $4, 1, 92, $5)`;

test("Haengt das Speichern, liefert gebuchteNummernmonate die Monatsbelege des Kunden aus der Datenbank", GRENZE, async (t) => {
  const { db, a } = await zweiInstanzen();
  await inMandant(db, { sql: MONATSBELEG_ANLEGEN, werte: ["ue_numbermonth_num_rest_2026-01", KUNDE, "num_rest", USAGE_EVENT_KIND.NUMBER_MONTH, IN_DER_PERIODE_ISO] });
  await speichernHaengt(t, a);

  const belege = await vorDerFreigabe(t, a.store.gebuchteNummernmonate(KUNDE, "2026-01"), "gebuchteNummernmonate");

  assert.deepEqual(belege, [{ numberId: "num_rest", occurredAt: IN_DER_PERIODE_ISO }]);
});

const ANRUF_ABGEHOBEN_ISO = "2026-01-03T11:00:00.000Z";
const ANRUF_BEENDET_ISO = "2026-01-03T11:10:00.000Z";

test("Haengt das Speichern, ist eine Sprachminute aus dem Rueckfallweg der Abrechnung sofort gebucht und das Minuten-Tor lehnt bei 25 + 10 von 30 Minuten ab", GRENZE, async (t) => {
  const { a } = await zweiInstanzen({ gebuchtInPeriode: KONTINGENT - 5 });
  await speichernHaengt(t, a);
  const anruf = { id: "call_restminuten_rueckfall", tenantId: KUNDE, answeredAt: ANRUF_ABGEHOBEN_ISO, endedAt: ANRUF_BEENDET_ISO, minutenfaktor: 1 };

  await vorDerFreigabe(t, makeMetering({ store: a.store }).recordVoiceMinuteMeter(anruf), "Buchung der 10 Sprachminuten ohne ue_voice-Zeile");

  assert.equal(
    await vorDerFreigabe(t, a.store.gebuchteSprachminuten(KUNDE, PERIODENBEGINN_ISO), "gebuchteSprachminuten"),
    KONTINGENT + 5,
    "25 gebuchte und 10 nachgebuchte Minuten stehen in der Datenbank, waehrend das Speichern noch haengt",
  );
  assert.equal(
    await vorDerFreigabe(t, restminutenVon(a.store), "Restminuten fuer das Minuten-Tor"),
    0,
    "35 von 30 Minuten gebucht: das Tor lehnt ab (402 minutes), es liest nicht die 25 Minuten von vor der Buchung",
  );
});

const BEENDETER_ANRUF_ANLEGEN = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, ended_at, billed_at)
  VALUES ($1, $2, $3, 'outbound', 'completed', $4, $4, $5, $6)`;

async function beendeterAnruf(db, { id, abgerechnetAt = null }) {
  await inMandant(db, { sql: BEENDETER_ANRUF_ANLEGEN, werte: [id, KUNDE, `token_${id}`, ANRUF_ABGEHOBEN_ISO, ANRUF_BEENDET_ISO, abgerechnetAt] });
}

test("Ein beendeter, nicht abgerechneter Anruf ohne Minutenbuchung zaehlt auf beiden Instanzen; nach dem Schreiben seiner Buchung genau einmal", GRENZE, async () => {
  const { db, a, storeB } = await zweiInstanzen();
  await bBucht(storeB, KONTINGENT - 10, "zwanzig");
  await beendeterAnruf(db, { id: "call_restminuten_offen" });

  assert.equal(await restminutenVon(a.store), 0, "20 gebuchte und 10 geschuldete Minuten: das Tor auf A lehnt ab (402 minutes)");
  assert.equal(await restminutenVon(storeB), 0, "auch B zaehlt den Anruf, dessen Buchung auf A gescheitert ist");
  assert.equal(await restsekundenVon(a.store), 0, "die Minuten-Wache auf A meldet erschoepft");

  await makeMetering({ store: storeB }).recordVoiceMinuteMeter({
    id: "call_restminuten_offen",
    tenantId: KUNDE,
    answeredAt: ANRUF_ABGEHOBEN_ISO,
    endedAt: ANRUF_BEENDET_ISO,
    minutenfaktor: 1,
  });

  assert.equal(await a.store.gebuchteSprachminuten(KUNDE, PERIODENBEGINN_ISO), KONTINGENT, "20 + 10 Minuten, der Anruf zaehlt mit seiner Buchung genau einmal, nicht 40");
  assert.equal(await storeB.gebuchteSprachminuten(KUNDE, PERIODENBEGINN_ISO), KONTINGENT);
});

const TEURER_ANRUF_ANLEGEN = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, ended_at, minutenfaktor)
  VALUES ($1, $2, 'token_teuer', 'outbound', 'completed', $3, $3, $4, 3)`;

test("Ein beendeter Anruf von 3:20 Minuten mit Faktor 3 zaehlt schon vor seiner Buchung mit 12 Minuten: von 30 bleiben 18", GRENZE, async () => {
  const { db, a } = await zweiInstanzen();

  await inMandant(db, { sql: TEURER_ANRUF_ANLEGEN, werte: ["call_restminuten_teuer", KUNDE, ANRUF_ABGEHOBEN_ISO, "2026-01-03T11:03:20.000Z"] });

  assert.equal(await restminutenVon(a.store), 18);
});

test("Ein abgerechneter Anruf ohne Minutenbuchung zaehlt nicht noch einmal", GRENZE, async () => {
  const { db, a, storeB } = await zweiInstanzen();
  await bBucht(storeB, KONTINGENT - 10, "zwanzig");
  await beendeterAnruf(db, { id: "call_restminuten_abgerechnet", abgerechnetAt: ANRUF_BEENDET_ISO });

  assert.equal(await a.store.gebuchteSprachminuten(KUNDE, PERIODENBEGINN_ISO), KONTINGENT - 10);
  assert.equal(await restminutenVon(a.store), 10, "billed_at gesetzt: der Anruf ist erledigt und zaehlt nicht");
});

test("Bucht Instanz B 30 Minuten, hat der Kunde auf Instanz A ohne Neustart 0 Restminuten und 0 Restsekunden; bei 29 bleibt 1 Restminute", GRENZE, async () => {
  const { a, storeB } = await zweiInstanzen();
  await bBucht(storeB, KONTINGENT - 1, "29");
  assert.equal(await restminutenVon(a.store), 1, "29 von 30 Minuten gebucht: das Tor auf A laesst zu");
  assert.ok((await restsekundenVon(a.store)) > 0, "29 von 30 Minuten gebucht: die Wache auf A beendet nicht");

  await bBucht(storeB, 1, "30");

  assert.equal(await restminutenVon(a.store), 0, "30 von 30 Minuten gebucht: das Tor auf A lehnt ab (402 minutes)");
  assert.equal(await restsekundenVon(a.store), 0, "30 von 30 Minuten gebucht: die Wache auf A meldet erschoepft");
});

test("Scheitert das Lesen der gebuchten Minuten in der Datenbank, gelten 0 Restminuten und 0 Restsekunden, nie mehr", GRENZE, async () => {
  const { a, db } = await zweiInstanzen({ gebuchtInPeriode: 10 });
  await db.exec(EREIGNISSE_NICHT_LESBAR);

  assert.equal(await restminutenVon(a.store), 0, "Lesefehler: das Tor lehnt ab, der eingehende Anruf wird abgewiesen");
  assert.equal(await restsekundenVon(a.store), 0, "Lesefehler: die Wache meldet erschoepft");
});

async function ereignisAnlegen(db, { id, tenantId = KUNDE, kind = USAGE_EVENT_KIND.VOICE_MINUTE, menge, occurredAt, gemeldet = false }) {
  await db.query(MANDANT_SETZEN, [tenantId]);
  await db.query(BELIEBIGES_EREIGNIS_ANLEGEN, [id, tenantId, kind, menge, occurredAt, gemeldet]);
}

test("gebuchteSprachminuten zaehlt nur Sprachminuten des Kunden ab Periodenbeginn, auch schon an Stripe gemeldete", GRENZE, async () => {
  const { db, a } = await zweiInstanzen();
  await db.query(MANDANT_SETZEN, [FREMDER_KUNDE]);
  await db.query(FREMDEN_ANLEGEN, [FREMDER_KUNDE]);
  await ereignisAnlegen(db, { id: "ue_grenze_davor", menge: 50, occurredAt: "2025-12-31T23:59:59.000Z" });
  await ereignisAnlegen(db, { id: "ue_grenze_genau", menge: 7, occurredAt: PERIODENBEGINN_ISO });
  await ereignisAnlegen(db, { id: "ue_gemeldet", menge: 5, occurredAt: IN_DER_PERIODE_ISO, gemeldet: true });
  await ereignisAnlegen(db, { id: "ue_fremd", tenantId: FREMDER_KUNDE, menge: 40, occurredAt: IN_DER_PERIODE_ISO });
  await ereignisAnlegen(db, { id: "ue_ki", kind: USAGE_EVENT_KIND.AI_TOKEN, menge: 100, occurredAt: IN_DER_PERIODE_ISO });
  await ereignisAnlegen(db, { id: "ue_sms", kind: USAGE_EVENT_KIND.SMS, menge: 7, occurredAt: IN_DER_PERIODE_ISO });
  await ereignisAnlegen(db, { id: "ue_miete", kind: USAGE_EVENT_KIND.NUMBER_MONTH, menge: 1, occurredAt: IN_DER_PERIODE_ISO });

  const gebucht = await a.store.gebuchteSprachminuten(KUNDE, PERIODENBEGINN_ISO);

  assert.equal(gebucht, 12, "7 genau ab Periodenbeginn und 5 gemeldete; nicht die Sekunde davor, nicht der fremde Kunde, keine andere Art");
  assert.equal(await restminutenVon(a.store), KONTINGENT - 12);
});

async function anzeigeServer(t, { store, anmeldung }) {
  const config = withConfigNamespaces({ paymentEnabled: true, publicUrl: "https://restminuten.invalid", minutenJeTarif: KONTINGENT_JE_TARIF });
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw: webAuth({ secret: SITZUNGS_GEHEIMNIS, sessions: anmeldung.sessions, accounts: anmeldung.accounts }),
      webAuthPendingMw: webAuthAllowPending({ secret: SITZUNGS_GEHEIMNIS, sessions: anmeldung.sessions, accounts: anmeldung.accounts }),
      audit: () => {},
      config,
      billing: {},
      accounts: anmeldung.accounts,
      provision: async () => {},
    }),
  );
  const tenant = { requestTenant: () => KUNDE, requireTenant: () => KUNDE, tenantOwnsCall: () => true };
  app.use(makeReadRoutes({ store, config, audit: () => {}, tenant }));
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function anzeigeAuf(basis, cookie) {
  const selbst = await request("GET", `${basis}/api/self-service/state`, { cookie });
  assert.equal(selbst.status, HTTP_OK, selbst.body);
  const zustand = await abrufMitFrist(`${basis}/api/state`);
  assert.equal(zustand.status, HTTP_OK);
  return { quota: JSON.parse(selbst.body).quota, prozent: (await zustand.json()).usage.planUsagePercent };
}

test("Bucht Instanz B 5 Minuten, zeigen Selbstbedienung und /api/state auf Instanz A ohne Neustart 17 gebuchte und 13 Restminuten", GRENZE, async (t) => {
  const { a, storeB, anmeldung } = await zweiInstanzen({ gebuchtInPeriode: 12, gebuchtDavor: 5 });
  const basis = await anzeigeServer(t, { store: a.store, anmeldung });
  const vorher = await anzeigeAuf(basis, anmeldung.cookie);
  assert.deepEqual(vorher.quota, { includedMinutes: KONTINGENT, usedMinutes: 12, remainingMinutes: 18, exhausted: false }, "die 5 Minuten vor der Periode zaehlen nicht");
  assert.equal(vorher.prozent, 40, "12 von 30 Minuten sind 40 %");

  await bBucht(storeB, 5, "anzeige");
  const { quota, prozent } = await anzeigeAuf(basis, anmeldung.cookie);

  assert.deepEqual(quota, { includedMinutes: KONTINGENT, usedMinutes: 17, remainingMinutes: 13, exhausted: false }, "A zeigt die Buchung von B");
  assert.equal(prozent, 56, "17 von 30 Minuten sind 56 %");
});

const HTTP_SERVERFEHLER = 500;
const ANZEIGE_WEGE = ["/api/self-service/state", "/api/state", "/api/self-service/billing/status"];

test("Scheitert das Lesen der gebuchten Minuten, antworten Selbstbedienung, /api/state und Abo-Status mit einem Fehler statt mit erfundenen Minutenwerten", GRENZE, async (t) => {
  const { a, db, anmeldung } = await zweiInstanzen({ gebuchtInPeriode: 12 });
  const basis = await anzeigeServer(t, { store: a.store, anmeldung });
  for (const weg of ANZEIGE_WEGE) {
    const antwort = await request("GET", `${basis}${weg}`, { cookie: anmeldung.cookie });
    assert.equal(antwort.status, HTTP_OK, `Vorbedingung: ${weg} antwortet ohne Stoerung`);
  }
  await db.exec(EREIGNISSE_NICHT_LESBAR);

  for (const weg of ANZEIGE_WEGE) {
    const antwort = await request("GET", `${basis}${weg}`, { cookie: anmeldung.cookie });
    assert.equal(antwort.status, HTTP_SERVERFEHLER, `${weg}: der Lesefehler wird weitergereicht, die Anfrage haengt nicht und zeigt keine Minuten`);
  }
});

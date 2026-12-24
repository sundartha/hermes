import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { bisDatenbankRuhig, makePgStore, makePgTestStore } from "../pg-helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { config } from "../../src/config.ts";
import { MICRO_CENTS_PER_CENT, USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { jetztDatum } from "../../src/utils/zeitquelle.ts";

const ZEITGRENZE_MS = 20_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const KUNDE = "t_verbrauch_direkt";
const HTTP_OK = 200;
const VIELE_KUNDEN = 20;
const VIELE_ALTE_EREIGNISSE = 200;
const VOR_DER_PERIODE_ISO = "2025-12-20T10:00:00.000Z";
const SCHREIBEN_IN_VERBRAUCH = /^\s*INSERT\s+INTO\s+usage\b/i;
const BUCHUNG_VERLOREN = "[nutzung] buchung verloren";

const MODELL = "test-modell-ein-dollar";
const KI_PREISE = Object.freeze({
  modelPricesUsd: Object.freeze({
    [MODELL]: { inPerMTok: 1, cacheWritePerMTok: 1, cacheReadPerMTok: 1, outPerMTok: 1 },
  }),
  usdToEur: 1,
});
const MIKRO_JE_TOKEN = 100;
const mikroCentsFuer = (eingabeTokens) => eingabeTokens * MIKRO_JE_TOKEN;
const turn = (eingabeTokens) => ({
  inputUncachedTokens: eingabeTokens,
  inputCacheWriteTokens: 0,
  inputCacheReadTokens: 0,
  outputTokens: 0,
  model: MODELL,
});

const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const KUNDE_ANLEGEN = "INSERT INTO tenant (id, status) VALUES ($1, 'active')";
const KUNDEN_ANLEGEN = `INSERT INTO tenant (id, status)
  SELECT 't_verbrauch_weitere_' || g, 'active' FROM generate_series(1, $1::int) AS g`;
const ALTE_EREIGNISSE_ANLEGEN = `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at)
  SELECT 'ue_alt_' || g, $1, NULL, $2, 1, 0, $3 FROM generate_series(1, $4::int) AS g`;
const BESTAND_ANLEGEN = `INSERT INTO usage (tenant_id, input_tokens, cost_eur, calls, spend_month_key, spend_month_cost_cents)
  VALUES ($1, $2, $3, $4, $5, $6)`;
const ZEILEN_SQL = `SELECT tenant_id, input_tokens::int AS input_tokens, output_tokens::int AS output_tokens, calls::int AS calls,
  cost_eur::text AS cost_eur, cost_micro_cents_rem::int AS cost_micro_cents_rem,
  spend_month_key, spend_month_cost_cents::int AS spend_month_cost_cents
  FROM usage WHERE tenant_id = $1`;
const TTS_ZEILE_SQL = "SELECT characters::int AS characters, kostenstelle_zeichen::int AS kostenstelle FROM platform_tts_usage";

function protokollierenderLaeufer(runner, { stoerung = null } = {}) {
  const protokoll = [];
  const erledigt = [];
  const zustand = { halt: null };
  const mitProtokoll = (client) => ({
    ...client,
    query: async (text, werte) => {
      protokoll.push(text);
      if (stoerung?.test(text)) throw new Error("verbrauch abgelehnt");
      const ergebnis = await client.query(text, werte);
      erledigt.push(text);
      return ergebnis;
    },
  });
  const laeufer = {
    withClient: (arbeit) => {
      const halt = zustand.halt;
      zustand.halt = null;
      if (!halt) return runner.withClient((client) => arbeit(mitProtokoll(client)));
      halt.erreicht();
      return halt.frei.then(() => runner.withClient((client) => arbeit(mitProtokoll(client))));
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
  return { laeufer, protokoll, erledigt, halteNaechsteVerbindung };
}

async function oeffneSpeicher(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function zweiInstanzen({ bestand = null, stoerung = null } = {}) {
  const { db, runner } = await makePgTestStore();
  await db.query(MANDANT_SETZEN, [KUNDE]);
  await db.query(KUNDE_ANLEGEN, [KUNDE]);
  if (bestand) await db.query(BESTAND_ANLEGEN, [KUNDE, ...bestand]);
  const a = protokollierenderLaeufer(runner, { stoerung });
  const storeA = await oeffneSpeicher(a.laeufer);
  const storeB = await oeffneSpeicher(runner);
  return { db, runner, a: { ...a, store: storeA }, storeB };
}

async function zeilen(db) {
  await db.query(MANDANT_SETZEN, [KUNDE]);
  return (await db.query(ZEILEN_SQL, [KUNDE])).rows;
}

async function zeile(db) {
  const alle = await zeilen(db);
  assert.equal(alle.length, 1, "genau eine Verbrauchszeile je Kunde");
  return alle[0];
}

const gesamtMikro = (cents, rest) => cents * MICRO_CENTS_PER_CENT + rest;
const aktuellerMonat = () => jetztDatum().toISOString().slice(0, "YYYY-MM".length);

async function speichernHaengt(t, instanz) {
  const halt = instanz.halteNaechsteVerbindung();
  const gespeichert = instanz.store.save();
  await halt.erreichtVersprechen;
  t.after(async () => {
    halt.freigeben();
    await gespeichert;
  });
}

function vorDerFreigabe(t, arbeit, was) {
  return new Promise((resolve, reject) => {
    const abbruch = () => reject(new Error(`${was}: nicht fertig, solange das Speichern haengt`));
    if (t.signal.aborted) return abbruch();
    t.signal.addEventListener("abort", abbruch, { once: true });
    Promise.resolve(arbeit)
      .then(resolve, reject)
      .finally(() => t.signal.removeEventListener("abort", abbruch));
  });
}

test("Zwei Instanzen buchen gleichzeitig KI-Turns und Suchgebuehren fuer denselben Kunden: beide sehen ohne Neustart die volle Summe, nichts geht verloren", GRENZE, async () => {
  const { db, a, storeB } = await zweiInstanzen();
  const buchungen = [];
  for (const store of [a.store, storeB]) {
    for (let i = 0; i < 3; i += 1) buchungen.push(store.trackUsage(KUNDE, turn(1_000), KI_PREISE));
    for (let i = 0; i < 2; i += 1) buchungen.push(store.addResearchFeeCostCents(KUNDE, 5));
  }
  await Promise.all(buchungen);

  const erwartetMikro = 6 * mikroCentsFuer(1_000) + 4 * 5 * MICRO_CENTS_PER_CENT;
  const gespeichert = await zeile(db);
  assert.equal(gespeichert.input_tokens, 6_000, "sechs Turns zu je 1 000 Eingabe-Tokens in der Tabelle");
  assert.equal(
    gesamtMikro(Math.round(Number(gespeichert.cost_eur) * 100), gespeichert.cost_micro_cents_rem),
    erwartetMikro,
    "Kosten in der Tabelle (Cent plus Mikro-Cent-Rest) sind genau die Summe der zehn Einzelbetraege",
  );
  for (const [name, store] of [["A", a.store], ["B", storeB]]) {
    const nutzung = await store.usageOf(KUNDE);
    assert.equal(nutzung.inputTokens, 6_000, `${name} sieht die Turns beider Instanzen`);
    assert.equal(nutzung.costCents, Math.floor(erwartetMikro / MICRO_CENTS_PER_CENT), `${name} sieht die Kosten beider Instanzen`);
  }
});

test("KI-Turns unter 1 Cent: zusammen 2,5 Cent buchen 2 Cent, der halbe Cent Rest zaehlt beim naechsten Turn mit", GRENZE, async () => {
  const { db, a } = await zweiInstanzen();

  for (let i = 0; i < 5; i += 1) await a.store.trackUsage(KUNDE, turn(5_000), KI_PREISE);

  const nachFuenf = await zeile(db);
  assert.equal(nachFuenf.cost_eur, "0.02", "2,5 Cent ergeben 2 volle Cent");
  assert.equal(nachFuenf.cost_micro_cents_rem, MICRO_CENTS_PER_CENT / 2, "der halbe Cent bleibt als Rest in der Datenbank");
  assert.equal((await a.store.usageOf(KUNDE)).costCents, 2);

  await a.store.trackUsage(KUNDE, turn(5_000), KI_PREISE);

  const nachSechs = await zeile(db);
  assert.equal(nachSechs.cost_eur, "0.03", "mit dem Rest ergibt der sechste halbe Cent einen weiteren vollen Cent");
  assert.equal(nachSechs.cost_micro_cents_rem, 0);
});

test("Mikro-Cent-Rest ueber zwei Instanzen: A bucht 0,6 Cent, danach B 0,6 Cent, die Kosten steigen um 1 Cent", GRENZE, async () => {
  const { db, a, storeB } = await zweiInstanzen();

  await a.store.trackUsage(KUNDE, turn(6_000), KI_PREISE);
  await storeB.trackUsage(KUNDE, turn(6_000), KI_PREISE);

  const gespeichert = await zeile(db);
  assert.equal(gespeichert.cost_eur, "0.01", "der Rest von A und der Betrag von B ergeben zusammen einen Cent");
  assert.equal(gespeichert.cost_micro_cents_rem, 2 * mikroCentsFuer(6_000) - MICRO_CENTS_PER_CENT);
  assert.equal((await a.store.usageOf(KUNDE)).costCents, 1, "A sieht den Cent ohne Neustart");
  assert.equal((await storeB.usageOf(KUNDE)).costCents, 1);
});

test("Monatsachse: ein gespeicherter alter Monat beginnt mit der Buchung neu, der laufende Monat zaehlt weiter, die Lebenszeitkosten steigen immer", GRENZE, async () => {
  const { db, a, storeB } = await zweiInstanzen({ bestand: [0, "5.00", 0, "2020-01", 500] });
  const monat = aktuellerMonat();

  await a.store.addResearchFeeCostCents(KUNDE, 7);

  const nachWechsel = await zeile(db);
  assert.equal(nachWechsel.spend_month_key, monat, "der alte Monat wird durch den laufenden ersetzt");
  assert.equal(nachWechsel.spend_month_cost_cents, 7, "der Monatszaehler beginnt mit dem Zuwachs");
  assert.equal(nachWechsel.cost_eur, "5.07", "die Lebenszeitkosten zaehlen den Zuwachs dazu");

  await storeB.addResearchFeeCostCents(KUNDE, 3);

  const imMonat = await zeile(db);
  assert.equal(imMonat.spend_month_key, monat);
  assert.equal(imMonat.spend_month_cost_cents, 10, "im selben Monat steigt der Monatszaehler");
  const sichtA = await a.store.usageOf(KUNDE);
  assert.equal(sichtA.spendMonthKey, monat, "A sieht den Monat ohne Neustart");
  assert.equal(sichtA.spendMonthCostCents, 10, "A sieht die Buchung von B im Monatszaehler");
  assert.equal(sichtA.costCents, 510);
});

test("Monatsachse: ein gespeicherter spaeterer Monat bleibt stehen und zaehlt den Zuwachs", GRENZE, async () => {
  const { db, storeB } = await zweiInstanzen({ bestand: [0, "1.00", 0, "2999-12", 100] });

  await storeB.addResearchFeeCostCents(KUNDE, 4);

  const gespeichert = await zeile(db);
  assert.equal(gespeichert.spend_month_key, "2999-12", "der Monatsschluessel geht nie zurueck");
  assert.equal(gespeichert.spend_month_cost_cents, 104);
  assert.equal(gespeichert.cost_eur, "1.04");
});

test("Haengt das Speichern, sind KI-Turn, Suchgebuehr und Lesen des Verbrauchs trotzdem fertig und in der Datenbank", GRENZE, async (t) => {
  const { db, a, storeB } = await zweiInstanzen();
  await speichernHaengt(t, a);

  await vorDerFreigabe(t, a.store.trackUsage(KUNDE, turn(2_000), KI_PREISE), "trackUsage");
  await vorDerFreigabe(t, a.store.addResearchFeeCostCents(KUNDE, 5), "addResearchFeeCostCents");

  const gespeichert = await zeile(db);
  assert.equal(gespeichert.input_tokens, 2_000, "der KI-Turn steht in der Datenbank");
  assert.equal(gespeichert.cost_eur, "0.05", "die Suchgebuehr steht in der Datenbank");
  assert.equal((await storeB.usageOf(KUNDE)).inputTokens, 2_000, "B sieht die Buchung von A");

  await storeB.trackUsage(KUNDE, turn(3_000), KI_PREISE);
  const sichtA = await vorDerFreigabe(t, a.store.usageOf(KUNDE), "usageOf");
  assert.equal(sichtA.inputTokens, 5_000, "A liest frisch aus der Datenbank, auch die Buchung von B");
});

test("Haengt das Speichern, zaehlen Plattform-Zeichen der Sprachausgabe trotzdem, und die Kostenstelle zaehlt dieselbe Zahl", GRENZE, async (t) => {
  const vorher = { ...config.billing };
  t.after(() => Object.assign(config.billing, vorher));
  config.billing.ttsCharacterQuota = 1_000;
  config.billing.ttsCharacterQuotaWarnPercent = 75;
  config.billing.ttsQuotaCycleAnchorDay = 1;
  const { db, a } = await zweiInstanzen();
  await speichernHaengt(t, a);

  await vorDerFreigabe(t, a.store.recordTtsCharacters(238, jetztDatum().toISOString()), "recordTtsCharacters");

  assert.deepEqual((await db.query(TTS_ZEILE_SQL)).rows, [{ characters: 238, kostenstelle: 238 }]);
});

async function anzeigeServer(t, store) {
  const app = express();
  const tenant = { requestTenant: () => KUNDE, requireTenant: () => KUNDE, tenantOwnsCall: () => true };
  app.use(makeReadRoutes({ store, config: withConfigNamespaces({}), audit: () => {}, tenant }));
  const server = await new Promise((resolve) => {
    const offen = app.listen(0, "127.0.0.1", () => resolve(offen));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function verbrauchInZustand(basis) {
  const antwort = await abrufMitFrist(`${basis}/api/state`);
  assert.equal(antwort.status, HTTP_OK);
  const { usage } = await antwort.json();
  return { inputTokens: usage.inputTokens, calls: usage.calls };
}

test("/api/state zeigt den Bestand wie heute und auf Instanz A ohne Neustart den Verbrauch, den Instanz B gebucht hat", GRENZE, async (t) => {
  const { a, storeB } = await zweiInstanzen({ bestand: [650_000, "0.60", 4, null, 0] });
  const basis = await anzeigeServer(t, a.store);

  assert.deepEqual(await verbrauchInZustand(basis), { inputTokens: 650_000, calls: 4 }, "fester Bestand wie heute");

  await storeB.trackUsage(KUNDE, turn(1_000), KI_PREISE);

  assert.deepEqual(await verbrauchInZustand(basis), { inputTokens: 651_000, calls: 4 }, "A zeigt die Buchung von B");
});

async function abfragenFuerTurn(instanz) {
  const vorher = instanz.protokoll.length;
  await instanz.store.trackUsage(KUNDE, turn(1_000), KI_PREISE);
  return instanz.protokoll.length - vorher;
}

test("Ein KI-Turn ueber trackUsage braucht mit 1 und 20 Kunden und mit 0 und 200 alten Ereignissen gleich viele Abfragen", GRENZE, async () => {
  const { db, a } = await zweiInstanzen();
  const kleinerBestand = await abfragenFuerTurn(a);

  await db.query(KUNDEN_ANLEGEN, [VIELE_KUNDEN - 1]);
  await a.store.init();
  const vieleKunden = await abfragenFuerTurn(a);
  await db.query(MANDANT_SETZEN, [KUNDE]);
  await db.query(ALTE_EREIGNISSE_ANLEGEN, [KUNDE, USAGE_EVENT_KIND.VOICE_MINUTE, VOR_DER_PERIODE_ISO, VIELE_ALTE_EREIGNISSE]);
  await a.store.init();
  const vieleEreignisse = await abfragenFuerTurn(a);

  assert.ok(kleinerBestand > 0, "die Buchung ist fertig, wenn sie in der Datenbank steht");
  assert.equal(vieleKunden, kleinerBestand, "20 statt 1 Kunde: gleich viele Abfragen");
  assert.equal(vieleEreignisse, kleinerBestand, "200 alte Ereignisse: gleich viele Abfragen");
  assert.equal((await zeile(db)).input_tokens, 3_000);
});

const ANRUF_FELDER = Object.freeze({
  direction: "outbound",
  from: "+4930555008325",
  to: "+4915112348325",
  goal: "Termin vereinbaren",
  tenantId: KUNDE,
  provider: "telnyx",
});
const HOECHSTZAHL_JE_KUNDE = 5;
const MAX_DAUER_S = 600;

async function anrufAnlegen(store) {
  const call = store.createCall({ ...ANRUF_FELDER });
  await store.persistCall(call.id);
  return call;
}

async function anrufBeanspruchen(store) {
  const ergebnis = await store.beanspruecheAnruf({
    felder: { ...ANRUF_FELDER },
    tenantId: KUNDE,
    platz: { tenantId: KUNDE, weg: ANRUF_FELDER.provider, hoechstzahlKunde: HOECHSTZAHL_JE_KUNDE, maxDauerS: MAX_DAUER_S },
    wartet: false,
    pruefe: async () => null,
    messung: { stoppeSperre: () => {}, teil: (_name, lauf) => lauf() },
  });
  assert.ok("call" in ergebnis, `der Anspruch gelingt, war: ${JSON.stringify(ergebnis)}`);
  return ergebnis.call;
}

test("Jeder neu angelegte Anruf zaehlt genau einmal in den Anrufen des Kunden, sichtbar auf der anderen Instanz", GRENZE, async () => {
  const { runner, a, storeB } = await zweiInstanzen();
  const vorher = (await storeB.usageOf(KUNDE)).calls;

  await anrufAnlegen(a.store);
  await bisDatenbankRuhig(runner);
  assert.equal((await storeB.usageOf(KUNDE)).calls, vorher + 1, "B sieht den Anruf von A");

  await anrufAnlegen(a.store);
  await bisDatenbankRuhig(runner);
  assert.equal((await storeB.usageOf(KUNDE)).calls, vorher + 2);
  assert.equal((await a.store.usageOf(KUNDE)).calls, vorher + 2);
});

test("Ein ausgehender Anruf ueber den Anspruch zaehlt genau einmal, sobald der Anspruch gelungen ist, und persistCall zaehlt ihn nicht noch einmal", GRENZE, async () => {
  const { runner, a, storeB } = await zweiInstanzen();
  const vorher = (await storeB.usageOf(KUNDE)).calls;

  const call = await anrufBeanspruchen(a.store);
  assert.ok(
    a.erledigt.some((text) => SCHREIBEN_IN_VERBRAUCH.test(text)),
    "die Anrufzahl ist gebucht, wenn der Anspruch zurueckkommt, nicht erst irgendwann danach",
  );
  assert.equal((await storeB.usageOf(KUNDE)).calls, vorher + 1, "B sieht den Anruf, sobald der Anspruch zurueckkommt");

  await a.store.persistCall(call.id);
  await bisDatenbankRuhig(runner);
  assert.equal((await storeB.usageOf(KUNDE)).calls, vorher + 1, "persistCall nach dem Anspruch zaehlt nicht doppelt");
  assert.equal((await a.store.usageOf(KUNDE)).calls, vorher + 1);
});

test("Ein wiederholtes persistCall derselben Anrufkennung zaehlt den Anruf nicht noch einmal", GRENZE, async () => {
  const { runner, a, storeB } = await zweiInstanzen();
  const vorher = (await storeB.usageOf(KUNDE)).calls;

  const call = await anrufAnlegen(a.store);
  await a.store.persistCall(call.id);
  await bisDatenbankRuhig(runner);

  assert.equal((await storeB.usageOf(KUNDE)).calls, vorher + 1, "dieselbe Kennung zweimal angelegt ergibt einen Anruf");
});

test("Scheitert das Hochzaehlen der Anrufe im Verbrauch, wird der Anruf trotzdem angelegt und der Verlust protokolliert", GRENZE, async (t) => {
  const meldungen = [];
  t.mock.method(console, "error", (...teile) => meldungen.push(teile.join(" ")));
  const { runner, a, storeB } = await zweiInstanzen({ stoerung: SCHREIBEN_IN_VERBRAUCH });

  const call = await anrufAnlegen(a.store);
  await bisDatenbankRuhig(runner);

  const gelesen = await storeB.leseCall(call.id);
  assert.equal(gelesen?.id, call.id, "die Anrufzeile steht in der Datenbank");
  assert.equal(a.store.anrufHierBewacht(call.id), true, "der Anruf bleibt bewacht, das Anlegen gilt als gelungen");
  assert.ok(
    meldungen.some((meldung) => meldung.includes(BUCHUNG_VERLOREN) && meldung.includes(`mandant=${KUNDE}`)),
    `Protokoll nennt den verlorenen Zaehler mit Kunde, war: ${JSON.stringify(meldungen)}`,
  );
});

test("Scheitert das Hochzaehlen der Anrufe beim Anspruch, gelingt der Anspruch trotzdem, der Anruf ist bewacht und der Verlust protokolliert", GRENZE, async (t) => {
  const meldungen = [];
  t.mock.method(console, "error", (...teile) => meldungen.push(teile.join(" ")));
  const { runner, a, storeB } = await zweiInstanzen({ stoerung: SCHREIBEN_IN_VERBRAUCH });

  const call = await anrufBeanspruchen(a.store);
  await bisDatenbankRuhig(runner);

  assert.equal((await storeB.leseCall(call.id))?.id, call.id, "die Anrufzeile steht in der Datenbank");
  assert.equal(a.store.anrufHierBewacht(call.id), true, "der Anruf ist bewacht und wird gewaehlt");
  assert.ok(
    meldungen.some((meldung) => meldung.includes(BUCHUNG_VERLOREN) && meldung.includes(`mandant=${KUNDE}`)),
    `Protokoll nennt den verlorenen Zaehler mit Kunde, war: ${JSON.stringify(meldungen)}`,
  );
});

test("Ist nach dem Anspruch keine Verbindung fuer den Anrufzaehler zu bekommen, gelingt der Anspruch trotzdem und der Verlust ist protokolliert", GRENZE, async (t) => {
  const meldungen = [];
  t.mock.method(console, "error", (...teile) => meldungen.push(teile.join(" ")));
  const { runner, storeB } = await zweiInstanzen();
  const lage = { festgeschrieben: false };
  const store = await oeffneSpeicher({
    withClient: (arbeit) => {
      if (lage.festgeschrieben) return Promise.reject(new Error("Leitung weg"));
      return runner.withClient((client) =>
        arbeit({
          ...client,
          query: async (text, werte) => {
            const ergebnis = await client.query(text, werte);
            if (/^\s*COMMIT\b/i.test(text)) lage.festgeschrieben = true;
            return ergebnis;
          },
        }),
      );
    },
  });

  const call = await anrufBeanspruchen(store);
  lage.festgeschrieben = false;
  await bisDatenbankRuhig(runner);

  assert.equal((await storeB.leseCall(call.id))?.id, call.id, "die Anrufzeile steht in der Datenbank");
  assert.equal(store.anrufHierBewacht(call.id), true, "der Anruf ist bewacht und wird gewaehlt");
  assert.ok(
    meldungen.some((meldung) => meldung.includes(BUCHUNG_VERLOREN) && meldung.includes(`mandant=${KUNDE}`) && meldung.includes("Leitung weg")),
    `Protokoll nennt den verlorenen Zaehler mit Kunde, war: ${JSON.stringify(meldungen)}`,
  );
});

test("Ein neu angelegter Anruf laesst den Monatsverbrauch des Kunden stehen und zaehlt nur die Anrufe hoch", GRENZE, async () => {
  const monat = aktuellerMonat();
  const { runner, a, storeB } = await zweiInstanzen({ bestand: [0, "0.40", 3, monat, 40] });

  await anrufAnlegen(a.store);
  await bisDatenbankRuhig(runner);

  const nutzung = await storeB.usageOf(KUNDE);
  assert.equal(nutzung.calls, 4, "der Anruf zaehlt");
  assert.equal(nutzung.spendMonthKey, monat, "der laufende Monat bleibt der Monat des Verbrauchs");
  assert.equal(nutzung.spendMonthCostCents, 40, "der Monatsverbrauch bleibt bei 40 Cent, die Monatsgrenze greift weiter");
  assert.equal(nutzung.costCents, 40);
});

test("Ein ausgehender Anruf ueber den Anspruch laesst den Monatsverbrauch des Kunden stehen und zaehlt nur die Anrufe hoch", GRENZE, async () => {
  const monat = aktuellerMonat();
  const { a, storeB } = await zweiInstanzen({ bestand: [0, "0.40", 3, monat, 40] });

  await anrufBeanspruchen(a.store);

  const nutzung = await storeB.usageOf(KUNDE);
  assert.equal(nutzung.calls, 4, "der Anruf zaehlt");
  assert.equal(nutzung.spendMonthKey, monat, "der laufende Monat bleibt der Monat des Verbrauchs");
  assert.equal(nutzung.spendMonthCostCents, 40, "der Monatsverbrauch bleibt bei 40 Cent, die Monatsgrenze greift weiter");
});

test("Der erste Anruf eines Kunden ohne Verbrauch legt keinen Monatsverbrauch an", GRENZE, async () => {
  const { runner, a, storeB } = await zweiInstanzen();

  await anrufAnlegen(a.store);
  await bisDatenbankRuhig(runner);

  const nutzung = await storeB.usageOf(KUNDE);
  assert.equal(nutzung.calls, 1);
  assert.equal(nutzung.spendMonthKey, null, "ohne Kosten gibt es keinen Monat des Verbrauchs");
  assert.equal(nutzung.spendMonthCostCents, 0);
});

test("Ein KI-Turn mit negativen Eingabe-Tokens wird verworfen: Kosten und Tokens des Kunden sinken nicht, der Grund wird gemeldet", GRENZE, async (t) => {
  const meldungen = [];
  t.mock.method(console, "error", (...teile) => meldungen.push(teile.join(" ")));
  const monat = aktuellerMonat();
  const { a, storeB } = await zweiInstanzen({ bestand: [5_000, "0.40", 0, monat, 40] });

  await a.store.trackUsage(KUNDE, turn(-100_000), KI_PREISE);

  const nutzung = await storeB.usageOf(KUNDE);
  assert.equal(nutzung.costCents, 40, "die Kosten bleiben bei 40 Cent, ein kaputter Turn schreibt keine Gutschrift");
  assert.equal(nutzung.inputTokens, 5_000, "die Eingabe-Tokens bleiben unveraendert");
  assert.equal(nutzung.spendMonthCostCents, 40, "der Monatsverbrauch bleibt bei 40 Cent");
  assert.ok(
    meldungen.some((meldung) => meldung.includes("grund=usage_korrupt")),
    `Protokoll nennt den verworfenen Turn, war: ${JSON.stringify(meldungen)}`,
  );
});

test("Beim Herunterfahren wartet drainFlushes, bis die Plattform-Zeichen der Sprachausgabe in der Datenbank stehen", GRENZE, async (t) => {
  const vorher = { ...config.billing };
  t.after(() => Object.assign(config.billing, vorher));
  config.billing.ttsCharacterQuota = 1_000;
  config.billing.ttsCharacterQuotaWarnPercent = 75;
  config.billing.ttsQuotaCycleAnchorDay = 1;
  const { db, a } = await zweiInstanzen();

  const halt = a.halteNaechsteVerbindung();
  const gezaehlt = a.store.recordTtsCharacters(238, jetztDatum().toISOString());
  await halt.erreichtVersprechen;

  let abgearbeitet = false;
  const geleert = a.store.drainFlushes().then(() => {
    abgearbeitet = true;
  });
  for (let runde = 0; runde < 10; runde += 1) await new Promise((weiter) => setImmediate(weiter));
  assert.equal(abgearbeitet, false, "drainFlushes kehrt nicht zurueck, solange die Zeichen noch nicht geschrieben sind");

  halt.freigeben();
  await geleert;
  assert.deepEqual((await db.query(TTS_ZEILE_SQL)).rows, [{ characters: 238, kostenstelle: 238 }]);
  await gezaehlt;
});

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import { stripeBilling } from "../../src/billing/eingang.ts";
import { makePriceDriftWatch, priceDriftBucket } from "../../src/billing/eingang.ts";
import { unpricedPlanSlugs } from "../../src/konfiguration/boot-guard.ts";
import { CATALOG_SLUGS } from "../../src/begriffe/plans.ts";
import { meldeBetreiberNotiz, meldeVollBefund } from "../../src/anrufe/eingang.ts";
import { makeStripeStub } from "../helpers.js";
import { makePgTestStore, starteHermesAufTestdatenbankBisAbbruch } from "../pg-helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { anrufLesungenBeobachten, ausfallSpeicher } from "../gemeinsam/ausfall-speicher.js";
import { EINGANG_URL, fangeVorfaelle } from "../gemeinsam/vorfall-fang.js";

const STARTER_PRICE = "price_starter";
const PLUS_PRICE = "price_plus";
const BUSINESS_PRICE = "price_business";
const ALERT_SENDER = "+15005550006";
const ALERT_SMS_TO = "+15005550007";
const ALERT_MAIL_TO = "ops@example.invalid";
const MINDESTFRIST_MS = 86_400_000;
const ENTPRELLUNG_MS = 21_600_000;
const STUNDE_MS = 3_600_000;
const T0 = Date.parse("2026-09-11T00:00:00.000Z");

const GESUNDE_PREISE = Object.freeze({
  [STARTER_PRICE]: { unitAmountCents: 799, currency: "eur" },
  [PLUS_PRICE]: { unitAmountCents: 1499, currency: "eur" },
  [BUSINESS_PRICE]: { unitAmountCents: 2799, currency: "eur" },
});

function fakeConfig(overrides = {}) {
  return withConfigNamespaces({
    paymentEnabled: true,
    priceDriftMinIntervalMs: MINDESTFRIST_MS,
    priceDriftUnknownEscalateAfter: 3,
    stripeStarterPriceId: STARTER_PRICE,
    stripePlusPriceId: PLUS_PRICE,
    stripeBusinessPriceId: BUSINESS_PRICE,
    platformAlertMailTo: ALERT_MAIL_TO,
    platformAlertSmsTo: ALERT_SMS_TO,
    betterstackAlertUrl: EINGANG_URL,
    outageAlertDebounceMs: ENTPRELLUNG_MS,
    outageAlertRetryMs: 900_000,
    ...overrides,
  });
}

const hilfen = new WeakMap();

async function fakeStore(alerts = [], { db } = {}) {
  const hilfe = await ausfallSpeicher({
    db,
    outageAlerts: alerts,
    zustand: {
      platformNumberUse: [
        { id: "pnu_alarm", e164: ALERT_SENDER, provider: "telnyx", purpose: "alert_sms_sender", releasedAt: null },
      ],
    },
  });
  hilfen.set(hilfe.store, hilfe);
  return hilfe.store;
}

const markenVon = (store) => hilfen.get(store).marken();

async function zurZeit(t, nowMs, lauf) {
  t.mock.timers.enable({ apis: ["Date"], now: nowMs });
  try {
    await lauf();
  } finally {
    t.mock.timers.reset();
  }
}

async function baueWaechter({ t, preise = GESUNDE_PREISE, config: cfg = fakeConfig(), store: gegeben } = {}) {
  const store = gegeben ?? (await fakeStore());
  const protokoll = { audit: [], auditZeilen: [], mails: 0, sms: 0, abrufe: [], vorfaelle: fangeVorfaelle() };
  const lesePreis = async (priceId) => {
    protokoll.abrufe.push(priceId);
    if (typeof preise === "function") return preise(priceId);
    return preise[priceId];
  };
  const deps = {
    store,
    config: cfg,
    audit: (...zeile) => {
      protokoll.audit.push(zeile[0]);
      protokoll.auditZeilen.push(zeile);
    },
    messaging: () => ({
      sendSms: async () => {
        protokoll.sms += 1;
      },
    }),
    mailer: {
      sendMail: async () => {
        protokoll.mails += 1;
      },
    },
    lesePreis,
    meldeBetreiberNotiz,
    meldeVollBefund,
  };
  const watch = makePriceDriftWatch(deps);
  return {
    watch,
    lauf: (nowMs) => zurZeit(t, nowMs, () => watch.runPriceDriftSweep()),
    protokoll,
    store,
    config: cfg,
  };
}

async function offeneMarker(store) {
  const alerts = await markenVon(store);
  return alerts.filter((alert) => alert.closedAt === null).map((alert) => alert.code);
}

const preisAudit = (protokoll) => protokoll.audit.filter((aktion) => aktion.startsWith("price_drift"));

test("GP-P6: P6-0 stimmen alle Preise, bleibt der Alarm aus und der Betreiber findet nach einer Preisänderung die Zeile mit abweichungen=0 unbekannt=0", async () => {
  const zeilen = [];
  const originalLog = console.log;
  console.log = (...args) => zeilen.push(args.join(" "));
  try {
    const { watch, protokoll, store } = await baueWaechter();
    await watch.runBootProbe();
    assert.deepEqual(preisAudit(protokoll), [], "ein gesunder Lauf darf keine price_drift*-Zeile erzeugen");
    assert.deepEqual((await offeneMarker(store)), ["price-drift:lauf"], "nur der Zeitanker bleibt offen");
    assert.equal(protokoll.mails, 0);
    assert.equal(protokoll.sms, 0);
  } finally {
    console.log = originalLog;
  }
  assert.ok(
    zeilen.some((zeile) => zeile.includes("[price-drift] anlass=boot") && zeile.includes("abweichungen=0 unbekannt=0")),
    `die Zeile aus docs/RUNBOOK-STRIPE-LIVE.md fehlt: ${zeilen.join("|")}`,
  );
});

test("GP-P6: P6-1 Stripe bucht 599 statt der angezeigten 799 -> genau EIN Marker, EINE Audit-Zeile, EIN Vorfall, keine Mail, keine SMS", async () => {
  const { watch, protokoll, store } = await baueWaechter({
    preise: { ...GESUNDE_PREISE, [STARTER_PRICE]: { unitAmountCents: 599, currency: "eur" } },
  });
  await watch.runPriceDriftSweep();
  assert.deepEqual(preisAudit(protokoll), ["price_drift"]);
  assert.deepEqual((await offeneMarker(store)).sort(), ["price-drift:lauf", priceDriftBucket("starter")].sort());
  assert.deepEqual(protokoll.vorfaelle.map(({ id, status }) => [id, status]), [[priceDriftBucket("starter"), "alert"]]);
  assert.equal(protokoll.mails, 0);
  assert.equal(protokoll.sms, 0);
});

test("GP-P6: P6-2 unveraenderte Abweichung im naechsten Lauf INNERHALB der Entprellung -> KEIN zweiter Versand, Marker bleibt frisch", async (t) => {
  const { lauf, protokoll, store } = await baueWaechter({
    t,
    config: fakeConfig({ priceDriftMinIntervalMs: STUNDE_MS }),
    preise: { ...GESUNDE_PREISE, [STARTER_PRICE]: { unitAmountCents: 599, currency: "eur" } },
  });
  await lauf(T0);
  await lauf(T0 + STUNDE_MS);
  assert.deepEqual(preisAudit(protokoll), ["price_drift", "price_drift_entprellt"]);
  assert.equal(protokoll.vorfaelle.length, 1, "die Entprellung des geteilten Meldewegs verhindert den zweiten Versand");
  assert.equal(protokoll.sms, 0);
  const marker = (await markenVon(store)).find((alert) => alert.code === priceDriftBucket("starter"));
  assert.notEqual(marker.lastSeenAt, marker.firstSeenAt, "der entprellte Lauf muss den Marker trotzdem frisch halten");
});

const werfendesLesen = () => {
  throw new Error("Stripe retrievePriceAmount fehlgeschlagen (HTTP 401)");
};

test("GP-P6: P6-3 werfendes lesePreis -> kein Wurf nach aussen; Laeufe 1+2 nur Notiz, Lauf 3 GENAU EINE Meldung, Laeufe 4+5 nichts", async (t) => {
  const { lauf, protokoll, store } = await baueWaechter({ t, preise: werfendesLesen });
  const LAEUFE = 5;
  for (let nummer = 0; nummer < LAEUFE; nummer += 1) await lauf(T0 + nummer * MINDESTFRIST_MS);
  assert.deepEqual(preisAudit(protokoll), [
    "price_drift_unknown",
    "price_drift_unknown",
    "price_drift_unknown_escalated",
  ]);
  assert.equal(protokoll.vorfaelle.length, 1, "die Unwissenheit meldet GENAU EINMAL, nicht bei jedem Lauf");
  assert.equal(protokoll.sms, 0);
  assert.deepEqual((await offeneMarker(store)).filter((code) => code.startsWith("price-drift:unbekannt:")), [
    "price-drift:unbekannt:1",
    "price-drift:unbekannt:2",
    "price-drift:unbekannt:3",
  ]);
});

test("GP-P6: P6-3b ein erfolgreicher Lauf zwischen zwei unbekannten setzt den Zaehler zurueck", async (t) => {
  let kaputt = true;
  const { lauf, store, protokoll } = await baueWaechter({
    t,
    preise: (priceId) => {
      if (kaputt) werfendesLesen();
      return GESUNDE_PREISE[priceId];
    },
  });
  await lauf(T0);
  kaputt = false;
  await lauf(T0 + MINDESTFRIST_MS);
  assert.deepEqual(
    (await offeneMarker(store)).filter((code) => code.startsWith("price-drift:unbekannt:")),
    [],
    "ein Lauf mit vollstaendigem Urteil schliesst alle Unwissenheits-Slots",
  );
  kaputt = true;
  await lauf(T0 + MINDESTFRIST_MS + MINDESTFRIST_MS);
  assert.deepEqual(preisAudit(protokoll).slice(-1), ["price_drift_unknown"], "der Zaehler beginnt wieder bei Slot 1");
});

test("GP-P6: P6-3c ein unbekannter Lauf schliesst einen offenen Preis-Befund NICHT (keine falsche Entwarnung)", async (t) => {
  let kaputt = false;
  const { lauf, store } = await baueWaechter({
    t,
    preise: (priceId) => {
      if (kaputt) werfendesLesen();
      if (priceId === STARTER_PRICE) return { unitAmountCents: 599, currency: "eur" };
      return GESUNDE_PREISE[priceId];
    },
  });
  await lauf(T0);
  assert.ok((await offeneMarker(store)).includes(priceDriftBucket("starter")));
  kaputt = true;
  await lauf(T0 + MINDESTFRIST_MS);
  assert.ok(
    (await offeneMarker(store)).includes(priceDriftBucket("starter")),
    "ein Lauf ohne Urteil darf einen bestehenden Befund nicht stillschweigend schliessen",
  );
});

test("GP-P6: P6-4 Katalog-Slug ohne Price-Id -> Boot-Refusal VOR app.listen", async () => {
  const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({
    env: { PAYMENT_ENABLED: "false", STRIPE_BUSINESS_PRICE_ID: "" },
  });
  assert.equal(code, 1, `erwartet exit(1), Ausgabe:\n${output}`);
  assert.match(output, /Katalog-Tarif\(e\) ohne Stripe-Price-Id: business/);
  assert.doesNotMatch(
    output,
    /Hermes Gateway laeuft auf/,
    "das Gate muss VOR app.listen greifen - ein gestarteter Listener waere bereits erreichbar",
  );
});

test("GP-P6: P6-6 Mindestfrist 0 -> lesePreis wird NIE gerufen (Rollback-Hebel)", async () => {
  const aus = await baueWaechter({ config: fakeConfig({ priceDriftMinIntervalMs: 0 }) });
  await aus.watch.runPriceDriftSweep();
  assert.deepEqual(aus.protokoll.abrufe, []);
});

test("GP-P6: P6-6 mit PAYMENT_ENABLED=false laeuft der Waechter trotzdem und liest jeden Katalog-Preis", async () => {
  const ohneSchalter = await baueWaechter({ config: fakeConfig({ paymentEnabled: false }) });
  const stumm = mock.method(console, "log", () => {});
  try {
    await ohneSchalter.watch.runBootProbe();
  } finally {
    stumm.mock.restore();
  }
  assert.deepEqual(
    [...ohneSchalter.protokoll.abrufe].sort(),
    [BUSINESS_PRICE, PLUS_PRICE, STARTER_PRICE].sort(),
    "der Preiswaechter muss auch mit PAYMENT_ENABLED=false jeden Katalog-Preis bei Stripe lesen",
  );
});

const SECRET = "sk_test_gpp6";
const withStripeStub = makeStripeStub(config, SECRET);
const okJson = (body) => ({ ok: true, status: 200, json: async () => body });

test("GP-P6: P6-7 retrievePriceAmount liest GET /v1/prices/<id> und gibt NUR Betrag und Waehrung heraus", async () => {
  let captured;
  const messung = await withStripeStub(
    async (url, opts) => {
      captured = { url, opts };
      return okJson({ id: "price_x", unit_amount: 499, currency: "eur", nickname: "Starter" });
    },
    () => stripeBilling.retrievePriceAmount("price_x"),
  );
  assert.ok(captured.url.endsWith("/v1/prices/price_x"), "rein lesender Pfad");
  assert.equal(captured.opts.method, "GET");
  assert.equal(captured.opts.headers.Authorization, `Bearer ${SECRET}`);
  assert.deepEqual(messung, { unitAmountCents: 499, currency: "eur" });
});

test("GP-P6: P6-8 unpricedPlanSlugs nennt genau die Slugs ohne Price-Id", () => {
  const alle = { starter: STARTER_PRICE, plus: PLUS_PRICE, business: BUSINESS_PRICE };
  assert.deepEqual(unpricedPlanSlugs(CATALOG_SLUGS, (slug) => alle[slug]), []);
  assert.deepEqual(unpricedPlanSlugs(CATALOG_SLUGS, (slug) => (slug === "business" ? "" : alle[slug])), ["business"]);
  assert.deepEqual(unpricedPlanSlugs([], () => null), []);
});

test("Pro hat einen neuen und einen alten Preis: der Wächter fragt nur den neuen ab, der abweichende alte löst keine Meldung aus", async () => {
  const { watch, protokoll } = await baueWaechter({
    config: fakeConfig({ stripeBusinessPriceId: `${BUSINESS_PRICE},price_business_alt` }),
    preise: { ...GESUNDE_PREISE, price_business_alt: { unitAmountCents: 777, currency: "eur" } },
  });
  await watch.runPriceDriftSweep();
  assert.deepEqual(protokoll.abrufe, [STARTER_PRICE, PLUS_PRICE, BUSINESS_PRICE]);
  assert.deepEqual(preisAudit(protokoll), []);
  assert.deepEqual(protokoll.vorfaelle, []);
});

test("GP-P6: Grenze 0 schaltet die Meldung der Unwissenheit ab: sind Preise nicht lesbar, werden alle drei Tarife abgefragt, und kein Alarm geht hinaus", async () => {
  const { watch, protokoll } = await baueWaechter({
    config: fakeConfig({ priceDriftUnknownEscalateAfter: 0 }),
    preise: werfendesLesen,
  });
  await watch.runPriceDriftSweep();
  assert.deepEqual(protokoll.abrufe, [STARTER_PRICE, PLUS_PRICE, BUSINESS_PRICE]);
  assert.deepEqual(protokoll.vorfaelle, []);
});

test("GP-P6: stimmt ein Preis wieder, schließt der Wächter genau diesen Befund, vermerkt ihn einmal und lässt fremde Marker offen", async (t) => {
  let abweichung = true;
  const { lauf, store, protokoll } = await baueWaechter({
    t,
    preise: (priceId) =>
      abweichung && priceId === STARTER_PRICE ? { unitAmountCents: 599, currency: "eur" } : GESUNDE_PREISE[priceId],
  });
  await lauf(T0);
  await hilfen.get(store).markeSaeen({ code: "fremd:alarm", closedAt: null, lastSeenAt: null });
  abweichung = false;
  await lauf(T0 + MINDESTFRIST_MS);
  assert.deepEqual((await offeneMarker(store)).sort(), ["fremd:alarm", "price-drift:lauf"]);
  assert.deepEqual(preisAudit(protokoll), ["price_drift", "price_drift_recovered"]);
});

test("h7a Ende der Unwissenheit schliesst die Slots und meldet ihre Zahl im Audit", async (t) => {
  let kaputt = true;
  const { lauf, store, protokoll } = await baueWaechter({
    t,
    preise: (priceId) => (kaputt ? null : GESUNDE_PREISE[priceId]),
  });
  await lauf(T0);
  await lauf(T0 + MINDESTFRIST_MS);
  kaputt = false;
  await lauf(T0 + 2 * MINDESTFRIST_MS);
  assert.deepEqual(protokoll.auditZeilen.slice(-1), [["price_drift_recovered", null, "unbekannt_slots=2"]]);
  assert.deepEqual((await offeneMarker(store)), ["price-drift:lauf"]);
  const vorher = protokoll.audit.length;
  await lauf(T0 + 3 * MINDESTFRIST_MS);
  assert.equal(protokoll.audit.length, vorher, "ohne offene Slots keine weitere Meldung");
});

test("h7a Meldung der Unwissenheit nennt Tarifzahl, Lauf und Grenze", async (t) => {
  const { lauf, protokoll } = await baueWaechter({ t, preise: () => null });
  for (let nummer = 0; nummer < 3; nummer += 1) await lauf(T0 + nummer * MINDESTFRIST_MS);
  const text = protokoll.vorfaelle.map((vorfall) => vorfall.text).join("\n");
  assert.match(text, /Hermes Betriebsmeldung/);
  assert.match(text, /Preis-Waechter ohne Urteil: tarife=3 lauf=3 von 3/);
});

const lauflaeufe = async (store) => (await markenVon(store)).map((alert) => alert.lastSeenAt);

function laufMarker(felder = {}) {
  return {
    id: "otg_lauf", code: "price-drift:lauf", firstSeenAt: new Date(T0 - 2 * MINDESTFRIST_MS).toISOString(),
    lastSeenAt: new Date(T0 - 2 * MINDESTFRIST_MS).toISOString(), lastAttemptAt: null, reportedAt: null,
    deliveredChannels: null, closedAt: null, ...felder,
  };
}

test("GP-P6: Mindestfrist genau erreicht -> Lauf, eine Millisekunde davor -> kein Abruf", async (t) => {
  const genau = await baueWaechter({
    t,
    store: await fakeStore([laufMarker({ lastSeenAt: new Date(T0 - MINDESTFRIST_MS).toISOString() })]),
  });
  await genau.lauf(T0);
  assert.deepEqual(genau.protokoll.abrufe, [STARTER_PRICE, PLUS_PRICE, BUSINESS_PRICE]);
  assert.deepEqual(await lauflaeufe(genau.store), [new Date(T0).toISOString()]);
  const davor = await baueWaechter({
    t,
    store: await fakeStore([laufMarker({ lastSeenAt: new Date(T0 - MINDESTFRIST_MS + 1).toISOString() })]),
  });
  await davor.lauf(T0);
  assert.deepEqual(davor.protokoll.abrufe, []);
});

test("GP-P6: Lauf-Marker ohne Zeitstempel blockiert den Lauf nicht und bekommt den Zeitstempel", async (t) => {
  const waechter = await baueWaechter({ t, store: await fakeStore([laufMarker({ lastSeenAt: null })]) });
  await waechter.lauf(T0);
  assert.equal(waechter.protokoll.abrufe.length, 3);
  assert.deepEqual(await lauflaeufe(waechter.store), [new Date(T0).toISOString()]);
});

test("GP-P6: die Nummer des Unwissenheits-Slots zaehlt nur offene Slots, weder geschlossene noch fremde Marker", async (t) => {
  const slot = (nummer, felder = {}) => laufMarker({ id: `otg_slot_${String(nummer)}`, code: `price-drift:unbekannt:${String(nummer)}`, lastSeenAt: new Date(T0).toISOString(), ...felder });
  const waechter = await baueWaechter({
    t,
    preise: () => null,
    store: await fakeStore([
      slot(1),
      slot(5, { closedAt: new Date(T0 - 1).toISOString() }),
      laufMarker({ id: "otg_starter", code: "price-drift:starter", lastSeenAt: new Date(T0).toISOString() }),
    ]),
  });
  await waechter.lauf(T0);
  const offen = (await offeneMarker(waechter.store));
  assert.ok(offen.includes("price-drift:unbekannt:2"));
  assert.ok(!offen.includes("price-drift:unbekannt:3"));
});

test("GP-P6: ist die Anruftabelle nicht lesbar, vermerkt der Wächter einen unbekannten Preis trotzdem", async (t) => {
  const anrufe = anrufLesungenBeobachten((await makePgTestStore()).db);
  const store = await fakeStore([], { db: anrufe.db });
  anrufe.stoeren();
  const { lauf, protokoll } = await baueWaechter({ t, preise: werfendesLesen, store });
  await lauf(T0);
  assert.deepEqual(preisAudit(protokoll), ["price_drift_unknown"]);
  assert.deepEqual((await offeneMarker(store)).filter((code) => code.startsWith("price-drift:unbekannt:")), [
    "price-drift:unbekannt:1",
  ]);
});

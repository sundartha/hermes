import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import { stripeBilling } from "../../src/billing/eingang.ts";
import { makePriceDriftWatch, priceDriftBucket } from "../../src/billing/eingang.ts";
import { beurteilePreis, PREIS_URTEIL } from "../../src/billing/eingang.ts";
import { unpricedPlanSlugs } from "../../src/konfiguration/boot-guard.ts";
import { CATALOG_SLUGS, PLAN_CATALOG } from "../../src/begriffe/plans.ts";
import { NOT_PLACED } from "../../src/begriffe/failure-reason.ts";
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
  const protokoll = { audit: [], mails: 0, sms: 0, abrufe: [], vorfaelle: fangeVorfaelle() };
  const lesePreis = async (priceId) => {
    protokoll.abrufe.push(priceId);
    if (typeof preise === "function") return preise(priceId);
    return preise[priceId];
  };
  const deps = {
    store,
    config: cfg,
    audit: (aktion) => protokoll.audit.push(aktion),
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

test("GP-P6: P6-0 gesunde Preise -> KEIN Befund, KEIN Marker, aber die Umfangszeile existiert", async () => {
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
    zeilen.some((zeile) => zeile.includes("[price-drift] anlass=boot") && zeile.includes("abweichungen=0")),
    `die Umfangszeile fehlt - ein Waechter, der nichts findet, muss von einem, der nichts sucht, unterscheidbar sein: ${zeilen.join("|")}`,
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

test("GP-P6: P6-2b zweiter Lauf INNERHALB der Mindestfrist -> lesePreis wird gar nicht erst gerufen (Single-Flight)", async () => {
  const { watch, protokoll } = await baueWaechter();
  await watch.runPriceDriftSweep();
  const nachErstemLauf = protokoll.abrufe.length;
  await watch.runPriceDriftSweep();
  assert.equal(protokoll.abrufe.length, nachErstemLauf, "der zweite Lauf darf den Anbieter nicht erneut befragen");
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

test("GP-P6: P6-6 die Marker des Preis-Waechters liegen in einem eigenen Raum (weder Telefonie-Drift noch Fehlergrund-Eimer greifen sie)", () => {
  const codes = [priceDriftBucket("starter"), "price-drift:lauf", "price-drift:unbekannt:1"];
  for (const code of codes) {
    assert.equal(code.startsWith("drift:"), false, `${code} wuerde vom Telefonie-Drift-Waechter mitgeschlossen`);
    assert.equal(code.startsWith(NOT_PLACED), false, `${code} wuerde als Fehlergrund-Eimer gelesen`);
  }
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

test("GP-P6: P6-7 gestaffelter Price ohne unit_amount -> null (der Waechter urteilt unbekannt statt zu raten)", async () => {
  const messung = await withStripeStub(
    async () => okJson({ id: "price_x", billing_scheme: "tiered", currency: "eur" }),
    () => stripeBilling.retrievePriceAmount("price_x"),
  );
  assert.equal(messung.unitAmountCents, null);
});

test("GP-P6: P6-7 Nicht-2xx -> wirft mit Status, OHNE Schluessel in der Meldung", async () => {
  await withStripeStub(
    async () => ({ ok: false, status: 403, json: async () => ({}) }),
    async () => {
      await assert.rejects(
        () => stripeBilling.retrievePriceAmount("price_x"),
        (err) => {
          assert.match(err.message, /403/);
          assert.doesNotMatch(err.message, new RegExp(SECRET));
          return true;
        },
      );
    },
  );
});

test("GP-P6: P6-8 unpricedPlanSlugs nennt genau die Slugs ohne Price-Id", () => {
  const alle = { starter: STARTER_PRICE, plus: PLUS_PRICE, business: BUSINESS_PRICE };
  assert.deepEqual(unpricedPlanSlugs(CATALOG_SLUGS, (slug) => alle[slug]), []);
  assert.deepEqual(unpricedPlanSlugs(CATALOG_SLUGS, (slug) => (slug === "business" ? "" : alle[slug])), ["business"]);
  assert.deepEqual(unpricedPlanSlugs([], () => null), []);
});

test("GP-P6: P6-8 der Waechter prueft JEDEN Katalog-Tarif, nicht nur den ersten", async () => {
  const { watch, protokoll } = await baueWaechter();
  await watch.runPriceDriftSweep();
  assert.equal(protokoll.abrufe.length, PLAN_CATALOG.length);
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

const H7A_PLAN = { slug: "starter", amountCents: 499, currency: "eur" };
const H7A_UNLESBAR = "slug=starter anbieter=unlesbar";

const H7A_FAELLE = [
  ["gleicher Preis", { unitAmountCents: 499, currency: "eur" }, PREIS_URTEIL.OK, "slug=starter katalog=499eur anbieter=499eur"],
  ["Währung in Großbuchstaben", { unitAmountCents: 499, currency: "EUR" }, PREIS_URTEIL.OK, "slug=starter katalog=499eur anbieter=499EUR"],
  ["anderer Betrag", { unitAmountCents: 599, currency: "eur" }, PREIS_URTEIL.ABWEICHUNG, "slug=starter katalog=499eur anbieter=599eur"],
  ["andere Währung", { unitAmountCents: 499, currency: "usd" }, PREIS_URTEIL.ABWEICHUNG, "slug=starter katalog=499eur anbieter=499usd"],
  ["keine Messung", null, PREIS_URTEIL.UNBEKANNT, H7A_UNLESBAR],
  ["Betrag keine ganze Zahl", { unitAmountCents: 4.5, currency: "eur" }, PREIS_URTEIL.UNBEKANNT, H7A_UNLESBAR],
  ["Währung keine Zeichenkette", { unitAmountCents: 499, currency: 1 }, PREIS_URTEIL.UNBEKANNT, H7A_UNLESBAR],
];

for (const [name, messung, urteil, detail] of H7A_FAELLE) {
  test(`h7a Preisurteil: ${name}`, () => {
    assert.deepEqual(beurteilePreis(H7A_PLAN, messung), { urteil, detail });
  });
}

test("h7a Preisbefund-Bucket trägt den Tarif-Slug", () => {
  assert.equal(priceDriftBucket("business"), "price-drift:business");
});

test("h7a Abruffehler eines Tarifs wird mit Fehlertext geloggt, auch ohne Error-Objekt", async (t) => {
  const zeilen = [];
  const original = console.warn;
  console.warn = (zeile) => zeilen.push(zeile);
  const store = await fakeStore();
  const config = fakeConfig({ priceDriftUnknownEscalateAfter: 0 });
  let aufruf = 0;
  const lesePreis = async () => {
    aufruf += 1;
    if (aufruf === 1) throw new Error("Stripe nicht erreichbar");
    throw "kaputt";
  };
  try {
    const watch = makePriceDriftWatch({ store, config, audit: () => {}, messaging: null, mailer: null, lesePreis, meldeBetreiberNotiz, meldeVollBefund });
    await zurZeit(t, T0, () => watch.runPriceDriftSweep());
  } finally {
    console.warn = original;
  }
  assert.deepEqual(zeilen, [
    "[price-drift] Abruf fehlgeschlagen slug=starter: Stripe nicht erreichbar",
    "[price-drift] Abruf fehlgeschlagen slug=plus: kaputt",
    "[price-drift] Abruf fehlgeschlagen slug=business: kaputt",
  ]);
});

async function baueBeobachtung({ t, preise, config: cfg = fakeConfig(), store: gegeben }) {
  const store = gegeben ?? (await fakeStore());
  const beobachtet = { audit: [], log: [], nachrichten: [], vorfaelle: fangeVorfaelle() };
  const deps = {
    store,
    config: cfg,
    audit: (...argumente) => beobachtet.audit.push(argumente),
    messaging: () => ({ sendSms: async (...argumente) => beobachtet.nachrichten.push(JSON.stringify(argumente)) }),
    mailer: { sendMail: async (...argumente) => beobachtet.nachrichten.push(JSON.stringify(argumente)) },
    lesePreis: async (priceId) => preise(priceId),
    meldeBetreiberNotiz,
    meldeVollBefund,
  };
  const watch = makePriceDriftWatch(deps);
  return {
    beobachtet,
    store,
    lauf: async (nowMs) => {
      const original = console.log;
      console.log = (zeile) => {
        if (zeile.includes("behoben")) beobachtet.log.push(zeile);
      };
      try {
        await zurZeit(t, nowMs, () => watch.runPriceDriftSweep());
      } finally {
        console.log = original;
      }
    },
  };
}

test("h7a Behobener Preisbefund schliesst nur seinen Marker und meldet Log und Audit mit Zahl", async (t) => {
  let abweichung = true;
  const { lauf, store, beobachtet } = await baueBeobachtung({
    t,
    preise: (priceId) =>
      abweichung && priceId === STARTER_PRICE ? { unitAmountCents: 599, currency: "eur" } : GESUNDE_PREISE[priceId],
  });
  await lauf(T0);
  await hilfen.get(store).markeSaeen({ code: "fremd:alarm", closedAt: null, lastSeenAt: null });
  abweichung = false;
  await lauf(T0 + MINDESTFRIST_MS);
  const offen = (await offeneMarker(store));
  assert.ok(!offen.includes(priceDriftBucket("starter")));
  assert.ok(offen.includes("fremd:alarm"), "ein fremder Marker bleibt offen");
  assert.ok(offen.includes("price-drift:lauf"), "der Lauf-Marker bleibt offen");
  assert.deepEqual(beobachtet.log, ["[price-drift] behoben marker=1"]);
  assert.deepEqual(beobachtet.audit.slice(-1), [["price_drift_recovered", null, "marker=1"]]);
});

test("h7a Ein offener Preisbefund bleibt bei fortbestehender Abweichung offen", async (t) => {
  const { lauf, store, beobachtet } = await baueBeobachtung({
    t,
    preise: (priceId) => (priceId === STARTER_PRICE ? { unitAmountCents: 599, currency: "eur" } : GESUNDE_PREISE[priceId]),
  });
  await lauf(T0);
  await lauf(T0 + MINDESTFRIST_MS);
  assert.ok((await offeneMarker(store)).includes(priceDriftBucket("starter")));
  assert.deepEqual(beobachtet.log, []);
});

test("h7a Ende der Unwissenheit schliesst die Slots und meldet ihre Zahl im Audit", async (t) => {
  let kaputt = true;
  const { lauf, store, beobachtet } = await baueBeobachtung({
    t,
    preise: (priceId) => (kaputt ? null : GESUNDE_PREISE[priceId]),
  });
  await lauf(T0);
  await lauf(T0 + MINDESTFRIST_MS);
  kaputt = false;
  await lauf(T0 + 2 * MINDESTFRIST_MS);
  assert.deepEqual(beobachtet.audit.slice(-1), [["price_drift_recovered", null, "unbekannt_slots=2"]]);
  assert.deepEqual((await offeneMarker(store)), ["price-drift:lauf"]);
  const vorher = beobachtet.audit.length;
  await lauf(T0 + 3 * MINDESTFRIST_MS);
  assert.equal(beobachtet.audit.length, vorher, "ohne offene Slots keine weitere Meldung");
});

test("h7a Meldung der Unwissenheit nennt Tarifzahl, Lauf und Grenze", async (t) => {
  const { lauf, beobachtet } = await baueBeobachtung({ t, preise: () => null });
  for (let nummer = 0; nummer < 3; nummer += 1) await lauf(T0 + nummer * MINDESTFRIST_MS);
  const text = beobachtet.vorfaelle.map((vorfall) => vorfall.text).join("\n");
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

test("GP-P6: OFFENE-MARKER der Sweep mit unbekanntem Preis liest keine Anrufe, auch wenn die Anruftabelle nicht lesbar ist", async (t) => {
  const beobachtet = anrufLesungenBeobachten((await makePgTestStore()).db);
  const store = await fakeStore([], { db: beobachtet.db });
  beobachtet.vonVorn();
  beobachtet.stoeren();
  const { lauf, protokoll } = await baueWaechter({ t, preise: werfendesLesen, store });
  await lauf(T0);
  assert.equal(beobachtet.gesehen.abfragen, 0);
  assert.deepEqual(preisAudit(protokoll), ["price_drift_unknown"]);
  assert.deepEqual((await offeneMarker(store)).filter((code) => code.startsWith("price-drift:unbekannt:")), [
    "price-drift:unbekannt:1",
  ]);
});

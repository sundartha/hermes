import assert from "node:assert/strict";
import { test } from "node:test";

import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import {
  FOLGEPERIODE,
  FREMD,
  LAUFENDE_KOPIE,
  MASTERCARD,
  PERIODE,
  PRO,
  PRO_MIT_STEUER,
  STARTER,
  STARTER_MIT_STEUER,
  VORPERIODE,
  ZEITPLAN,
  abo,
  mitKunde,
  mitZweitemPosten,
  rechnung,
  stripeKunde,
  stripeMit,
  zeitplan,
} from "../helpers/abo-verwalten-bestand.js";
import { KUNDE, MINUTEN, PREIS_KENNUNG, betreiberLog, pruefeEineRuecknahme, pruefeEineZeile } from "../helpers/abo-verwalten-server.js";
import { STRIPE_AUFRUF, STRIPE_AUFTRAG, phase } from "../helpers/stripe-mit-gedaechtnis.js";
import { NEUER_ZEITPLAN, OHNE_KUENDIGUNG, jetztS } from "../helpers/stripe-zeitplaene.js";

const STAND = "/api/self-service/billing/subscription";
const ZU_STARTER = `${STAND}/downgrade`;
const ZU_PRO = `${STAND}/upgrade`;
const BEI_PRO_BLEIBEN = `${STAND}/keep-pro`;
const PRO_WECHSEL_ABBRECHEN = `${STAND}/abort-upgrade`;
const KUENDIGEN = `${STAND}/cancel`;
const ZURUECKNEHMEN = `${STAND}/resume`;
const UEBERSICHT = "/api/self-service/state";

const antwortMit = (status, body) => ({ status, body });
const abgewiesen = (error) => antwortMit(409, { error });
const ERLEDIGT = antwortMit(200, { status: "done" });
const KUENDIGUNG_GESEHEN = Object.freeze({ body: { liftsCancellation: true } });
const NICHT_VERFUEGBAR = antwortMit(502, { error: "billing_unavailable" });

const ZEHN_MINUTEN_S = 600;
const KURZ_VOR_MONATSENDE = PERIODE.ende - ZEHN_MINUTEN_S;
const WECHSELBETRAG = Object.freeze({ total: 397, amount_due: 297 });
const WECHSELRECHNUNG = "in_wechsel";
const RABATT = Object.freeze({ id: "di_treue", object: "discount" });
const GUTSCHEIN = "coupon_treue";

const ZUM_MONATSENDE = Object.freeze({ cancel_at_period_end: true, cancel_at: PERIODE.ende, canceled_at: PERIODE.beginn });
const ZU_FESTEM_DATUM = Object.freeze({ cancel_at: FOLGEPERIODE.ende, canceled_at: PERIODE.beginn });
const STARTER_AB_MONATSENDE = Object.freeze({ planSlug: "starter", at: PERIODE.ende });

const kopie = (planSlug, endetAm = null) => ({ ...LAUFENDE_KOPIE, planSlug, cancelAtPeriodEnd: endetAm !== null, endetAm });
const PRO_KOPIE = kopie("business");

const stripeMitPro = (felder, rest) =>
  stripeMit({
    abos: [abo({ preis: PRO, ...felder })],
    wechselBetrag: WECHSELBETRAG,
    naechsterBetrag: {
      [KUNDE.abo]: { amount_due: PRO_MIT_STEUER },
      [ZEITPLAN]: { amount_due: STARTER_MIT_STEUER },
      [NEUER_ZEITPLAN]: { amount_due: STARTER_MIT_STEUER },
    },
    ...rest,
  });
const gekuendigtesPro = (rest) => stripeMitPro(ZUM_MONATSENDE, rest);
const proMitZeitplan = (phasen, { felder, laufende } = {}) =>
  stripeMitPro({ schedule: ZEITPLAN, ...felder }, { objekte: [zeitplan(phasen, laufende)] });
const mitSteuer = (angaben) => ({ ...angaben, automatic_tax: { enabled: true } });

const haltUhrAn = (t) => t.mock.timers.enable({ apis: ["Date"], now: KURZ_VOR_MONATSENDE * 1000 });

async function pruefeAbo(h, { tarif, endetAm = null, wechsel = null }) {
  const { status, body } = await h.hole(STAND);
  assert.equal(status, 200, `der Kunde bekommt den Stand seines Abos, Antwort: ${JSON.stringify(body)}`);
  const { planSlug, cancelAt, scheduledChange } = body.subscription;
  assert.deepEqual({ planSlug, cancelAt, scheduledChange }, { planSlug: tarif, cancelAt: endetAm, scheduledChange: wechsel }, "Tarif und Vormerkungen im Stand");
  const { subscription, quota } = (await h.hole(UEBERSICHT)).body;
  assert.equal(subscription.planSlug, tarif, "Tarif in der Übersicht");
  assert.equal(subscription.cancelAtPeriodEnd, endetAm !== null, "Kündigung in der Übersicht");
  assert.equal(quota.includedMinutes, MINUTEN[tarif], "Minuten, die der Kunde telefonieren darf");
  return body;
}

const proLaeuftWeiter = (h) => pruefeAbo(h, { tarif: "business" });
const proBleibtGekuendigt = (h) => pruefeAbo(h, { tarif: "business", endetAm: PERIODE.ende });
const starterIstVorgemerkt = (h) => pruefeAbo(h, { tarif: "business", wechsel: STARTER_AB_MONATSENDE });
const starterLaeuftWeiter = (h) => pruefeAbo(h, { tarif: "starter" });

async function stripeMeldetAbo(h, stripe) {
  const ereignis = {
    id: `evt_abo_${stripe.aufrufe.length}`,
    type: "customer.subscription.updated",
    created: jetztS(),
    data: { object: stripe.objekt(KUNDE.abo) },
  };
  assert.equal((await h.melde(ereignis)).status, 200, "Hermes nimmt die Stripe-Meldung an");
}

async function monatGehtZuEnde(t, h, stripe) {
  t.mock.timers.tick(2 * ZEHN_MINUTEN_S * 1000);
  stripe.naechstePeriode();
  await stripeMeldetAbo(h, stripe);
}

function pruefeKostenfrei(stripe) {
  assert.deepEqual(stripe.wechselrechnungen(), [], "der Wechsel bucht nichts ab");
  assert.deepEqual(stripe.verrechnungen, [], "der Wechsel verrechnet keine Teilbeträge und schreibt nichts gut");
}

const meldetFehler = async () => Response.json({ error: { message: `kaputt ${KUNDE.stripe}` } }, { status: 500 });
const lehntAb = async () => Response.json({ error: { type: "invalid_request_error", message: `abgelehnt ${KUNDE.stripe}` } }, { status: 400 });
const antwortGehtVerloren = async (_adresse, _optionen, antworten) => {
  await antworten();
  return meldetFehler();
};

test("Pro, Wechsel zu Starter: bis zum Ende des bezahlten Monats bleiben Pro und seine Minuten, der Stand nennt Starter mit Datum und Betrag, keine Abbuchung, keine Mail", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitPro();
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(ZU_STARTER), ERLEDIGT);
    const { subscription } = await starterIstVorgemerkt(h);
    assert.deepEqual(subscription.nextCharge, { amountCents: STARTER_MIT_STEUER, currency: "eur", at: PERIODE.ende });
    await stripeMeldetAbo(h, stripe);
    await starterIstVorgemerkt(h);
    assert.deepEqual(h.mails, []);
  });
  pruefeKostenfrei(stripe);
});

test("Nach dem Ende des bezahlten Monats: Starter läuft unbefristet weiter, mit Steuer und derselben Karte, ohne Verrechnung, eine Mail zum Tarifwechsel", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitPro();
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(ZU_STARTER), ERLEDIGT);
    await monatGehtZuEnde(t, h, stripe);
    const { subscription, paymentMethod } = await starterLaeuftWeiter(h);
    assert.equal(subscription.currentPeriodEnd, FOLGEPERIODE.ende);
    assert.deepEqual(paymentMethod, { id: "pm_visa", type: "card", last4: "4242" }, "Starter wird mit der bisherigen Karte bezahlt");
    assert.equal(h.mails.length, 1, `genau eine Mail, bekommen hat der Kunde: ${JSON.stringify(h.mails)}`);
    assert.match(h.mails[0].betreff, /Hermes Starter/);
  });
  assert.equal(stripe.objekt(KUNDE.abo).automatic_tax.enabled, true, "Stripe weist auf den Starter-Rechnungen weiter Steuer aus");
  pruefeKostenfrei(stripe);
});

test("Pro ohne eigene Karte am Abo, Stripe bucht von der Karte des Kunden ab: der Wechsel zu Starter gelingt, und die Karte bleibt", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitPro({ default_payment_method: null }, { kundenkarte: MASTERCARD.id });
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(ZU_STARTER), ERLEDIGT);
    await monatGehtZuEnde(t, h, stripe);
    assert.equal((await starterLaeuftWeiter(h)).paymentMethod.last4, "5555");
  });
});

test("Doppelklick auf Wechsel zu Starter: beide Antworten melden Erfolg, genau eine Vormerkung, ein späterer Klick ändert bei Stripe nichts mehr", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitPro();
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await Promise.all([h.sende(ZU_STARTER), h.sende(ZU_STARTER)]), [ERLEDIGT, ERLEDIGT]);
    const bisher = stripe.schreibzugriffe().length;
    assert.deepEqual(await h.sende(ZU_STARTER), ERLEDIGT);
    assert.equal(stripe.schreibzugriffe().length, bisher, "Starter ist schon vorgemerkt");
    await starterIstVorgemerkt(h);
  });
  assert.equal(stripe.angelegteZeitplaene().length, 1);
});

const GEKUENDIGTES_PRO = [
  { fall: "zum Ende des bezahlten Monats", felder: ZUM_MONATSENDE, aufbau: () => gekuendigtesPro() },
  { fall: "zu festem Datum", felder: ZU_FESTEM_DATUM, aufbau: () => stripeMitPro(ZU_FESTEM_DATUM) },
  {
    fall: "obwohl Starter bei Stripe schon vorgemerkt war",
    felder: ZUM_MONATSENDE,
    aufbau: () => proMitZeitplan([mitSteuer(phase(PRO, PERIODE)), mitSteuer(phase(STARTER, FOLGEPERIODE))], { felder: ZUM_MONATSENDE }),
  },
];

for (const { fall, felder, aufbau } of GEKUENDIGTES_PRO) {
  test(`Pro mit Kündigung (${fall}), Wechsel zu Starter: die Kündigung ist weg, Starter ist zum Ende des bezahlten Monats vorgemerkt und läuft danach unbefristet`, async (t) => {
    haltUhrAn(t);
    const stripe = aufbau();
    await mitKunde({ stripe, kopie: kopie("business", felder.cancel_at) }, async (h) => {
      assert.deepEqual(await h.sende(ZU_STARTER, KUENDIGUNG_GESEHEN), ERLEDIGT);
      await starterIstVorgemerkt(h);
      assert.deepEqual(h.mails, []);
      await monatGehtZuEnde(t, h, stripe);
      await starterLaeuftWeiter(h);
    });
    pruefeKostenfrei(stripe);
  });
}

test("Pro mit Kündigung, Wechsel zu Starter, die Stripe-Meldung kommt an, bevor der Auftrag fertig ist: keine Rücknahme-Mail, denn Pro läuft nicht weiter, die einzige Mail ist die zum Tarifwechsel am Monatsende", async (t) => {
  haltUhrAn(t);
  let kunde = null;
  let gemeldet = false;
  const meldungKommtZuerst = async (_adresse, _optionen, antworten) => {
    const antwort = await antworten();
    await stripeMeldetAbo(kunde, stripe);
    gemeldet = true;
    return antwort;
  };
  const stripe = gekuendigtesPro({ stoerung: { [STRIPE_AUFTRAG.ZEITPLAN_AENDERN]: meldungKommtZuerst } });
  await mitKunde({ stripe, kopie: kopie("business", PERIODE.ende) }, async (h) => {
    kunde = h;
    assert.deepEqual(await h.sende(ZU_STARTER, KUENDIGUNG_GESEHEN), ERLEDIGT);
    assert.ok(gemeldet, "Testaufbau: die Stripe-Meldung kam, während der Auftrag lief");
    await starterIstVorgemerkt(h);
    assert.deepEqual(h.mails, []);
    await monatGehtZuEnde(t, h, stripe);
    await starterLaeuftWeiter(h);
    assert.equal(h.mails.length, 1, `genau eine Mail, bekommen hat der Kunde: ${JSON.stringify(h.mails)}`);
    assert.match(h.mails[0].betreff, /Hermes Starter/);
  });
});

test("Pro, Kündigen und gleich danach Wechsel zu Starter, bevor die Kündigungsbestätigung hinaus ist: sie entfällt, und es kommt auch keine Rücknahme-Mail", async (t) => {
  haltUhrAn(t);
  await mitKunde({ stripe: stripeMitPro(), kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(KUENDIGEN, { versand: false }), ERLEDIGT);
    await proBleibtGekuendigt(h);
    assert.deepEqual(await h.sende(ZU_STARTER, KUENDIGUNG_GESEHEN), ERLEDIGT);
    await starterIstVorgemerkt(h);
    assert.deepEqual(h.mails, []);
  });
});

test("Pro mit Kündigung und einem Zeitplan ohne Starter, die Kündigung wird bei Stripe zurückgenommen: Pro läuft weiter, eine Mail bestätigt die Rücknahme", async (t) => {
  haltUhrAn(t);
  const stripe = proMitZeitplan([phase(PRO, PERIODE), phase(PRO, FOLGEPERIODE)].map(mitSteuer), { felder: ZUM_MONATSENDE });
  await mitKunde({ stripe, kopie: kopie("business", PERIODE.ende) }, async (h) => {
    Object.assign(stripe.objekt(KUNDE.abo), OHNE_KUENDIGUNG);
    await stripeMeldetAbo(h, stripe);
    await proLaeuftWeiter(h);
    pruefeEineRuecknahme(h);
  });
});

test("Pro mit Kündigung und einem Zeitplan ohne Starter, die Kündigung wird zurückgenommen, Stripe gibt das Abo beim ersten Abgleich nicht heraus: die nächste Meldung bringt trotzdem genau eine Rücknahme-Mail", async (t) => {
  haltUhrAn(t);
  const stoerung = {};
  const stripe = stripeMitPro(
    { schedule: ZEITPLAN, ...ZUM_MONATSENDE },
    { objekte: [zeitplan([phase(PRO, PERIODE), phase(PRO, FOLGEPERIODE)].map(mitSteuer))], stoerung },
  );
  await mitKunde({ stripe, kopie: kopie("business", PERIODE.ende) }, async (h) => {
    Object.assign(stripe.objekt(KUNDE.abo), OHNE_KUENDIGUNG);
    stoerung[STRIPE_AUFRUF.ABO] = meldetFehler;
    await h.melde({ id: "evt_abgleich_scheitert", type: "customer.subscription.updated", created: jetztS(), data: { object: stripe.objekt(KUNDE.abo) } });
    assert.ok(stripe.aufrufe.some(({ name }) => name === STRIPE_AUFRUF.ABO), "Testaufbau: der Abgleich wollte den Zeitplan lesen");
    assert.deepEqual(h.mails, [], "ohne den Zeitplan weiß Hermes nicht, ob Pro weiterläuft");
    delete stoerung[STRIPE_AUFRUF.ABO];
    await stripeMeldetAbo(h, stripe);
    await proLaeuftWeiter(h);
    pruefeEineRuecknahme(h);
  });
});

test("Der Starter-Preis ist nicht konfiguriert, Wechsel zu Starter: 502, Hermes schickt Stripe keine Phasen ohne Preis, Pro läuft weiter", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitPro();
  await mitKunde({ stripe, kopie: PRO_KOPIE, preise: { ...PREIS_KENNUNG, starter: "" } }, async (h) => {
    assert.deepEqual(await h.sende(ZU_STARTER), NICHT_VERFUEGBAR);
    await proLaeuftWeiter(h);
    assert.deepEqual(h.mails, []);
  });
  assert.deepEqual(stripe.schreibzugriffe().filter(({ name }) => name === STRIPE_AUFTRAG.ZEITPLAN_AENDERN), []);
});

const VORMERKEN_SCHEITERT = [
  { fall: "Stripe legt den Zeitplan nicht an", aufruf: STRIPE_AUFTRAG.ZEITPLAN_ANLEGEN, stoerung: meldetFehler },
  { fall: "Stripe legt den Zeitplan an, aber die Antwort geht verloren", aufruf: STRIPE_AUFTRAG.ZEITPLAN_ANLEGEN, stoerung: antwortGehtVerloren },
  { fall: "Stripe nimmt die Phasen nicht an", aufruf: STRIPE_AUFTRAG.ZEITPLAN_AENDERN, stoerung: lehntAb },
];
const DANACH = [
  { klick: "keine zweite Mail, ein neuer Versuch merkt Starter vor", pfad: ZU_STARTER, ...KUENDIGUNG_GESEHEN, pruefe: starterIstVorgemerkt, pruefeMails: ({ mails }) => assert.deepEqual(mails, []) },
  { klick: "„Zurücknehmen“ lässt Pro weiterlaufen, erst dann bestätigt eine Mail die Rücknahme", pfad: ZURUECKNEHMEN, pruefe: proLaeuftWeiter, pruefeMails: pruefeEineRuecknahme },
];

for (const { fall, aufruf, stoerung: ausfall } of VORMERKEN_SCHEITERT) {
  for (const { klick, pfad, body, pruefe, pruefeMails } of DANACH) {
    test(`Pro mit Kündigung, Wechsel zu Starter scheitert (${fall}): 502, die Kündigung gilt weiter, ${klick}`, async (t) => {
      haltUhrAn(t);
      const stoerung = { [aufruf]: ausfall };
      const stripe = gekuendigtesPro({ stoerung });
      await mitKunde({ stripe, kopie: kopie("business", PERIODE.ende) }, async (h) => {
        assert.deepEqual(await h.sende(ZU_STARTER, KUENDIGUNG_GESEHEN), NICHT_VERFUEGBAR);
        await proBleibtGekuendigt(h);
        assert.deepEqual(h.mails, [], "solange die Kündigung gilt, kommt keine Mail");
        delete stoerung[aufruf];
        assert.deepEqual(await h.sende(pfad, body && { body }), ERLEDIGT);
        await pruefe(h);
        pruefeMails(h);
      });
      pruefeKostenfrei(stripe);
    });
  }
}

const NUR_SCHEINBAR_VORGEMERKT = [
  {
    fall: "die Kündigung steht noch",
    eingriff: (stripe) => Object.assign(stripe.objekt(KUNDE.abo), ZUM_MONATSENDE),
  },
  {
    fall: "die Starter-Phase fehlt",
    eingriff: (stripe) => {
      const plan = stripe.objekt(NEUER_ZEITPLAN);
      plan.phases = plan.phases.slice(0, 1);
    },
  },
];

for (const { fall, eingriff } of NUR_SCHEINBAR_VORGEMERKT) {
  test(`Stripe meldet Erfolg, aber ${fall}: 502 statt einer falschen Zusage, das Log nennt den Kunden`, async (t) => {
    haltUhrAn(t);
    const log = betreiberLog(t);
    const dochNicht = async (_adresse, _optionen, antworten) => {
      const antwort = await antworten();
      eingriff(stripe);
      return antwort;
    };
    const stripe = gekuendigtesPro({ stoerung: { [STRIPE_AUFTRAG.ZEITPLAN_AENDERN]: dochNicht } });
    await mitKunde({ stripe, kopie: kopie("business", PERIODE.ende) }, async (h) => {
      assert.deepEqual(await h.sende(ZU_STARTER, KUENDIGUNG_GESEHEN), NICHT_VERFUEGBAR);
    });
    assert.notEqual(log.zeilenMit(KUNDE.tenant).length, 0, `im Log steht: ${JSON.stringify(log.zeilen)}`);
  });
}

const MIT_RABATT = [
  { fall: "am Abo", rabatt: RABATT.id, aufbau: () => stripeMitPro({ discounts: [RABATT.id] }, { objekte: [RABATT] }) },
  {
    fall: "als Gutschein in einem Zeitplan aus dem Kundenportal",
    rabatt: GUTSCHEIN,
    aufbau: () =>
      proMitZeitplan([mitSteuer({ ...phase(PRO, PERIODE), discounts: [{ coupon: GUTSCHEIN, discount: null, promotion_code: null }] })], {
        felder: { discounts: [GUTSCHEIN] },
      }),
  },
];

for (const { fall, rabatt, aufbau } of MIT_RABATT) {
  test(`Laufender Rabatt (${fall}), Wechsel zu Starter: er gilt bis zum Monatsende für Pro und danach für Starter`, async (t) => {
    haltUhrAn(t);
    const stripe = aufbau();
    await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
      assert.deepEqual(await h.sende(ZU_STARTER), ERLEDIGT);
      assert.deepEqual(stripe.objekt(KUNDE.abo).discounts, [rabatt], "Rabatt im laufenden Monat");
      await monatGehtZuEnde(t, h, stripe);
      await starterLaeuftWeiter(h);
      assert.deepEqual(stripe.objekt(KUNDE.abo).discounts, [rabatt], "Rabatt im Starter-Monat");
    });
  });
}

const VORHANDENE_ZEITPLAENE = [
  {
    fall: "eine Phase ist schon vorbei",
    phasen: [phase(STARTER, { beginn: VORPERIODE, ende: PERIODE.beginn }), phase(PRO, PERIODE)],
    laufende: 1,
  },
  { fall: "Pro sollte im nächsten Monat weiterlaufen", phasen: [phase(PRO, PERIODE), phase(PRO, FOLGEPERIODE)] },
  { fall: "die Pro-Phase begann früher und reicht über den bezahlten Monat hinaus", phasen: [phase(PRO, { beginn: VORPERIODE, ende: FOLGEPERIODE.ende })] },
];

for (const { fall, phasen, laufende } of VORHANDENE_ZEITPLAENE) {
  test(`Am Abo hängt schon ein Zeitplan (${fall}), Wechsel zu Starter: er gilt zum Ende des bezahlten Monats`, async (t) => {
    haltUhrAn(t);
    const stripe = proMitZeitplan(phasen.map(mitSteuer), { laufende });
    await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
      assert.deepEqual(await h.sende(ZU_STARTER), ERLEDIGT);
      await starterIstVorgemerkt(h);
      await monatGehtZuEnde(t, h, stripe);
      await starterLaeuftWeiter(h);
    });
    pruefeKostenfrei(stripe);
  });
}

for (const [fall, eingabe] of [
  ["die Seite meldet, dass sie den Hinweis nicht gezeigt hat", { body: { liftsCancellation: false } }],
  ["die Seite sagt nichts dazu", undefined],
]) {
  test(`Pro ist inzwischen gekündigt, Wechsel zu Starter, ${fall}: 409 cancellation_pending, die Kündigung bleibt, bei Stripe ändert sich nichts`, async (t) => {
    haltUhrAn(t);
    const stripe = gekuendigtesPro();
    await mitKunde({ stripe, kopie: kopie("business", PERIODE.ende) }, async (h) => {
      assert.deepEqual(await h.sende(ZU_STARTER, eingabe), abgewiesen("cancellation_pending"));
      await proBleibtGekuendigt(h);
      assert.deepEqual(h.mails, []);
    });
    assert.deepEqual(stripe.schreibzugriffe(), []);
  });
}

const proMitVorgemerktemStarter = (felder, rest) =>
  stripeMitPro({ schedule: ZEITPLAN, ...felder }, { objekte: [zeitplan([phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)].map(mitSteuer))], ...rest });

test("Starter ist vorgemerkt, der Kunde bleibt bei Pro: die Vormerkung ist weg, Pro läuft ohne Abbuchung weiter, auch nach dem Monatsende", async (t) => {
  haltUhrAn(t);
  const stripe = proMitVorgemerktemStarter();
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(BEI_PRO_BLEIBEN), ERLEDIGT);
    await proLaeuftWeiter(h);
    assert.deepEqual(h.mails, []);
    await monatGehtZuEnde(t, h, stripe);
    await proLaeuftWeiter(h);
  });
  pruefeKostenfrei(stripe);
});

test("Starter gilt inzwischen, ein Guthaben würde Pro bezahlen, der Kunde klickt im alten Tab auf „Bei Pro bleiben“: 409, Hermes stellt nicht auf Pro um", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMit({ abos: [abo()], wechselBetrag: { ...WECHSELBETRAG, amount_due: 0 } });
  await mitKunde({ stripe }, async (h) => {
    assert.equal((await h.sende(BEI_PRO_BLEIBEN)).status, 409);
    await starterLaeuftWeiter(h);
  });
  assert.deepEqual(stripe.schreibzugriffe(), []);
});

for (const [fall, aufbau] of [
  ["Starter war außerdem vorgemerkt", () => proMitVorgemerktemStarter(ZUM_MONATSENDE)],
  ["nichts anderes ist vorgemerkt", () => gekuendigtesPro()],
]) {
  test(`Pro ist inzwischen gekündigt (${fall}), der Kunde klickt im alten Tab auf „Bei Pro bleiben“: die Kündigung bleibt`, async (t) => {
    haltUhrAn(t);
    const stripe = aufbau();
    await mitKunde({ stripe, kopie: kopie("business", PERIODE.ende) }, async (h) => {
      assert.deepEqual(await h.sende(BEI_PRO_BLEIBEN), ERLEDIGT);
      await proBleibtGekuendigt(h);
      assert.deepEqual(h.mails, [], "die Kündigung ist nicht zurückgenommen, also bestätigt das auch keine Mail");
    });
    pruefeKostenfrei(stripe);
  });
}

test("„Bei Pro bleiben“, aber Stripe löst die Vormerkung nicht: 502, Starter bleibt vorgemerkt, ein neuer Klick klappt", async (t) => {
  haltUhrAn(t);
  const stoerung = { [STRIPE_AUFTRAG.ZEITPLAN_LOESEN]: meldetFehler };
  await mitKunde({ stripe: proMitVorgemerktemStarter({}, { stoerung }), kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(BEI_PRO_BLEIBEN), NICHT_VERFUEGBAR);
    await starterIstVorgemerkt(h);
    delete stoerung[STRIPE_AUFTRAG.ZEITPLAN_LOESEN];
    assert.deepEqual(await h.sende(BEI_PRO_BLEIBEN), ERLEDIGT);
    await proLaeuftWeiter(h);
  });
});

test("„Bei Pro bleiben“ ohne Anmeldung: 401 und kein Stripe-Aufruf", async () => {
  const stripe = proMitVorgemerktemStarter();
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async ({ sende }) => {
    assert.equal((await sende(BEI_PRO_BLEIBEN, { angemeldet: false })).status, 401);
  });
  assert.deepEqual(stripe.aufrufe, []);
});

const beauftragePro = (h) => h.sende(ZU_PRO, { body: { prorationDate: jetztS() } });

test("Wechsel zu Starter, danach Kündigen: die Kündigung gilt, nach dem bezahlten Monat ist das Abo zu Ende", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitPro();
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(ZU_STARTER), ERLEDIGT);
    assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
    await proBleibtGekuendigt(h);
    assert.equal(h.mails.length, 1, "genau eine Bestätigung der Kündigung");
    await monatGehtZuEnde(t, h, stripe);
    assert.equal(stripe.objekt(KUNDE.abo).status, "canceled", "das Abo ist beendet, Starter beginnt nicht");
  });
});

test("Wechsel zu Starter, danach Pro: Pro läuft ohne Vormerkung und ohne Abbuchung weiter, auch nach dem Monatsende", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitPro();
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(ZU_STARTER), ERLEDIGT);
    assert.deepEqual(await beauftragePro(h), ERLEDIGT);
    await proLaeuftWeiter(h);
    await monatGehtZuEnde(t, h, stripe);
    await proLaeuftWeiter(h);
  });
  pruefeKostenfrei(stripe);
});

const IM_ERSTEN_STARTER_MONAT = [
  { auftrag: "Kündigen", sende: (h) => h.sende(KUENDIGEN), danach: { tarif: "starter", endetAm: FOLGEPERIODE.ende }, abgebucht: [] },
  { auftrag: "Wechsel zu Pro", sende: beauftragePro, danach: { tarif: "business" }, abgebucht: [WECHSELBETRAG.amount_due] },
];

for (const { auftrag, sende, danach, abgebucht } of IM_ERSTEN_STARTER_MONAT) {
  test(`Erster Starter-Monat nach dem Wechsel, ${auftrag}: der letzte Auftrag gilt`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitPro();
    await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
      assert.deepEqual(await h.sende(ZU_STARTER), ERLEDIGT);
      await monatGehtZuEnde(t, h, stripe);
      assert.deepEqual(await sende(h), ERLEDIGT);
      await pruefeAbo(h, danach);
    });
    assert.deepEqual(stripe.wechselrechnungen().map(({ amount_paid }) => amount_paid), abgebucht);
    assert.equal(stripe.objekt(KUNDE.abo).schedule, null, "kein Zeitplan kann den letzten Auftrag überschreiben");
  });
}

const mitOffenemWechselZuPro = (stoerung) =>
  stripeMit({
    abos: [
      abo({
        pending_update: { expires_at: FOLGEPERIODE.beginn, subscription_items: [{ id: "si_kunde", price: PRO.id }] },
        latest_invoice: WECHSELRECHNUNG,
      }),
    ],
    rechnungen: [rechnung({ id: WECHSELRECHNUNG, status: "open", total: PRO_MIT_STEUER, amount_due: PRO_MIT_STEUER })],
    stoerung,
  });

test("Starter mit unbezahltem Wechsel zu Pro, der Kunde bricht den Wechsel ab: die Wechselrechnung ist storniert, Starter läuft weiter, sonst ändert sich nichts", async (t) => {
  haltUhrAn(t);
  const stripe = mitOffenemWechselZuPro();
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await h.sende(PRO_WECHSEL_ABBRECHEN), ERLEDIGT);
    await starterLaeuftWeiter(h);
    assert.deepEqual(h.mails, []);
  });
  assert.equal(stripe.objekt(WECHSELRECHNUNG).status, "void", "der Wechsel zu Pro wird nicht mehr abgebucht");
  assert.deepEqual(stripe.schreibzugriffe().map(({ name }) => name), [STRIPE_AUFTRAG.RECHNUNG_STORNIEREN]);
});

test("Starter mit unbezahltem Wechsel zu Pro, der Kunde bricht ab, aber Stripe storniert die Wechselrechnung nicht: 502, denn Pro kann noch abgebucht werden", async (t) => {
  haltUhrAn(t);
  const stripe = mitOffenemWechselZuPro({ [STRIPE_AUFTRAG.RECHNUNG_STORNIEREN]: lehntAb });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await h.sende(PRO_WECHSEL_ABBRECHEN), NICHT_VERFUEGBAR);
  });
});

test("Starter mit unbezahltem Wechsel zu Pro, Auftrag Wechsel zu Starter: 409 already_on_plan, denn abbrechen ist ein eigener Auftrag, bei Stripe ändert sich nichts", async (t) => {
  haltUhrAn(t);
  const stripe = mitOffenemWechselZuPro();
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await h.sende(ZU_STARTER), abgewiesen("already_on_plan"));
  });
  assert.equal(stripe.objekt(WECHSELRECHNUNG).status, "open");
  assert.deepEqual(stripe.schreibzugriffe(), []);
});

test("Pro ist inzwischen bezahlt, der Abbruch des Wechsels kommt zu spät: 409, Pro läuft weiter, und Starter wird nicht vorgemerkt", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitPro();
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.equal((await h.sende(PRO_WECHSEL_ABBRECHEN)).status, 409, "der Kunde darf nicht hören, der Wechsel sei abgebrochen");
    await proLaeuftWeiter(h);
    assert.deepEqual(h.mails, []);
  });
  assert.deepEqual(stripe.schreibzugriffe(), []);
});

test("Starter ohne offenen Wechsel, der Kunde bricht ab: die Monatsrechnung bleibt offen, bei Stripe ändert sich nichts", async (t) => {
  haltUhrAn(t);
  const monatsrechnung = rechnung({ status: "open" });
  const stripe = stripeMit({ abos: [abo({ latest_invoice: monatsrechnung.id })], rechnungen: [monatsrechnung] });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await h.sende(PRO_WECHSEL_ABBRECHEN), ERLEDIGT, "es ist kein Wechsel mehr offen, genau das wollte der Kunde");
    await starterLaeuftWeiter(h);
  });
  assert.equal(stripe.objekt(monatsrechnung.id).status, "open", "Hermes storniert keine Monatsrechnung");
  assert.deepEqual(stripe.schreibzugriffe(), []);
});

test("Wechsel zu Pro abbrechen ohne Anmeldung: 401 und kein Stripe-Aufruf", async () => {
  const stripe = mitOffenemWechselZuPro();
  await mitKunde({ stripe }, async ({ sende }) => {
    assert.equal((await sende(PRO_WECHSEL_ABBRECHEN, { angemeldet: false })).status, 401);
  });
  assert.deepEqual(stripe.aufrufe, []);
});

const GESPERRT = { kontoStatus: "suspended", kopie: { zustand: "ohne_abo" } };
const NICHT_MOEGLICH = [
  { fall: "Starter läuft schon", abos: [abo()], error: "already_on_plan" },
  ...["past_due", "unpaid"].map((status) => ({
    fall: `Pro mit offener Zahlung (${status})`,
    abos: [abo({ preis: PRO, status })],
    kunde: { kopie: { ...PRO_KOPIE, zustand: "zahlung_offen" } },
    error: "downgrade_not_possible",
  })),
  { fall: "am Pro-Abo hängt ein zweiter Posten, der sonst verloren ginge", abos: [mitZweitemPosten(abo({ preis: PRO }))], kunde: { kopie: PRO_KOPIE }, error: "downgrade_not_possible" },
  { fall: "nie bei Stripe gewesen", abos: [], kunde: { ...GESPERRT, kundeBeiStripe: false }, error: "no_customer" },
  { fall: "kein Abo", abos: [], kunde: GESPERRT, error: "no_subscription" },
  { fall: "zwei laufende Abos", abos: [abo(), abo({ id: "sub_zweites", preis: PRO })], error: "subscription_unclear" },
];

for (const { fall, abos, kunde, error } of NICHT_MOEGLICH) {
  test(`Wechsel zu Starter, ${fall}: 409 ${error}, bei Stripe ändert sich nichts, keine Mail`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMit({ abos });
    await mitKunde({ stripe, ...kunde }, async (h) => {
      assert.deepEqual(await h.sende(ZU_STARTER), abgewiesen(error));
      assert.deepEqual(h.mails, []);
    });
    assert.deepEqual(stripe.schreibzugriffe(), []);
  });
}

for (const aufruf of [STRIPE_AUFRUF.ABO_LISTE, STRIPE_AUFRUF.ABO, STRIPE_AUFTRAG.ZEITPLAN_ANLEGEN, STRIPE_AUFTRAG.ZEITPLAN_AENDERN]) {
  const nachAusfall = async (t, ausfall, ausloesen) => {
    haltUhrAn(t);
    const stoerung = { [aufruf]: ausfall };
    await mitKunde({ stripe: stripeMitPro({}, { stoerung }), kopie: PRO_KOPIE }, async (h) => {
      await ausloesen(async () => assert.deepEqual(await h.sende(ZU_STARTER), NICHT_VERFUEGBAR));
      delete stoerung[aufruf];
      await proLaeuftWeiter(h);
      assert.deepEqual(h.mails, []);
    });
  };

  test(`Wechsel zu Starter, Stripe meldet einen Fehler (${aufruf}): 502 ohne Rohantwort, Pro bleibt ohne Vormerkung`, (t) => nachAusfall(t, meldetFehler, (lauf) => lauf()));

  test(`Wechsel zu Starter, Stripe antwortet nicht (${aufruf}): 502 nach der Frist, Pro bleibt ohne Vormerkung`, (t) => nachAusfall(t, antwortetNie, mitKurzerFrist));
}

test("Wechsel zu Starter: fremde Kennungen und Preise in der Anfrage haben keine Wirkung", async (t) => {
  haltUhrAn(t);
  const fremdesAbo = abo({ preis: PRO, id: FREMD.abo, customer: FREMD.kunde });
  const stripe = stripeMitPro({}, { objekte: [{ ...stripeKunde(), id: FREMD.kunde }], abos: [abo({ preis: PRO }), fremdesAbo] });
  const fremd = { customer: FREMD.kunde, customerId: FREMD.kunde, subscription: FREMD.abo, subscriptionId: FREMD.abo, price: PRO.id };
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(`${ZU_STARTER}?${new URLSearchParams(fremd)}`, { body: fremd }), ERLEDIGT);
    await starterIstVorgemerkt(h);
  });
  assert.deepEqual(stripe.objekt(FREMD.abo), fremdesAbo, "das fremde Abo bleibt, wie es war");
});

test("Wechsel zu Starter ohne Anmeldung: 401 und kein Stripe-Aufruf", async () => {
  const stripe = stripeMitPro();
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async ({ sende }) => {
    assert.equal((await sende(ZU_STARTER, { angemeldet: false })).status, 401);
  });
  assert.deepEqual(stripe.aufrufe, []);
});

const ERGEBNISSE = [
  { ergebnis: "done", stripe: () => stripeMitPro() },
  { ergebnis: "already_on_plan", stripe: () => stripeMit({ abos: [abo()] }) },
  { ergebnis: "billing_unavailable", stripe: () => stripeMitPro({}, { stoerung: { [STRIPE_AUFTRAG.ZEITPLAN_ANLEGEN]: meldetFehler } }) },
];

for (const { ergebnis, stripe } of ERGEBNISSE) {
  test(`Wechsel zu Starter mit Ergebnis ${ergebnis}: das Protokoll nennt genau einmal Auftrag, Kunde und Ergebnis`, async (t) => {
    haltUhrAn(t);
    await mitKunde({ stripe: stripe(), kopie: PRO_KOPIE }, async (h) => {
      await h.sende(ZU_STARTER);
      const eintraege = h.protokoll.filter((zeile) => zeile.includes("outcome="));
      assert.equal(eintraege.length, 1, `ein Eintrag mit outcome=, Protokoll: ${JSON.stringify(h.protokoll)}`);
      assert.match(eintraege[0], new RegExp(`\\boutcome=${ergebnis}\\b`));
      assert.match(eintraege[0], new RegExp(`\\btenant=${KUNDE.tenant}(\\s|$)`));
      assert.match(eintraege[0], /downgrade/, "der Eintrag nennt den Auftrag");
    });
  });
}

for (const status of ["paid", "open"]) {
  test(`Starter läuft schon, die letzte Monatsrechnung ist ${status} und kein Wechsel offen, Wechsel zu Starter: 409 already_on_plan, die Rechnung bleibt ${status}, bei Stripe ändert sich nichts`, async (t) => {
    haltUhrAn(t);
    const monatsrechnung = rechnung({ status });
    const stripe = stripeMit({ abos: [abo({ latest_invoice: monatsrechnung.id })], rechnungen: [monatsrechnung] });
    await mitKunde({ stripe }, async (h) => {
      assert.deepEqual(await h.sende(ZU_STARTER), abgewiesen("already_on_plan"));
      await starterLaeuftWeiter(h);
    });
    assert.equal(stripe.objekt(monatsrechnung.id).status, status, "Hermes storniert keine Monatsrechnung");
    assert.deepEqual(stripe.schreibzugriffe(), []);
  });
}

test("Pro mit einem Zeitplan, in dem danach ein unbekannter Preis steht, Wechsel zu Starter: 409 subscription_unclear, der fremde Zeitplan bleibt, bei Stripe ändert sich nichts", async (t) => {
  haltUhrAn(t);
  const unbekannt = { ...STARTER, id: "price_unbekannt" };
  const phasen = [phase(PRO, PERIODE), phase(unbekannt, FOLGEPERIODE)].map(mitSteuer);
  const stripe = stripeMitPro({ schedule: ZEITPLAN }, { objekte: [unbekannt, zeitplan(phasen)] });
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(ZU_STARTER), abgewiesen("subscription_unclear"));
  });
  assert.deepEqual(stripe.schreibzugriffe(), []);
  assert.deepEqual(stripe.objekt(ZEITPLAN).phases, phasen, "die Phasen bei Stripe sind dieselben");
});

test("Pro, Wechsel zu Starter, Stripe nimmt die Phasen an, aber das Abo ist beim Nachlesen beendet: 502, das Log nennt den Grund und den Kunden", async (t) => {
  haltUhrAn(t);
  const log = betreiberLog(t);
  const aboEndetDabei = async (_adresse, _optionen, antworten) => {
    const antwort = await antworten();
    stripe.objekt(KUNDE.abo).status = "canceled";
    return antwort;
  };
  const stripe = stripeMitPro({}, { stoerung: { [STRIPE_AUFTRAG.ZEITPLAN_AENDERN]: aboEndetDabei } });
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(ZU_STARTER), NICHT_VERFUEGBAR);
  });
  pruefeEineZeile(log, ["nicht vorgemerkt", KUNDE.tenant], "der Betreiber sieht, warum der Wechsel scheiterte und bei wem");
});

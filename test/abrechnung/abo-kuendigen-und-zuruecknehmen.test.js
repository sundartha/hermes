import assert from "node:assert/strict";
import { test } from "node:test";

import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import {
  FOLGEPERIODE,
  FREMD,
  LAUFENDE_KOPIE,
  PERIODE,
  PRO,
  PRO_MIT_STEUER,
  STARTER,
  STARTER_MIT_STEUER,
  ZEITPLAN,
  abo,
  mitKunde,
  rechnung,
  stripeKunde,
  stripeMit,
  zeitplan,
} from "../helpers/abo-verwalten-bestand.js";
import { KUNDE } from "../helpers/abo-verwalten-server.js";
import { STRIPE_AUFRUF, STRIPE_AUFTRAG, phase } from "../helpers/stripe-mit-gedaechtnis.js";

const STAND = "/api/self-service/billing/subscription";
const KUENDIGEN = `${STAND}/cancel`;
const ZURUECKNEHMEN = `${STAND}/resume`;
const GESPEICHERT = "/api/self-service/state";
const ERLEDIGT = { status: 200, body: { status: "done" } };
const NICHT_VERFUEGBAR = { status: 502, body: { error: "billing_unavailable" } };
const WECHSELRECHNUNG = "in_wechsel";
const MONATSRECHNUNG = "in_monat";

const GEKUENDIGT = Object.freeze({ cancel_at_period_end: true, cancel_at: PERIODE.ende });
const GEKUENDIGTE_KOPIE = Object.freeze({ ...LAUFENDE_KOPIE, cancelAtPeriodEnd: true, endetAm: PERIODE.ende });
const PRO_KOPIE = Object.freeze({ ...LAUFENDE_KOPIE, planSlug: "business" });
const OFFENER_WECHSEL_ZU_PRO = Object.freeze({
  pending_update: { expires_at: FOLGEPERIODE.beginn, subscription_items: [{ id: "si_kunde", price: PRO, quantity: 1 }] },
  latest_invoice: WECHSELRECHNUNG,
});

const wechselrechnung = (status = "open") => rechnung({ id: WECHSELRECHNUNG, status, total: PRO_MIT_STEUER, amount_due: PRO_MIT_STEUER });

const mitOffenemWechsel = ({ rechnungsstatus, stoerung, ...felder } = {}) =>
  stripeMit({ abos: [abo({ ...OFFENER_WECHSEL_ZU_PRO, ...felder })], rechnungen: [wechselrechnung(rechnungsstatus)], stoerung });

const proMitVorgemerktemStarter = ({ stoerung } = {}) =>
  stripeMit({
    abos: [abo({ preis: PRO, schedule: ZEITPLAN })],
    objekte: [zeitplan([phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)])],
    naechsterBetrag: { [KUNDE.abo]: { amount_due: PRO_MIT_STEUER }, [ZEITPLAN]: { amount_due: STARTER_MIT_STEUER } },
    stoerung,
  });

const stripeMeldetAbo = (stripe) => ({
  id: "evt_abo_geaendert",
  type: "customer.subscription.updated",
  created: PERIODE.beginn,
  data: { object: stripe.objekt(KUNDE.abo) },
});

async function abonnement({ hole }) {
  const { status, body } = await hole(STAND);
  assert.equal(status, 200, `der Kunde bekommt den Stand seines Abos, Antwort: ${JSON.stringify(body)}`);
  return body.subscription;
}

async function gespeicherteKuendigung({ hole }) {
  const { status, body } = await hole(GESPEICHERT);
  assert.equal(status, 200, "die Übersicht des Kunden lädt");
  return body.subscription.cancelAtPeriodEnd;
}

function pruefeEineBestaetigung({ mails }) {
  assert.deepEqual(mails.map(({ an }) => an), [[KUNDE.mail]], "der Kunde bekommt genau eine Bestätigung der Kündigung");
}

function pruefeEineRuecknahme({ mails }) {
  assert.deepEqual(
    mails.map(({ an, betreff }) => ({ an, betreff })),
    [{ an: [KUNDE.mail], betreff: "Your cancellation has been withdrawn" }],
    "der Kunde bekommt genau eine Mail, die die Rücknahme bestätigt",
  );
  for (const zeile of ["Plan: Hermes Starter", "Price: €4.99 per month", "Next payment: 1 Jan 2030"]) {
    assert.ok(mails[0].text.includes(zeile), `die Rücknahme-Mail nennt „${zeile}“, Text: ${mails[0].text}`);
  }
}

async function pruefeGekuendigtZumMonatsende(h, { planSlug = "starter", zustand = "aktiv" } = {}) {
  const stand = await abonnement(h);
  assert.equal(stand.planSlug, planSlug, "bis zum Ende gilt der bezahlte Tarif");
  assert.equal(stand.zustand, zustand, "bis zum Ende läuft das Abo weiter");
  assert.equal(stand.cancelAt, PERIODE.ende, "das Abo endet mit dem bezahlten Monat");
  assert.equal(stand.scheduledChange, null, "nach der Kündigung folgt kein anderer Tarif");
  assert.equal(stand.nextCharge, null, "nach der Kündigung wird nichts mehr abgebucht");
}

test("Kündigen: das Abo läuft bis zum Ende des bezahlten Monats, eine Bestätigungsmail, auch wenn Stripe die Kündigung danach meldet", async () => {
  const stripe = stripeMit({ abos: [abo()] });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
    await pruefeGekuendigtZumMonatsende(h);
    assert.equal(await gespeicherteKuendigung(h), true, "die Übersicht zeigt die Kündigung sofort");
    pruefeEineBestaetigung(h);

    assert.equal((await h.melde(stripeMeldetAbo(stripe))).status, 200);
    pruefeEineBestaetigung(h);
  });
});

test("Doppelklick auf Kündigen: beide Antworten melden Erfolg, eine Bestätigungsmail, ein späterer Klick ändert bei Stripe nichts mehr", async () => {
  const stripe = stripeMit({ abos: [abo()] });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await Promise.all([h.sende(KUENDIGEN), h.sende(KUENDIGEN)]), [ERLEDIGT, ERLEDIGT]);
    const bisher = stripe.schreibzugriffe().length;
    assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
    assert.equal(stripe.schreibzugriffe().length, bisher, "die Kündigung steht schon");
    await pruefeGekuendigtZumMonatsende(h);
    pruefeEineBestaetigung(h);
  });
});

for (const status of ["past_due", "unpaid"]) {
  test(`Kündigen bei offener Zahlung (${status}): wirkt genauso, die offene Monatsrechnung bleibt fällig`, async () => {
    const stripe = stripeMit({
      abos: [abo({ status, latest_invoice: MONATSRECHNUNG })],
      rechnungen: [rechnung({ id: MONATSRECHNUNG, status: "open" })],
    });
    await mitKunde({ stripe, kopie: { ...LAUFENDE_KOPIE, zustand: "zahlung_offen" } }, async (h) => {
      assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
      await pruefeGekuendigtZumMonatsende(h, { zustand: "zahlung_offen" });
      pruefeEineBestaetigung(h);
    });
    assert.equal(stripe.objekt(MONATSRECHNUNG).status, "open", "der genutzte Monat wird nicht erlassen");
  });
}

test("Pro mit vorgemerktem Wechsel zu Starter, Kündigen: der Wechsel ist weg, Pro läuft bis zum Ende des bezahlten Monats", async () => {
  await mitKunde({ stripe: proMitVorgemerktemStarter(), kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
    await pruefeGekuendigtZumMonatsende(h, { planSlug: "business" });
    pruefeEineBestaetigung(h);
  });
});

for (const { fall, kuendigungFaellt } of [
  { fall: "Stripe behält die Kündigung beim Lösen des Wechsels", kuendigungFaellt: false },
  { fall: "beim Lösen des Wechsels verschwindet auch die Kündigung", kuendigungFaellt: true },
]) {
  test(`Schon gekündigt, aber der Wechsel zu Starter ist noch vorgemerkt, Kündigen (${fall}): der Wechsel ist weg, die Kündigung gilt, keine zweite Mail`, async () => {
    const zeitplanLoesen = async (_adresse, _optionen, antworten) => {
      const antwort = await antworten();
      if (kuendigungFaellt) Object.assign(stripe.objekt(KUNDE.abo), { cancel_at_period_end: false, cancel_at: null });
      return antwort;
    };
    const stripe = proMitVorgemerktemStarter({ stoerung: { [STRIPE_AUFTRAG.ZEITPLAN_LOESEN]: zeitplanLoesen } });
    Object.assign(stripe.objekt(KUNDE.abo), GEKUENDIGT);
    await mitKunde({ stripe, kopie: { ...GEKUENDIGTE_KOPIE, planSlug: "business" } }, async (h) => {
      assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
      await pruefeGekuendigtZumMonatsende(h, { planSlug: "business" });
      assert.deepEqual(h.mails, []);
    });
    assert.equal(stripe.objekt(KUNDE.abo).schedule, null, "kein Zeitplan kann die Kündigung überschreiben");
  });
}

const lehntAb = async () => Response.json({ error: { type: "invalid_request_error", message: `abgelehnt ${KUNDE.stripe}` } }, { status: 400 });
const meldetFehler = async () => Response.json({ error: { message: `kaputt ${KUNDE.stripe}` } }, { status: 500 });

test("Der vorgemerkte Wechsel verschwindet bei Stripe, während der Kunde kündigt: die Kündigung gelingt trotzdem", async () => {
  const zeitplanSchonWeg = async () => {
    Object.assign(stripe.objekt(ZEITPLAN), { status: "released", subscription: null });
    stripe.objekt(KUNDE.abo).schedule = null;
    return lehntAb();
  };
  const stripe = proMitVorgemerktemStarter({ stoerung: { [STRIPE_AUFTRAG.ZEITPLAN_LOESEN]: zeitplanSchonWeg } });
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
    await pruefeGekuendigtZumMonatsende(h, { planSlug: "business" });
    pruefeEineBestaetigung(h);
  });
});

test("Stripe löst den vorgemerkten Wechsel nicht: 502, keine Mail, Pro und der Wechsel zu Starter bleiben", async () => {
  const stripe = proMitVorgemerktemStarter({ stoerung: { [STRIPE_AUFTRAG.ZEITPLAN_LOESEN]: lehntAb } });
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(KUENDIGEN), NICHT_VERFUEGBAR);
    const stand = await abonnement(h);
    assert.equal(stand.cancelAt, null);
    assert.deepEqual(stand.scheduledChange, { planSlug: "starter", at: PERIODE.ende });
    assert.deepEqual(h.mails, []);
  });
});

test("Stripe fällt nach dem Lösen des vorgemerkten Wechsels aus: 502 ohne Mail, der nächste Klick vollendet die Kündigung", async () => {
  const stoerung = { [STRIPE_AUFTRAG.ABO_AENDERN]: meldetFehler };
  await mitKunde({ stripe: proMitVorgemerktemStarter({ stoerung }), kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(KUENDIGEN), NICHT_VERFUEGBAR);
    assert.deepEqual(h.mails, []);
    delete stoerung[STRIPE_AUFTRAG.ABO_AENDERN];
    assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
    await pruefeGekuendigtZumMonatsende(h, { planSlug: "business" });
    pruefeEineBestaetigung(h);
  });
});

test("Offener, unbezahlter Wechsel zu Pro, Kündigen: die Wechselrechnung ist storniert, die Kündigung gilt", async () => {
  const stripe = mitOffenemWechsel();
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
    await pruefeGekuendigtZumMonatsende(h);
    pruefeEineBestaetigung(h);
  });
  assert.equal(stripe.objekt(WECHSELRECHNUNG).status, "void", "der Wechsel wird nicht mehr abgebucht");
});

const STORNO_SCHEITERT = [
  { fall: "gerade bezahlt", rechnungsstatus: "paid" },
  { fall: "Zahlung in Bearbeitung", stoerung: { [STRIPE_AUFTRAG.RECHNUNG_STORNIEREN]: lehntAb } },
  { fall: "Stripe meldet einen Fehler", stoerung: { [STRIPE_AUFTRAG.RECHNUNG_STORNIEREN]: meldetFehler } },
];

for (const { fall, ...aufbau } of STORNO_SCHEITERT) {
  test(`Wechselrechnung lässt sich nicht stornieren (${fall}): die Kündigung gilt trotzdem, eine Mail`, async () => {
    await mitKunde({ stripe: mitOffenemWechsel(aufbau) }, async (h) => {
      assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
      await pruefeGekuendigtZumMonatsende(h);
      pruefeEineBestaetigung(h);
    });
  });
}

test("Schon gekündigt, aber ein Wechsel zu Pro ist noch offen, Kündigen: die Wechselrechnung ist storniert, keine zweite Mail", async () => {
  const stripe = mitOffenemWechsel(GEKUENDIGT);
  await mitKunde({ stripe, kopie: GEKUENDIGTE_KOPIE }, async (h) => {
    assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
    await pruefeGekuendigtZumMonatsende(h);
    assert.deepEqual(h.mails, []);
  });
  assert.equal(stripe.objekt(WECHSELRECHNUNG).status, "void", "der Wechsel wird nicht mehr abgebucht");
});

test("Stripe fällt gleich nach der Kündigung aus: der Kunde bekommt Erfolg, die spätere Stripe-Meldung bringt die eine Mail", async () => {
  const stoerung = {
    [STRIPE_AUFRUF.ABO_LISTE]: (_adresse, _optionen, antworten) =>
      stripe.objekt(KUNDE.abo).cancel_at_period_end ? meldetFehler() : antworten(),
  };
  const stripe = stripeMit({ abos: [abo()], stoerung });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
    delete stoerung[STRIPE_AUFRUF.ABO_LISTE];
    assert.equal((await h.melde(stripeMeldetAbo(stripe))).status, 200);
    await pruefeGekuendigtZumMonatsende(h);
    pruefeEineBestaetigung(h);
  });
});

const VORGEMERKTE_KUENDIGUNGEN = [
  { fall: "zum Ende des bezahlten Monats", felder: GEKUENDIGT },
  { fall: "festes Enddatum", felder: { cancel_at: FOLGEPERIODE.ende }, kopie: { ...GEKUENDIGTE_KOPIE, endetAm: FOLGEPERIODE.ende } },
  {
    fall: "mit angehängtem Zeitplan",
    felder: { ...GEKUENDIGT, schedule: ZEITPLAN },
    objekte: [zeitplan([phase(STARTER, PERIODE)])],
  },
];

for (const { fall, felder, objekte, kopie = GEKUENDIGTE_KOPIE } of VORGEMERKTE_KUENDIGUNGEN) {
  test(`Kündigung zurücknehmen (${fall}): das Abo läuft weiter, die nächste Abbuchung steht wieder im Stand, eine Mail bestätigt die Rücknahme`, async () => {
    const stripe = stripeMit({ abos: [abo(felder)], objekte });
    await mitKunde({ stripe, kopie }, async (h) => {
      assert.deepEqual(await h.sende(ZURUECKNEHMEN), ERLEDIGT);
      const stand = await abonnement(h);
      assert.equal(stand.zustand, "aktiv");
      assert.equal(stand.planSlug, "starter");
      assert.equal(stand.cancelAt, null, "es gibt kein Ende mehr");
      assert.deepEqual(stand.nextCharge, { amountCents: STARTER_MIT_STEUER, currency: "eur", at: PERIODE.ende });
      assert.equal(await gespeicherteKuendigung(h), false, "die Übersicht zeigt keine Kündigung mehr");
      pruefeEineRuecknahme(h);
    });
    assert.deepEqual(stripe.verrechnungen, [], "das Zurücknehmen kostet nichts extra");
  });
}

const OHNE_KUENDIGUNG = [
  { fall: "laufendes Starter-Abo", stripe: () => stripeMit({ abos: [abo()] }), kopie: LAUFENDE_KOPIE, wechsel: null },
  {
    fall: "Pro mit vorgemerktem Wechsel zu Starter",
    stripe: proMitVorgemerktemStarter,
    kopie: PRO_KOPIE,
    wechsel: { planSlug: "starter", at: PERIODE.ende },
  },
];

for (const { fall, stripe: aufbauen, kopie, wechsel } of OHNE_KUENDIGUNG) {
  test(`Zurücknehmen ohne vorgemerkte Kündigung (${fall}): Erfolg, bei Stripe ändert sich nichts`, async () => {
    const stripe = aufbauen();
    await mitKunde({ stripe, kopie }, async (h) => {
      assert.deepEqual(await h.sende(ZURUECKNEHMEN), ERLEDIGT);
      assert.deepEqual((await abonnement(h)).scheduledChange, wechsel);
    });
    assert.deepEqual(stripe.schreibzugriffe(), []);
  });
}

const BEIDE_AUFTRAEGE = [
  { auftrag: "Kündigen", pfad: KUENDIGEN, felder: {}, kopie: LAUFENDE_KOPIE },
  { auftrag: "Zurücknehmen", pfad: ZURUECKNEHMEN, felder: GEKUENDIGT, kopie: GEKUENDIGTE_KOPIE },
];

const GESPERRT = { kontoStatus: "suspended", kopie: { zustand: "ohne_abo" } };
const NICHT_MOEGLICH = [
  { fall: "nie bei Stripe gewesen", abos: [], kunde: { ...GESPERRT, kundeBeiStripe: false }, error: "no_customer" },
  { fall: "kein Abo", abos: [], kunde: GESPERRT, error: "no_subscription" },
  { fall: "erste Zahlung nie abgeschlossen", abos: [abo({ status: "incomplete" })], kunde: GESPERRT, error: "no_subscription" },
  {
    fall: "Abo beendet",
    abos: [abo({ status: "canceled", ended_at: PERIODE.beginn })],
    kunde: { kontoStatus: "suspended", kopie: { ...LAUFENDE_KOPIE, zustand: "beendet" } },
    error: "no_subscription",
  },
  { fall: "zwei laufende Abos", abos: [abo(), abo({ id: "sub_zweites", preis: PRO })], error: "subscription_unclear" },
];

for (const { auftrag, pfad, felder, kopie } of BEIDE_AUFTRAEGE) {
  for (const { fall, abos, kunde, error } of NICHT_MOEGLICH) {
    test(`${auftrag}, ${fall}: 409 ${error}, bei Stripe ändert sich nichts, keine Mail`, async () => {
      const stripe = stripeMit({ abos });
      await mitKunde({ stripe, ...kunde }, async (h) => {
        assert.deepEqual(await h.sende(pfad), { status: 409, body: { error } });
        assert.deepEqual(h.mails, []);
      });
      assert.deepEqual(stripe.schreibzugriffe(), []);
    });
  }

  for (const aufruf of [STRIPE_AUFRUF.ABO_LISTE, STRIPE_AUFRUF.ABO, STRIPE_AUFTRAG.ABO_AENDERN]) {
    const nachAusfall = async (stoerung, ausloesen) => {
      const stripe = stripeMit({ abos: [abo(felder)], stoerung: { [aufruf]: stoerung } });
      await mitKunde({ stripe, kopie }, async (h) => {
        await ausloesen(async () => assert.deepEqual(await h.sende(pfad), NICHT_VERFUEGBAR));
        assert.equal(await gespeicherteKuendigung(h), kopie.cancelAtPeriodEnd, "der angezeigte Zustand bleibt");
        assert.deepEqual(h.mails, []);
      });
    };

    test(`${auftrag}, Stripe meldet einen Fehler (${aufruf}): 502 ohne Rohantwort, der angezeigte Zustand bleibt, keine Mail`, () =>
      nachAusfall(meldetFehler, (lauf) => lauf()));

    test(`${auftrag}, Stripe antwortet nicht (${aufruf}): 502 nach der Frist, der angezeigte Zustand bleibt, keine Mail`, () =>
      nachAusfall(antwortetNie, mitKurzerFrist));
  }

  test(`${auftrag}: fremde Kennungen in der Anfrage haben keine Wirkung, geändert wird nur das eigene Abo`, async () => {
    const fremdesAbo = abo({ ...felder, id: FREMD.abo, customer: FREMD.kunde });
    const stripe = stripeMit({ abos: [abo(felder), fremdesAbo], objekte: [{ ...stripeKunde(), id: FREMD.kunde }] });
    const fremd = { customer: FREMD.kunde, customerId: FREMD.kunde, subscription: FREMD.abo, subscriptionId: FREMD.abo };
    await mitKunde({ stripe, kopie }, async (h) => {
      assert.deepEqual(await h.sende(`${pfad}?${new URLSearchParams(fremd)}`, { body: fremd }), ERLEDIGT);
    });
    assert.deepEqual(stripe.objekt(FREMD.abo), fremdesAbo, "das fremde Abo bleibt, wie es war");
    assert.notEqual(stripe.objekt(KUNDE.abo).cancel_at_period_end, fremdesAbo.cancel_at_period_end, "das eigene Abo ist geändert");
  });

  test(`${auftrag} ohne Anmeldung: 401 und kein Stripe-Aufruf`, async () => {
    const stripe = stripeMit({ abos: [abo(felder)] });
    await mitKunde({ stripe, kopie }, async ({ sende }) => {
      assert.equal((await sende(pfad, { angemeldet: false })).status, 401);
    });
    assert.deepEqual(stripe.aufrufe, []);
  });

  const ERGEBNISSE = [
    { ergebnis: "done", stripe: () => stripeMit({ abos: [abo(felder)] }) },
    { ergebnis: "no_subscription", stripe: () => stripeMit({ abos: [] }) },
    { ergebnis: "billing_unavailable", stripe: () => stripeMit({ abos: [abo(felder)], stoerung: { [STRIPE_AUFTRAG.ABO_AENDERN]: meldetFehler } }) },
  ];

  for (const { ergebnis, stripe } of ERGEBNISSE) {
    test(`${auftrag} mit Ergebnis ${ergebnis}: das Protokoll nennt genau einmal Auftrag, Kunde und Ergebnis`, async () => {
      await mitKunde({ stripe: stripe(), kopie }, async (h) => {
        await h.sende(pfad);
        const eintraege = h.protokoll.filter((zeile) => zeile.includes("outcome="));
        assert.equal(eintraege.length, 1, `ein Eintrag mit outcome=, Protokoll: ${JSON.stringify(h.protokoll)}`);
        assert.match(eintraege[0], new RegExp(`\\boutcome=${ergebnis}\\b`));
        assert.match(eintraege[0], new RegExp(`\\btenant=${KUNDE.tenant}(\\s|$)`));
        assert.match(eintraege[0], new RegExp(pfad.split("/").at(-1)), "der Eintrag nennt den Auftrag");
      });
    });
  }
}

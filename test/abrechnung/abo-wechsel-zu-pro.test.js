import assert from "node:assert/strict";
import { test } from "node:test";
import { format } from "node:util";

import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import {
  FOLGEPERIODE,
  FREMD,
  LAUFENDE_KOPIE,
  PERIODE,
  PRO,
  STARTER,
  STARTER_MIT_STEUER,
  VORPERIODE,
  ZEITPLAN,
  abo,
  mitKunde,
  stripeKunde,
  stripeMit,
  zeitplan,
} from "../helpers/abo-verwalten-bestand.js";
import { KUNDE, MINUTEN } from "../helpers/abo-verwalten-server.js";
import { STRIPE_AUFRUF, STRIPE_AUFTRAG, STRIPE_ZAHLUNGSAUFRUF, phase, posten } from "../helpers/stripe-mit-gedaechtnis.js";
import { ZAHLUNG } from "../helpers/stripe-wechsel-zahlung.js";

const STAND = "/api/self-service/billing/subscription";
const VORSCHAU = `${STAND}/upgrade-preview`;
const AUFTRAG = `${STAND}/upgrade`;
const KUENDIGEN = `${STAND}/cancel`;
const KAUF = "/api/self-service/billing/setup-checkout";
const UEBERSICHT = "/api/self-service/state";

const ERLEDIGT = { status: 200, body: { status: "done" } };
const LAEUFT_NOCH = { status: 200, body: { status: "processing" } };
const ABGELEHNT = { status: 402, body: { error: "payment_failed" } };
const NICHT_VERFUEGBAR = { status: 502, body: { error: "billing_unavailable" } };
const NICHT_MOEGLICH = { status: 409, body: { error: "upgrade_not_possible" } };
const VORSCHAU_ABGELAUFEN = { status: 409, body: { error: "preview_expired" } };

const JETZT = 1782907200;
const MINUTE = 60;
const VIERTELSTUNDE = 15 * MINUTE;
const ZAHLUNGSFRIST_MS = 30_000;
const PRO_KOPIE = Object.freeze({ ...LAUFENDE_KOPIE, planSlug: "business" });
const GEKUENDIGT = Object.freeze({ cancel_at_period_end: true, cancel_at: PERIODE.ende });
const GEKUENDIGTE_KOPIE = Object.freeze({ ...LAUFENDE_KOPIE, cancelAtPeriodEnd: true, endetAm: PERIODE.ende });

const betragJeSekunde = (zeitpunkt) => ({ total: zeitpunkt - JETZT + 2000, amount_due: zeitpunkt - JETZT + 1900 });
const stripeMitStarter = ({ felder, ...rest } = {}) => stripeMit({ abos: [abo(felder)], wechselBetrag: betragJeSekunde, ...rest });

const haltUhrAn = (t, sekunde = JETZT) => t.mock.timers.enable({ apis: ["Date"], now: sekunde * 1000 });
const spaeter = (t, sekunden) => t.mock.timers.tick(sekunden * 1000);

const beauftrage = (h, prorationDate) => h.sende(AUFTRAG, { body: { prorationDate } });

async function zeigeVorschau({ hole }) {
  const { status, body } = await hole(VORSCHAU);
  assert.equal(status, 200, `der Kunde sieht den Betrag, Antwort: ${JSON.stringify(body)}`);
  return body;
}

async function wechsle(h) {
  const { prorationDate } = await zeigeVorschau(h);
  return { prorationDate, antwort: await beauftrage(h, prorationDate) };
}

const bezahlt = (stripe) => stripe.wechselrechnungen().filter(({ status }) => status === "paid").map(({ amount_paid }) => amount_paid);
const rechnungsstatus = (stripe) => stripe.wechselrechnungen().map(({ status }) => status);

async function pruefeTarif(h, tarif) {
  const { status, body } = await h.hole(STAND);
  assert.equal(status, 200, `der Kunde bekommt den Stand seines Abos, Antwort: ${JSON.stringify(body)}`);
  assert.equal(body.subscription.planSlug, tarif, "Tarif im Stand");
  assert.equal(body.subscription.zustand, "aktiv", "das Abo läuft");
  const uebersicht = (await h.hole(UEBERSICHT)).body;
  assert.equal(uebersicht.subscription.planSlug, tarif, "Tarif in der Übersicht");
  assert.equal(uebersicht.quota.includedMinutes, MINUTEN[tarif], "Minuten, die der Kunde telefonieren darf");
}

const giltPro = (h) => pruefeTarif(h, "business");
const giltStarter = (h) => pruefeTarif(h, "starter");

async function stripeMeldetAbo(h, stripe) {
  const ereignis = { id: "evt_abo_geaendert", type: "customer.subscription.updated", created: JETZT, data: { object: stripe.objekt(KUNDE.abo) } };
  assert.equal((await h.melde(ereignis)).status, 200, "Hermes nimmt die Stripe-Meldung an");
}

function verlangtFreigabe({ status, body }) {
  assert.equal(status, 200, `Antwort: ${JSON.stringify(body)}`);
  assert.equal(body.status, "requires_action", "der Kunde muss bei seiner Bank freigeben");
  assert.ok(body.clientSecret, "die Seite bekommt, was Stripe.js für die Freigabe braucht");
  assert.deepEqual(Object.keys(body).sort(), ["clientSecret", "status"]);
  return body.clientSecret;
}

function schreibtMit(t) {
  const zeilen = [];
  for (const art of ["log", "info", "warn", "error", "debug"]) {
    t.mock.method(console, art, (...teile) => zeilen.push(format(...teile)));
  }
  return zeilen;
}

const meldetFehler = async () => Response.json({ error: { message: `kaputt ${KUNDE.stripe}` } }, { status: 500 });
const lehntAb = async () => Response.json({ error: { type: "invalid_request_error", message: `abgelehnt ${KUNDE.stripe}` } }, { status: 400 });

test("Wechsel zu Pro: abgebucht wird genau der angezeigte Betrag, danach gibt es ein Abo mit einem Posten und die Minuten von Pro", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitStarter();
  await mitKunde({ stripe }, async (h) => {
    const gezeigt = await zeigeVorschau(h);
    spaeter(t, 5 * MINUTE);
    assert.deepEqual(await beauftrage(h, gezeigt.prorationDate), ERLEDIGT);
    assert.deepEqual(bezahlt(stripe), [gezeigt.amountCents], "auch fünf Minuten später gilt der angezeigte Betrag");
    await giltPro(h);
  });
  const { status, items } = stripe.objekt(KUNDE.abo);
  assert.equal(status, "active");
  assert.deepEqual(items.data.map(({ id, price }) => [id, price.id]), [["si_kunde", PRO.id]], "Pro ersetzt Starter, statt dazuzukommen");
});

test("Pro gilt schon: Erfolg ohne Abbuchung, auch mit einer alten Vorschau", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitStarter({ felder: { preis: PRO } });
  await mitKunde({ stripe, kopie: PRO_KOPIE }, async (h) => {
    assert.deepEqual(await beauftrage(h, JETZT - 2 * VIERTELSTUNDE), ERLEDIGT);
    await giltPro(h);
  });
  assert.deepEqual(stripe.schreibzugriffe(), []);
});

const ersterStarterMonat = (stoerung) =>
  stripeMitStarter({
    felder: { schedule: ZEITPLAN },
    objekte: [zeitplan([phase(PRO, { beginn: VORPERIODE, ende: PERIODE.beginn }), phase(STARTER, PERIODE)], 1)],
    naechsterBetrag: { [KUNDE.abo]: { amount_due: STARTER_MIT_STEUER }, [ZEITPLAN]: { amount_due: STARTER_MIT_STEUER } },
    stoerung,
  });

test("Erster Starter-Monat nach einem Wechsel von Pro: der alte Zeitplan ist gelöst, Pro gilt", async (t) => {
  haltUhrAn(t);
  const stripe = ersterStarterMonat();
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual((await wechsle(h)).antwort, ERLEDIGT);
    await giltPro(h);
  });
  assert.equal(stripe.objekt(KUNDE.abo).schedule, null, "kein Zeitplan kann Pro später überschreiben");
});

test("Stripe löst den alten Zeitplan nicht: 502, keine Abbuchung, Starter bleibt", async (t) => {
  haltUhrAn(t);
  const stripe = ersterStarterMonat({ [STRIPE_AUFTRAG.ZEITPLAN_LOESEN]: lehntAb });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual((await wechsle(h)).antwort, NICHT_VERFUEGBAR);
    await giltStarter(h);
  });
  assert.deepEqual(stripe.wechselrechnungen(), []);
});

test("Karte abgelehnt: 402, Starter läuft weiter, keine offene Rechnung und keine Mail; ein zweiter Versuch mit neuer Vorschau gelingt", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitStarter({ zahlungen: [ZAHLUNG.ABGELEHNT, ZAHLUNG.GELINGT] });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual((await wechsle(h)).antwort, ABGELEHNT);
    await giltStarter(h);
    assert.deepEqual(rechnungsstatus(stripe), ["void"], "eine später hinterlegte Karte bezahlt den alten Wechsel nicht");
    assert.deepEqual(h.mails, []);

    spaeter(t, MINUTE);
    const gezeigt = await zeigeVorschau(h);
    assert.deepEqual(await beauftrage(h, gezeigt.prorationDate), ERLEDIGT);
    assert.deepEqual(bezahlt(stripe), [gezeigt.amountCents]);
    await giltPro(h);
  });
});

test("Karte abgelehnt, derselbe Auftrag kommt noch einmal: wieder 402, kein zweiter Zahlungsversuch", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitStarter({ zahlungen: [ZAHLUNG.ABGELEHNT, ZAHLUNG.GELINGT] });
  await mitKunde({ stripe }, async (h) => {
    const { prorationDate } = await wechsle(h);
    assert.deepEqual(await beauftrage(h, prorationDate), ABGELEHNT);
    await giltStarter(h);
  });
  assert.deepEqual(rechnungsstatus(stripe), ["void"]);
});

test("Karte abgelehnt und die Rechnung lässt sich nicht stornieren: trotzdem 402, ein neuer Versuch ersetzt sie und bucht einmal ab", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitStarter({
    zahlungen: [ZAHLUNG.ABGELEHNT, ZAHLUNG.GELINGT],
    stoerung: { [STRIPE_AUFTRAG.RECHNUNG_STORNIEREN]: meldetFehler },
  });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual((await wechsle(h)).antwort, ABGELEHNT);
    await giltStarter(h);
    spaeter(t, MINUTE);
    assert.deepEqual((await wechsle(h)).antwort, ERLEDIGT);
    await giltPro(h);
  });
  assert.deepEqual(rechnungsstatus(stripe), ["void", "paid"]);
});

test("Bank verlangt Freigabe: bis zur Zahlung gilt Starter, nach Freigabe und Stripe-Meldung Pro", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitStarter({ zahlungen: [ZAHLUNG.FREIGABE] });
  await mitKunde({ stripe }, async (h) => {
    const freigabe = verlangtFreigabe((await wechsle(h)).antwort);
    await giltStarter(h);
    assert.deepEqual(rechnungsstatus(stripe), ["open"], "der Kunde kann die Zahlung noch freigeben");

    stripe.zahlungAbschliessen(freigabe);
    await stripeMeldetAbo(h, stripe);
    await giltPro(h);
    assert.equal(bezahlt(stripe).length, 1);
  });
});

test("Derselbe Auftrag während der offenen Freigabe: dieselbe Zahlung bleibt gültig", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitStarter({ zahlungen: [ZAHLUNG.FREIGABE] });
  await mitKunde({ stripe }, async (h) => {
    const { prorationDate, antwort } = await wechsle(h);
    const freigabe = verlangtFreigabe(antwort);
    spaeter(t, MINUTE);
    assert.equal(verlangtFreigabe(await beauftrage(h, prorationDate)), freigabe);
    assert.deepEqual(rechnungsstatus(stripe), ["open"]);

    stripe.zahlungAbschliessen(freigabe);
    assert.deepEqual(await beauftrage(h, prorationDate), ERLEDIGT, "nach der Freigabe meldet derselbe Auftrag Erfolg");
    await giltPro(h);
    assert.equal(bezahlt(stripe).length, 1);
  });
});

test("Neue Vorschau während der offenen Freigabe: nur noch die neue Zahlung lässt sich freigeben", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitStarter({ zahlungen: [ZAHLUNG.FREIGABE] });
  await mitKunde({ stripe }, async (h) => {
    verlangtFreigabe((await wechsle(h)).antwort);
    spaeter(t, MINUTE);
    const gezeigt = await zeigeVorschau(h);
    const freigabe = verlangtFreigabe(await beauftrage(h, gezeigt.prorationDate));
    assert.deepEqual(rechnungsstatus(stripe), ["void", "open"]);
    stripe.zahlungAbschliessen(freigabe);
    assert.deepEqual(bezahlt(stripe), [gezeigt.amountCents]);
  });
});

test("Doppelklick auf den Wechsel: beide Antworten melden Erfolg, eine Abbuchung", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitStarter();
  await mitKunde({ stripe }, async (h) => {
    const { prorationDate, amountCents } = await zeigeVorschau(h);
    const antworten = await Promise.all([beauftrage(h, prorationDate), beauftrage(h, prorationDate)]);
    assert.deepEqual(antworten, [ERLEDIGT, ERLEDIGT]);
    assert.deepEqual(bezahlt(stripe), [amountCents]);
    await giltPro(h);
  });
});

test("Zwei Fenster mit verschiedenen Vorschauen beauftragen gleichzeitig: eine Abbuchung", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitStarter();
  await mitKunde({ stripe }, async (h) => {
    const erstes = await zeigeVorschau(h);
    spaeter(t, MINUTE);
    const zweites = await zeigeVorschau(h);
    const antworten = await Promise.all([beauftrage(h, erstes.prorationDate), beauftrage(h, zweites.prorationDate)]);
    assert.deepEqual(antworten, [ERLEDIGT, ERLEDIGT]);
    assert.equal(bezahlt(stripe).length, 1);
    await giltPro(h);
  });
});

const UNFERTIGE_ZAHLUNGEN = [
  { fall: "die Zahlung läuft noch", ausgang: ZAHLUNG.LAEUFT, rechnung: "open" },
  { fall: "die Rechnung ist bezahlt, das Abo zeigt noch Starter", ausgang: ZAHLUNG.ABO_HINKT_NACH, rechnung: "paid" },
];

for (const { fall, ausgang, rechnung } of UNFERTIGE_ZAHLUNGEN) {
  test(`Wechsel zu Pro, ${fall}: „processing“, auch ein neuer Auftrag löst keine zweite Zahlung aus, nach der Stripe-Meldung gilt Pro`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitStarter({ zahlungen: [ausgang] });
    await mitKunde({ stripe }, async (h) => {
      const { prorationDate, antwort } = await wechsle(h);
      assert.deepEqual(antwort, LAEUFT_NOCH);
      await giltStarter(h);
      assert.deepEqual(await beauftrage(h, prorationDate), LAEUFT_NOCH, "derselbe Auftrag noch einmal");
      spaeter(t, MINUTE);
      assert.deepEqual((await wechsle(h)).antwort, LAEUFT_NOCH, "ein Auftrag mit neuer Vorschau");
      assert.deepEqual(rechnungsstatus(stripe), [rechnung], "eine Rechnung, nicht storniert");

      stripe.zahlungAbschliessen();
      await stripeMeldetAbo(h, stripe);
      await giltPro(h);
      assert.equal(bezahlt(stripe).length, 1);
    });
  });
}

for (const [fall, body] of [
  ["fehlt", {}],
  ["ist leer", { prorationDate: null }],
  ["ist Text", { prorationDate: "gestern" }],
  ["ist keine ganze Zahl", { prorationDate: JETZT - 0.5 }],
]) {
  test(`Wechsel zu Pro, der Zeitpunkt der Vorschau ${fall}: 400, bei Stripe ändert sich nichts`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitStarter();
    await mitKunde({ stripe }, async (h) => {
      assert.equal((await h.sende(AUFTRAG, { body })).status, 400);
    });
    assert.deepEqual(stripe.schreibzugriffe(), []);
  });
}

const NEUE_PERIODE = Object.freeze({ beginn: JETZT - 5 * MINUTE, ende: PERIODE.ende });
const UNGUELTIGE_ZEITPUNKTE = [
  { fall: "in der Zukunft", zeitpunkt: JETZT + 1 },
  { fall: "in Millisekunden", zeitpunkt: JETZT * 1000 },
  { fall: "älter als 15 Minuten", zeitpunkt: JETZT - VIERTELSTUNDE - 1 },
  { fall: "aus der vorigen Periode", zeitpunkt: NEUE_PERIODE.beginn - 1, periode: NEUE_PERIODE },
];

for (const { fall, zeitpunkt, periode = PERIODE } of UNGUELTIGE_ZEITPUNKTE) {
  test(`Wechsel zu Pro, Zeitpunkt ${fall}: 409 preview_expired, bei Stripe ändert sich nichts`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitStarter({
      felder: { periode, schedule: ZEITPLAN },
      objekte: [zeitplan([phase(PRO, { beginn: VORPERIODE, ende: periode.beginn }), phase(STARTER, periode)], 1)],
    });
    await mitKunde({ stripe }, async (h) => {
      assert.deepEqual(await beauftrage(h, zeitpunkt), VORSCHAU_ABGELAUFEN);
    });
    assert.deepEqual(stripe.schreibzugriffe(), []);
  });
}

for (const { fall, zeitpunkt, periode } of [
  { fall: "genau 15 Minuten alt", zeitpunkt: JETZT - VIERTELSTUNDE },
  { fall: "genau zu Beginn der laufenden Periode", zeitpunkt: NEUE_PERIODE.beginn, periode: NEUE_PERIODE },
]) {
  test(`Wechsel zu Pro, Vorschau ${fall}: gilt noch`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitStarter({ felder: { periode } });
    await mitKunde({ stripe }, async (h) => {
      assert.deepEqual(await beauftrage(h, zeitpunkt), ERLEDIGT);
    });
    assert.deepEqual(bezahlt(stripe), [betragJeSekunde(zeitpunkt).amount_due]);
  });
}

const zweiPosten = { object: "list", data: [posten(STARTER, { periode: PERIODE }), posten({ ...PRO, id: "price_zusatz" }, { id: "si_zusatz", periode: PERIODE })] };
const GESPERRT = { kontoStatus: "suspended", kopie: { zustand: "ohne_abo" } };
const konflikt = (error) => ({ status: 409, body: { error } });
const KEIN_WECHSEL = [
  { fall: "Zahlung offen (past_due)", abos: [abo({ status: "past_due" })], antwort: NICHT_MOEGLICH },
  { fall: "Zahlung offen (unpaid)", abos: [abo({ status: "unpaid" })], antwort: NICHT_MOEGLICH },
  { fall: "Abo mit zwei Posten", abos: [abo({ items: zweiPosten })], antwort: NICHT_MOEGLICH },
  { fall: "nie bei Stripe gewesen", abos: [], kunde: { ...GESPERRT, kundeBeiStripe: false }, antwort: konflikt("no_customer") },
  { fall: "kein Abo", abos: [], kunde: GESPERRT, antwort: konflikt("no_subscription") },
  { fall: "zwei laufende Abos", abos: [abo(), abo({ id: "sub_zweites", preis: PRO })], antwort: konflikt("subscription_unclear") },
];

const MIT_VORMERKUNG = [
  { fall: "Starter mit Kündigung zum Ende des bezahlten Monats", abos: [abo(GEKUENDIGT)], kunde: { kopie: GEKUENDIGTE_KOPIE }, antwort: NICHT_MOEGLICH },
  { fall: "Starter mit Kündigung zu festem Datum", abos: [abo({ cancel_at: FOLGEPERIODE.ende })], kunde: { kopie: { ...GEKUENDIGTE_KOPIE, endetAm: FOLGEPERIODE.ende } }, antwort: NICHT_MOEGLICH },
  { fall: "Pro mit vorgemerkter Kündigung", abos: [abo({ preis: PRO, ...GEKUENDIGT })], kunde: { kopie: { ...GEKUENDIGTE_KOPIE, planSlug: "business" } }, antwort: NICHT_MOEGLICH },
  {
    fall: "Pro mit vorgemerktem Wechsel zu Starter",
    abos: [abo({ preis: PRO, schedule: ZEITPLAN })],
    objekte: [zeitplan([phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)])],
    kunde: { kopie: PRO_KOPIE },
    antwort: NICHT_MOEGLICH,
  },
];

for (const { fall, kunde, antwort, ...bestand } of [...KEIN_WECHSEL, ...MIT_VORMERKUNG]) {
  test(`Wechsel zu Pro, ${fall}: 409 ${antwort.body.error}, bei Stripe ändert sich nichts`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitStarter(bestand);
    await mitKunde({ stripe, ...kunde }, async (h) => {
      assert.deepEqual(await beauftrage(h, JETZT), antwort);
      assert.deepEqual(h.mails, []);
    });
    assert.deepEqual(stripe.schreibzugriffe(), []);
  });
}

for (const aufruf of [STRIPE_AUFRUF.ABO_LISTE, STRIPE_AUFRUF.ABO, STRIPE_AUFTRAG.TARIF_WECHSELN]) {
  const nachAusfall = async (t, stoerung, ausloesen) => {
    haltUhrAn(t);
    const stoerungen = { [aufruf]: stoerung };
    const stripe = stripeMitStarter({ stoerung: stoerungen });
    await mitKunde({ stripe }, async (h) => {
      await ausloesen(async () => assert.deepEqual(await beauftrage(h, JETZT), NICHT_VERFUEGBAR));
      delete stoerungen[aufruf];
      await giltStarter(h);
      assert.deepEqual(h.mails, []);
    });
    assert.deepEqual(stripe.wechselrechnungen(), []);
  };

  test(`Wechsel zu Pro, Stripe meldet einen Fehler (${aufruf}): 502 ohne Rohantwort, Starter bleibt`, (t) => nachAusfall(t, meldetFehler, (lauf) => lauf()));

  test(`Wechsel zu Pro, Stripe antwortet nicht (${aufruf}): 502 nach der Frist, Starter bleibt`, (t) => nachAusfall(t, antwortetNie, mitKurzerFrist));
}

test("Stripe bucht ab, aber die Antwort kommt nicht an: 502, derselbe Auftrag noch einmal meldet Erfolg ohne zweite Zahlung", async (t) => {
  haltUhrAn(t);
  const stoerung = {
    [STRIPE_AUFTRAG.TARIF_WECHSELN]: async (adresse, optionen, antworten) => {
      await antworten();
      return antwortetNie(adresse, optionen);
    },
  };
  const stripe = stripeMitStarter({ stoerung });
  await mitKunde({ stripe }, async (h) => {
    const fristen = await mitKurzerFrist(async () => assert.deepEqual(await beauftrage(h, JETZT), NICHT_VERFUEGBAR));
    assert.equal(Math.max(...fristen), ZAHLUNGSFRIST_MS, "eine Zahlung darf länger dauern als andere Aufrufe");
    delete stoerung[STRIPE_AUFTRAG.TARIF_WECHSELN];
    assert.deepEqual(await beauftrage(h, JETZT), ERLEDIGT);
    await giltPro(h);
  });
  assert.equal(bezahlt(stripe).length, 1);
});

test("Der erste Auftrag ist bei Stripe noch unterwegs, während der zweite eintrifft: eine Abbuchung", async (t) => {
  haltUhrAn(t);
  let ersterAuftrag = null;
  const stoerung = {
    [STRIPE_AUFTRAG.TARIF_WECHSELN]: async (adresse, optionen, antworten) => {
      if (!ersterAuftrag) {
        ersterAuftrag = antworten;
        return antwortetNie(adresse, optionen);
      }
      await ersterAuftrag();
      return antworten();
    },
  };
  const stripe = stripeMitStarter({ stoerung });
  await mitKunde({ stripe }, async (h) => {
    await mitKurzerFrist(async () => assert.deepEqual(await beauftrage(h, JETZT), NICHT_VERFUEGBAR));
    assert.deepEqual(await beauftrage(h, JETZT), ERLEDIGT);
    await giltPro(h);
  });
  assert.equal(stripe.wechselrechnungen().length, 1);
});

const nachDemWechsel = (stripe) => (_adresse, _optionen, antworten) => (stripe().wechselrechnungen().length > 0 ? meldetFehler() : antworten());

test("Stripe fällt gleich nach der Abbuchung aus: 502 statt einer geratenen Antwort, derselbe Auftrag noch einmal meldet Erfolg ohne zweite Zahlung", async (t) => {
  haltUhrAn(t);
  const ausfall = nachDemWechsel(() => stripe);
  const stoerung = { [STRIPE_AUFRUF.ABO_LISTE]: ausfall, [STRIPE_AUFRUF.ABO]: ausfall };
  const stripe = stripeMitStarter({ stoerung });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await beauftrage(h, JETZT), NICHT_VERFUEGBAR);
    for (const aufruf of Object.keys(stoerung)) delete stoerung[aufruf];
    assert.deepEqual(await beauftrage(h, JETZT), ERLEDIGT);
    await giltPro(h);
  });
  assert.equal(bezahlt(stripe).length, 1);
});

test("Hermes kann den Ausgang der Zahlung nicht lesen: 502, die Rechnung bleibt offen, derselbe Auftrag bringt danach die Freigabe", async (t) => {
  haltUhrAn(t);
  const stoerung = { [STRIPE_ZAHLUNGSAUFRUF.RECHNUNG]: meldetFehler, [STRIPE_ZAHLUNGSAUFRUF.ZAHLUNG]: meldetFehler };
  const stripe = stripeMitStarter({ zahlungen: [ZAHLUNG.FREIGABE], stoerung });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await beauftrage(h, JETZT), NICHT_VERFUEGBAR);
    assert.deepEqual(rechnungsstatus(stripe), ["open"]);
    for (const aufruf of Object.keys(stoerung)) delete stoerung[aufruf];
    stripe.zahlungAbschliessen(verlangtFreigabe(await beauftrage(h, JETZT)));
  });
  assert.equal(bezahlt(stripe).length, 1);
});

test("Stripe lehnt den Wechsel als unzulässig ab, etwa wegen der Zahlungsart: 409 upgrade_rejected ohne Rohantwort, Starter bleibt", async (t) => {
  haltUhrAn(t);
  await mitKunde({ stripe: stripeMitStarter({ stoerung: { [STRIPE_AUFTRAG.TARIF_WECHSELN]: lehntAb } }) }, async (h) => {
    assert.deepEqual(await beauftrage(h, JETZT), konflikt("upgrade_rejected"));
    await giltStarter(h);
  });
});

const FREIGABE_IM_FEHLER = "pi_im_fehler_secret_erfunden";
const kartenfehler = async () =>
  Response.json(
    {
      error: {
        type: "card_error",
        code: "card_declined",
        decline_code: "insufficient_funds",
        message: "Your card has insufficient funds.",
        payment_intent: { id: "pi_im_fehler", client_secret: FREIGABE_IM_FEHLER, status: "requires_payment_method" },
      },
    },
    { status: 402 },
  );

test("Stripe beantwortet den Wechsel mit einem Kartenfehler: 402, Starter bleibt, die Freigabekennung steht weder in Antwort noch Log noch Protokoll", async (t) => {
  haltUhrAn(t);
  const log = schreibtMit(t);
  await mitKunde({ stripe: stripeMitStarter({ stoerung: { [STRIPE_AUFTRAG.TARIF_WECHSELN]: kartenfehler } }) }, async (h) => {
    assert.deepEqual(await beauftrage(h, JETZT), ABGELEHNT);
    await giltStarter(h);
    assert.doesNotMatch([...log, ...h.protokoll].join("\n"), new RegExp(FREIGABE_IM_FEHLER));
  });
});

const keineOffeneBezahlseite = { object: "list", data: [], has_more: false };
const stripeImKauf = () => ({
  fetchAttrappe: async (_adresse, { method = "GET" } = {}) => (method === "GET" ? Response.json(keineOffeneBezahlseite) : kartenfehler()),
});
const ANDERE_AUFTRAEGE = [
  { auftrag: "Kündigen", pfad: KUENDIGEN, stripe: () => stripeMitStarter({ stoerung: { [STRIPE_AUFTRAG.ABO_AENDERN]: kartenfehler } }) },
  { auftrag: "Kauf", pfad: KAUF, body: { plan: "starter" }, stripe: stripeImKauf, kunde: GESPERRT },
];

for (const { auftrag, pfad, body, kunde, stripe } of ANDERE_AUFTRAEGE) {
  test(`${auftrag}, Stripe meldet einen Kartenfehler: das Log nennt den Grund, aber nie die Freigabekennung`, async (t) => {
    const log = schreibtMit(t);
    await mitKunde({ stripe: stripe(), ...kunde }, async (h) => {
      assert.deepEqual(await h.sende(pfad, { body }), NICHT_VERFUEGBAR);
      const alles = [...log, ...h.protokoll].join("\n");
      assert.match(alles, /card_declined/);
      assert.doesNotMatch(alles, new RegExp(FREIGABE_IM_FEHLER));
    });
  });
}

const ERGEBNISSE = [
  { ergebnis: "done", aufbau: {} },
  { ergebnis: "requires_action", aufbau: { zahlungen: [ZAHLUNG.FREIGABE] } },
  { ergebnis: "processing", aufbau: { zahlungen: [ZAHLUNG.LAEUFT] } },
  { ergebnis: "payment_failed", aufbau: { zahlungen: [ZAHLUNG.ABGELEHNT] } },
  { ergebnis: "upgrade_not_possible", aufbau: { felder: GEKUENDIGT } },
  { ergebnis: "billing_unavailable", aufbau: { stoerung: { [STRIPE_AUFTRAG.TARIF_WECHSELN]: meldetFehler } } },
];

for (const { ergebnis, aufbau } of ERGEBNISSE) {
  test(`Wechsel zu Pro mit Ergebnis ${ergebnis}: das Protokoll nennt genau einmal Auftrag, Kunde und Ergebnis, nie die Freigabekennung`, async (t) => {
    haltUhrAn(t);
    const log = schreibtMit(t);
    const stripe = stripeMitStarter(aufbau);
    await mitKunde({ stripe }, async (h) => {
      await beauftrage(h, JETZT);
      const eintraege = h.protokoll.filter((zeile) => zeile.includes("outcome="));
      assert.equal(eintraege.length, 1, `ein Eintrag mit outcome=, Protokoll: ${JSON.stringify(h.protokoll)}`);
      assert.match(eintraege[0], new RegExp(`\\boutcome=${ergebnis}\\b`));
      assert.match(eintraege[0], new RegExp(`\\btenant=${KUNDE.tenant}(\\s|$)`));
      assert.match(eintraege[0], /upgrade/, "der Eintrag nennt den Auftrag");
      assert.doesNotMatch([...log, ...h.protokoll].join("\n"), /_secret_/);
    });
  });
}

test("Wechsel zu Pro: fremde Kennungen und Preise in der Anfrage haben keine Wirkung", async (t) => {
  haltUhrAn(t);
  const fremdesAbo = abo({ id: FREMD.abo, customer: FREMD.kunde });
  const stripe = stripeMitStarter({ abos: [abo(), fremdesAbo], objekte: [{ ...stripeKunde(), id: FREMD.kunde }] });
  const fremd = { customer: FREMD.kunde, customerId: FREMD.kunde, subscription: FREMD.abo, subscriptionId: FREMD.abo, price: STARTER.id, amountCents: 1 };
  await mitKunde({ stripe }, async (h) => {
    const { amountCents, prorationDate } = await zeigeVorschau(h);
    assert.deepEqual(await h.sende(`${AUFTRAG}?${new URLSearchParams(fremd)}`, { body: { ...fremd, prorationDate } }), ERLEDIGT);
    assert.deepEqual(bezahlt(stripe), [amountCents]);
    await giltPro(h);
  });
  assert.deepEqual(stripe.objekt(FREMD.abo), fremdesAbo, "das fremde Abo bleibt, wie es war");
});

test("Wechsel zu Pro ohne Anmeldung: 401 und kein Stripe-Aufruf", async () => {
  const stripe = stripeMitStarter();
  await mitKunde({ stripe }, async ({ sende }) => {
    assert.equal((await sende(AUFTRAG, { body: { prorationDate: JETZT }, angemeldet: false })).status, 401);
  });
  assert.deepEqual(stripe.aufrufe, []);
});

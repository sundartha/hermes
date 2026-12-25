import assert from "node:assert/strict";
import { test } from "node:test";

import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import {
  FOLGEPERIODE,
  LAUFENDE_KOPIE,
  PERIODE,
  PRO,
  PRO_MIT_STEUER,
  STARTER,
  STARTER_MIT_STEUER,
  VORPERIODE,
  ZEITPLAN,
  abo,
  mitKunde,
  stripeMit,
  zeitplan,
} from "../helpers/abo-verwalten-bestand.js";
import { KUNDE, MINUTEN, pruefeEineRuecknahme } from "../helpers/abo-verwalten-server.js";
import { STRIPE_AUFRUF, STRIPE_AUFTRAG, phase } from "../helpers/stripe-mit-gedaechtnis.js";
import { ZAHLUNG } from "../helpers/stripe-wechsel-zahlung.js";

const STAND = "/api/self-service/billing/subscription";
const VORSCHAU = `${STAND}/upgrade-preview`;
const AUFTRAG = `${STAND}/upgrade`;
const KUENDIGEN = `${STAND}/cancel`;
const ZURUECKNEHMEN = `${STAND}/resume`;
const UEBERSICHT = "/api/self-service/state";

const antwortMit = (status, body) => ({ status, body });
const ERLEDIGT = antwortMit(200, { status: "done" });
const LAEUFT_NOCH = antwortMit(200, { status: "processing" });
const ABGELEHNT = antwortMit(402, { error: "payment_failed" });
const NICHT_MOEGLICH = antwortMit(409, { error: "upgrade_not_possible" });
const NICHT_VERFUEGBAR = antwortMit(502, { error: "billing_unavailable" });

const JETZT = 1782907200;
const MEHR_ALS_EINE_VIERTELSTUNDE = 16 * 60;
const EINE_MINUTE_MS = 60_000;
const WECHSELBETRAG = Object.freeze({ total: 397, amount_due: 297 });

const ZUM_MONATSENDE = Object.freeze({ cancel_at_period_end: true, cancel_at: PERIODE.ende });
const ZU_FESTEM_DATUM = Object.freeze({ cancel_at: FOLGEPERIODE.ende });
const KUENDIGUNGEN = [
  { art: "zum Ende des bezahlten Monats", felder: ZUM_MONATSENDE },
  { art: "zu festem Datum", felder: ZU_FESTEM_DATUM },
];

const kopie = (planSlug, endetAm = null) => ({ ...LAUFENDE_KOPIE, planSlug, cancelAtPeriodEnd: endetAm !== null, endetAm });
const GEKUENDIGTER_STARTER = kopie("starter", PERIODE.ende);

const stripeMitAbo = (felder, rest) =>
  stripeMit({
    abos: [abo(felder)],
    wechselBetrag: WECHSELBETRAG,
    naechsterBetrag: { [KUNDE.abo]: { amount_due: PRO_MIT_STEUER }, [ZEITPLAN]: { amount_due: STARTER_MIT_STEUER } },
    ...rest,
  });
const gekuendigterStarter = (rest) => stripeMitAbo(ZUM_MONATSENDE, rest);
const vorgemerkterStarter = () => [zeitplan([phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)])];
const proMitVorgemerktemStarter = (felder, rest) =>
  stripeMitAbo({ preis: PRO, schedule: ZEITPLAN, ...felder }, { objekte: vorgemerkterStarter(), ...rest });

const haltUhrAn = (t) => t.mock.timers.enable({ apis: ["Date"], now: JETZT * 1000 });
const beauftrage = (h, prorationDate = JETZT) => h.sende(AUFTRAG, { body: { prorationDate } });
const beauftrageUndHebeAuf = (h, prorationDate = JETZT) => h.sende(AUFTRAG, { body: { prorationDate, liftsCancellation: true } });
const auftragBei = (kuendigungSteht) => (kuendigungSteht ? beauftrageUndHebeAuf : beauftrage);
const abgebucht = (stripe) => stripe.wechselrechnungen().map(({ amount_paid }) => amount_paid);

async function pruefeAbo(h, { tarif, endetAm = null, wechsel = null }) {
  const { status, body } = await h.hole(STAND);
  assert.equal(status, 200, `der Kunde bekommt den Stand seines Abos, Antwort: ${JSON.stringify(body)}`);
  const { planSlug, cancelAt, scheduledChange } = body.subscription;
  assert.deepEqual({ planSlug, cancelAt, scheduledChange }, { planSlug: tarif, cancelAt: endetAm, scheduledChange: wechsel }, "Tarif und Vormerkungen im Stand");
  const { subscription, quota } = (await h.hole(UEBERSICHT)).body;
  assert.equal(subscription.planSlug, tarif, "Tarif in der Übersicht");
  assert.equal(subscription.cancelAtPeriodEnd, endetAm !== null, "Kündigung in der Übersicht");
  assert.equal(quota.includedMinutes, MINUTEN[tarif], "Minuten, die der Kunde telefonieren darf");
}

const proLaeuftWeiter = (h) => pruefeAbo(h, { tarif: "business" });
const starterBleibtGekuendigt = (h) => pruefeAbo(h, { tarif: "starter", endetAm: PERIODE.ende });
const proBleibtGekuendigt = (h) => pruefeAbo(h, { tarif: "business", endetAm: PERIODE.ende });

function pruefeNurTarifwechselMail({ mails }) {
  assert.equal(mails.length, 1, `der Kunde bekommt genau eine Mail, die zum Tarifwechsel, bekommen hat er: ${JSON.stringify(mails)}`);
  const [{ an, betreff, text }] = mails;
  assert.deepEqual(an, [KUNDE.mail]);
  assert.match(betreff, /Hermes Pro/, "der Betreff nennt den neuen Tarif");
  assert.match(text, /Hermes Starter[^]*Hermes Pro/, "die Mail nennt den bisherigen und den neuen Tarif");
}

function pruefeTarifwechselUndRuecknahme({ mails }) {
  const RUECKNAHME = "Your cancellation has been withdrawn";
  assert.equal(mails.length, 2, `der Kunde bekommt zwei Mails, Tarifwechsel und Rücknahme der Kündigung, bekommen hat er: ${JSON.stringify(mails)}`);
  pruefeNurTarifwechselMail({ mails: mails.filter(({ betreff }) => betreff !== RUECKNAHME) });
  pruefeEineRuecknahme({ mails: mails.filter(({ betreff }) => betreff === RUECKNAHME) });
}

const pruefeMailsNachAufheben = (h, kuendigungAufgehoben) => (kuendigungAufgehoben ? pruefeEineRuecknahme(h) : assert.deepEqual(h.mails, []));
const mailNachAufheben = (kuendigungAufgehoben) => (kuendigungAufgehoben ? "eine Mail bestätigt die Rücknahme der Kündigung" : "keine Mail");

async function stripeMeldetAbo(h, stripe) {
  const ereignis = { id: "evt_abo_geaendert", type: "customer.subscription.updated", created: JETZT, data: { object: stripe.objekt(KUNDE.abo) } };
  assert.equal((await h.melde(ereignis)).status, 200, "Hermes nimmt die Stripe-Meldung an");
}

const meldetFehler = async () => Response.json({ error: { message: `kaputt ${KUNDE.stripe}` } }, { status: 500 });
const lehntAb = async () => Response.json({ error: { type: "invalid_request_error", message: `abgelehnt ${KUNDE.stripe}` } }, { status: 400 });

const PRO_MIT_VORMERKUNG = [
  { fall: "vorgemerktem Wechsel zu Starter", stripe: () => proMitVorgemerktemStarter() },
  ...KUENDIGUNGEN.map(({ art, felder }) => ({
    fall: `Kündigung ${art}`,
    stripe: () => stripeMitAbo({ preis: PRO, ...felder }),
    endetAm: felder.cancel_at,
  })),
  {
    fall: "Kündigung und vorgemerktem Wechsel zu Starter zugleich",
    stripe: () => proMitVorgemerktemStarter(ZUM_MONATSENDE),
    endetAm: PERIODE.ende,
  },
];

for (const { fall, stripe: aufbau, endetAm } of PRO_MIT_VORMERKUNG) {
  test(`Pro mit ${fall}, Auftrag Pro: Pro läuft ohne Vormerkung weiter, keine Abbuchung, ${mailNachAufheben(endetAm !== undefined)}`, async (t) => {
    haltUhrAn(t);
    const stripe = aufbau();
    await mitKunde({ stripe, kopie: kopie("business", endetAm) }, async (h) => {
      const vorschau = await h.hole(VORSCHAU);
      assert.equal(vorschau.body.amountCents, 0, "dem Kunden wurden 0 Cent angezeigt");
      assert.deepEqual(await auftragBei(endetAm !== undefined)(h, vorschau.body.prorationDate), ERLEDIGT);
      await proLaeuftWeiter(h);
      pruefeMailsNachAufheben(h, endetAm !== undefined);
    });
    assert.deepEqual(stripe.wechselrechnungen(), []);
    assert.deepEqual(stripe.verrechnungen, [], "das Aufheben verrechnet keine Teilbeträge");
    assert.equal(stripe.objekt(KUNDE.abo).schedule, null, "kein Zeitplan kann Pro später überschreiben");
  });
}

const VORMERKUNG_BLEIBT = [
  {
    fall: "Stripe löst den vorgemerkten Wechsel zu Starter nicht",
    aufruf: STRIPE_AUFTRAG.ZEITPLAN_LOESEN,
    aufbau: (rest) => proMitVorgemerktemStarter({}, rest),
    vorher: { tarif: "business", wechsel: { planSlug: "starter", at: FOLGEPERIODE.beginn } },
  },
  {
    fall: "Stripe hebt die Kündigung nicht auf",
    aufruf: STRIPE_AUFTRAG.ABO_AENDERN,
    aufbau: (rest) => stripeMitAbo({ preis: PRO, ...ZUM_MONATSENDE }, rest),
    vorher: { tarif: "business", endetAm: PERIODE.ende },
  },
];

for (const { fall, aufruf, aufbau, vorher } of VORMERKUNG_BLEIBT) {
  const kuendigungAufgehoben = vorher.endetAm !== undefined;
  test(`Pro, ${fall}: 502, der Stand zeigt die Vormerkung weiter, ein neuer Klick hebt sie auf, ${mailNachAufheben(kuendigungAufgehoben)}`, async (t) => {
    haltUhrAn(t);
    const stoerung = { [aufruf]: meldetFehler };
    const sendeAuftrag = auftragBei(kuendigungAufgehoben);
    await mitKunde({ stripe: aufbau({ stoerung }), kopie: kopie("business", vorher.endetAm) }, async (h) => {
      assert.deepEqual(await sendeAuftrag(h), NICHT_VERFUEGBAR);
      await pruefeAbo(h, vorher);
      assert.deepEqual(h.mails, [], "solange die Vormerkung steht, kommt keine Mail");
      delete stoerung[aufruf];
      assert.deepEqual(await sendeAuftrag(h), ERLEDIGT);
      await proLaeuftWeiter(h);
      pruefeMailsNachAufheben(h, kuendigungAufgehoben);
    });
  });
}

const PRO_ZAHLUNG_OFFEN = [
  { fall: "ohne Vormerkung", aufbau: (felder) => stripeMitAbo({ preis: PRO, ...felder }) },
  { fall: "mit Kündigung", aufbau: (felder) => stripeMitAbo({ preis: PRO, ...ZUM_MONATSENDE, ...felder }), endetAm: PERIODE.ende },
  { fall: "mit vorgemerktem Wechsel zu Starter", aufbau: (felder) => proMitVorgemerktemStarter(felder) },
];

for (const status of ["past_due", "unpaid"]) {
  for (const { fall, aufbau, endetAm } of PRO_ZAHLUNG_OFFEN) {
    test(`Pro ${fall}, Zahlung offen (${status}): Vorschau und Auftrag melden 409 upgrade_not_possible, bei Stripe ändert sich nichts`, async (t) => {
      haltUhrAn(t);
      const stripe = aufbau({ status });
      await mitKunde({ stripe, kopie: { ...kopie("business", endetAm), zustand: "zahlung_offen" } }, async (h) => {
        assert.deepEqual(await h.hole(VORSCHAU), NICHT_MOEGLICH);
        assert.deepEqual(await beauftrage(h), NICHT_MOEGLICH);
        assert.deepEqual(h.mails, []);
      });
      assert.deepEqual(stripe.schreibzugriffe(), []);
    });
  }
}

for (const { art, felder } of KUENDIGUNGEN) {
  test(`Starter mit Kündigung ${art}, Wechsel zu Pro: der angezeigte Betrag ist bezahlt, Pro läuft ohne Kündigung weiter, die einzige Mail ist die zum Tarifwechsel`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitAbo(felder);
    await mitKunde({ stripe, kopie: kopie("starter", felder.cancel_at) }, async (h) => {
      const { amountCents, prorationDate } = (await h.hole(VORSCHAU)).body;
      assert.deepEqual(await beauftrageUndHebeAuf(h, prorationDate), ERLEDIGT);
      assert.deepEqual(abgebucht(stripe), [amountCents]);
      await proLaeuftWeiter(h);
      await stripeMeldetAbo(h, stripe);
      await proLaeuftWeiter(h);
      pruefeNurTarifwechselMail(h);
    });
    assert.deepEqual(stripe.verrechnungen, [], "das Aufheben verrechnet keine Teilbeträge");
  });
}

test("Starter mit Kündigung, Wechsel zu Pro, der Abgleich nach dem Auftrag scheitert einmal: die spätere Stripe-Meldung bringt nur die Mail zum Tarifwechsel, keine Rücknahme-Mail", async (t) => {
  haltUhrAn(t);
  let naechsteListeScheitert = false;
  const stoerung = {
    [STRIPE_AUFTRAG.ABO_AENDERN]: async (_adresse, _optionen, antworten) => {
      const antwort = await antworten();
      naechsteListeScheitert = true;
      return antwort;
    },
    [STRIPE_AUFRUF.ABO_LISTE]: async (adresse, optionen, antworten) => {
      if (!naechsteListeScheitert) return antworten();
      naechsteListeScheitert = false;
      return meldetFehler(adresse, optionen);
    },
  };
  const stripe = gekuendigterStarter({ stoerung });
  await mitKunde({ stripe, kopie: GEKUENDIGTER_STARTER }, async (h) => {
    assert.deepEqual(await beauftrageUndHebeAuf(h), ERLEDIGT);
    assert.equal(naechsteListeScheitert, false, "Testaufbau: der Abgleich nach dem Auftrag hat Stripe gelesen und ist gescheitert");
    await stripeMeldetAbo(h, stripe);
    await proLaeuftWeiter(h);
    pruefeNurTarifwechselMail(h);
  });
  assert.deepEqual(abgebucht(stripe), [WECHSELBETRAG.amount_due]);
});

test("Starter mit Kündigung, Wechsel zu Pro, die Stripe-Meldung zum Endstand kommt an, bevor der Auftrag fertig ist: nur die Mail zum Tarifwechsel, keine Rücknahme-Mail", async (t) => {
  haltUhrAn(t);
  let kunde = null;
  const stoerung = {
    [STRIPE_AUFTRAG.ABO_AENDERN]: async (_adresse, _optionen, antworten) => {
      const antwort = await antworten();
      await stripeMeldetAbo(kunde, stripe);
      return antwort;
    },
  };
  const stripe = gekuendigterStarter({ stoerung });
  await mitKunde({ stripe, kopie: GEKUENDIGTER_STARTER }, async (h) => {
    kunde = h;
    assert.deepEqual(await beauftrageUndHebeAuf(h), ERLEDIGT);
    await proLaeuftWeiter(h);
    pruefeNurTarifwechselMail(h);
  });
  assert.deepEqual(abgebucht(stripe), [WECHSELBETRAG.amount_due]);
});

test("Pro mit Kündigung, Auftrag Pro, die Stripe-Meldung zum Endstand kommt an, bevor der Auftrag fertig ist: genau eine Rücknahme-Mail, keine Abbuchung", async (t) => {
  haltUhrAn(t);
  let kunde = null;
  let gemeldet = false;
  const stoerung = {
    [STRIPE_AUFTRAG.ABO_AENDERN]: async (_adresse, _optionen, antworten) => {
      const antwort = await antworten();
      await stripeMeldetAbo(kunde, stripe);
      gemeldet = true;
      return antwort;
    },
  };
  const stripe = stripeMitAbo({ preis: PRO, ...ZUM_MONATSENDE }, { stoerung });
  await mitKunde({ stripe, kopie: kopie("business", PERIODE.ende) }, async (h) => {
    kunde = h;
    assert.deepEqual(await beauftrageUndHebeAuf(h), ERLEDIGT);
    assert.ok(gemeldet, "Testaufbau: die Stripe-Meldung kam, während der Auftrag lief");
    await proLaeuftWeiter(h);
    pruefeEineRuecknahme(h);
  });
  assert.deepEqual(stripe.wechselrechnungen(), []);
});

test("Starter mit Kündigung im ersten Monat nach einem Wechsel von Pro, der alte Zeitplan hängt noch am Abo: Pro läuft ohne Kündigung weiter", async (t) => {
  haltUhrAn(t);
  const alterZeitplan = zeitplan([phase(PRO, { beginn: VORPERIODE, ende: PERIODE.beginn }), phase(STARTER, PERIODE)], 1);
  const stripe = stripeMitAbo({ ...ZUM_MONATSENDE, schedule: ZEITPLAN }, { objekte: [alterZeitplan] });
  await mitKunde({ stripe, kopie: GEKUENDIGTER_STARTER }, async (h) => {
    assert.deepEqual(await beauftrageUndHebeAuf(h), ERLEDIGT);
    await proLaeuftWeiter(h);
  });
  assert.equal(stripe.objekt(KUNDE.abo).schedule, null);
});

test("Starter mit Kündigung, Doppelklick auf den Wechsel zu Pro: beide Antworten melden Erfolg, eine Abbuchung, die Kündigung ist weg", async (t) => {
  haltUhrAn(t);
  const stripe = gekuendigterStarter();
  await mitKunde({ stripe, kopie: GEKUENDIGTER_STARTER }, async (h) => {
    assert.deepEqual(await Promise.all([beauftrageUndHebeAuf(h), beauftrageUndHebeAuf(h)]), [ERLEDIGT, ERLEDIGT]);
    await proLaeuftWeiter(h);
  });
  assert.deepEqual(abgebucht(stripe), [WECHSELBETRAG.amount_due]);
});

const GESCHEITERTE_WECHSEL = [
  { fall: "Karte abgelehnt", aufbau: { zahlungen: [ZAHLUNG.ABGELEHNT] }, antwort: ABGELEHNT },
  {
    fall: "Stripe lehnt den Wechsel als unzulässig ab",
    aufbau: { stoerung: { [STRIPE_AUFTRAG.TARIF_WECHSELN]: lehntAb } },
    antwort: antwortMit(409, { error: "upgrade_rejected" }),
  },
  { fall: "Stripe meldet einen Fehler", aufbau: { stoerung: { [STRIPE_AUFTRAG.TARIF_WECHSELN]: meldetFehler } }, antwort: NICHT_VERFUEGBAR },
  { fall: "die Vorschau ist abgelaufen", prorationDate: JETZT - MEHR_ALS_EINE_VIERTELSTUNDE, antwort: antwortMit(409, { error: "preview_expired" }) },
];

for (const { fall, aufbau, prorationDate, antwort } of GESCHEITERTE_WECHSEL) {
  test(`Starter mit Kündigung, Wechsel zu Pro scheitert (${fall}): Starter und die Kündigung bleiben, keine zweite Mail`, async (t) => {
    haltUhrAn(t);
    const stripe = gekuendigterStarter(aufbau);
    await mitKunde({ stripe, kopie: GEKUENDIGTER_STARTER }, async (h) => {
      assert.deepEqual(await beauftrageUndHebeAuf(h, prorationDate), antwort);
      await starterBleibtGekuendigt(h);
      assert.deepEqual(h.mails, []);
    });
    assert.deepEqual(stripe.wechselrechnungen().filter(({ status }) => status !== "void"), [], "keine Rechnung bleibt offen");
  });
}

test("Starter mit Kündigung, Bank verlangt Freigabe: die Kündigung bleibt bis zur Zahlung, derselbe Auftrag danach hebt sie auf, auch nach mehr als 15 Minuten, Mails zum Tarifwechsel und zur Rücknahme", async (t) => {
  haltUhrAn(t);
  const stripe = gekuendigterStarter({ zahlungen: [ZAHLUNG.FREIGABE] });
  await mitKunde({ stripe, kopie: GEKUENDIGTER_STARTER }, async (h) => {
    const { status, body } = await beauftrageUndHebeAuf(h);
    assert.deepEqual([status, body.status], [200, "requires_action"], `Antwort: ${JSON.stringify(body)}`);
    await starterBleibtGekuendigt(h);

    stripe.zahlungAbschliessen(body.clientSecret);
    t.mock.timers.tick(MEHR_ALS_EINE_VIERTELSTUNDE * 1000);
    await stripeMeldetAbo(h, stripe);
    await proBleibtGekuendigt(h);

    assert.deepEqual(await beauftrageUndHebeAuf(h), ERLEDIGT);
    await proLaeuftWeiter(h);
    pruefeTarifwechselUndRuecknahme(h);
  });
  assert.deepEqual(abgebucht(stripe), [WECHSELBETRAG.amount_due]);
});

test("Starter mit Kündigung, der Kunde kündigt während der offenen Freigabe erneut: der alte Wechselauftrag bucht nichts ab und hebt die Kündigung nicht auf", async (t) => {
  haltUhrAn(t);
  const stripe = gekuendigterStarter({ zahlungen: [ZAHLUNG.FREIGABE] });
  await mitKunde({ stripe, kopie: GEKUENDIGTER_STARTER }, async (h) => {
    assert.equal((await beauftrageUndHebeAuf(h)).body.status, "requires_action");
    assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
    assert.deepEqual(await beauftrageUndHebeAuf(h), ABGELEHNT);
    await starterBleibtGekuendigt(h);
  });
  assert.deepEqual(abgebucht(stripe), [0]);
});

for (const ausgang of [ZAHLUNG.LAEUFT, ZAHLUNG.ABO_HINKT_NACH]) {
  test(`Starter mit Kündigung, Zahlung ${ausgang}: „processing“ und die Kündigung bleibt, sobald Pro gilt, hebt derselbe Auftrag sie auf`, async (t) => {
    haltUhrAn(t);
    const stripe = gekuendigterStarter({ zahlungen: [ausgang] });
    await mitKunde({ stripe, kopie: GEKUENDIGTER_STARTER }, async (h) => {
      assert.deepEqual(await beauftrageUndHebeAuf(h), LAEUFT_NOCH);
      await starterBleibtGekuendigt(h);
      stripe.zahlungAbschliessen();
      assert.deepEqual(await beauftrageUndHebeAuf(h), ERLEDIGT);
      await proLaeuftWeiter(h);
    });
    assert.deepEqual(abgebucht(stripe), [WECHSELBETRAG.amount_due]);
  });
}

const danachImPortalGekuendigt = (holeStripe, beiHermesKommtAn = (antwort) => antwort) => async (_adresse, _optionen, antworten) => {
  const antwort = await antworten();
  Object.assign(holeStripe().objekt(KUNDE.abo), ZUM_MONATSENDE);
  return beiHermesKommtAn(antwort);
};

test("Starter ohne Kündigung, der Kunde kündigt im Stripe-Kundenportal, während der Wechsel zu Pro bezahlt wird: Pro ist einmal bezahlt und die spätere Kündigung gilt", async (t) => {
  haltUhrAn(t);
  const stoerung = { [STRIPE_AUFTRAG.TARIF_WECHSELN]: danachImPortalGekuendigt(() => stripe) };
  const stripe = stripeMitAbo({}, { stoerung });
  await mitKunde({ stripe, kopie: kopie("starter") }, async (h) => {
    assert.deepEqual(await beauftrage(h), ERLEDIGT);
    await proBleibtGekuendigt(h);
  });
  assert.deepEqual(abgebucht(stripe), [WECHSELBETRAG.amount_due]);
});

const FREIGEGEBENE_WECHSEL = [
  { fall: "nach der Zahlung gekündigt: die Kündigung bleibt", felder: {}, endetAm: null, kuendigtDanach: true, pruefe: proBleibtGekuendigt },
  { fall: "schon vor dem ersten Auftrag gekündigt: die Kündigung ist weg", felder: ZUM_MONATSENDE, endetAm: PERIODE.ende, kuendigtDanach: false, pruefe: proLaeuftWeiter },
];

for (const { fall, felder, endetAm, kuendigtDanach, pruefe } of FREIGEGEBENE_WECHSEL) {
  test(`Wechsel zu Pro mit Bankfreigabe, die Seite schickt denselben Auftrag danach noch einmal, der Kunde hat ${fall}`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitAbo(felder, { zahlungen: [ZAHLUNG.FREIGABE] });
    const sendeAuftrag = auftragBei(endetAm !== null);
    await mitKunde({ stripe, kopie: kopie("starter", endetAm) }, async (h) => {
      const { prorationDate } = (await h.hole(VORSCHAU)).body;
      t.mock.timers.tick(EINE_MINUTE_MS);
      const { body } = await sendeAuftrag(h, prorationDate);
      assert.equal(body.status, "requires_action", `Antwort: ${JSON.stringify(body)}`);
      stripe.zahlungAbschliessen(body.clientSecret);
      t.mock.timers.tick(EINE_MINUTE_MS);
      if (kuendigtDanach) assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
      t.mock.timers.tick(EINE_MINUTE_MS);
      assert.deepEqual(await sendeAuftrag(h, prorationDate), ERLEDIGT);
      await pruefe(h);
    });
    assert.deepEqual(abgebucht(stripe), [WECHSELBETRAG.amount_due]);
  });
}

const ZWEITER_VERSUCH = [
  { fall: "die Zahlung gelingt sofort", zahlungen: [ZAHLUNG.GELINGT], schliesseAb: async () => {} },
  {
    fall: "die Bank verlangt erst eine Freigabe",
    zahlungen: [ZAHLUNG.FREIGABE],
    erwartet: "requires_action",
    schliesseAb: async (h, { stripe, clientSecret, prorationDate }) => {
      stripe.zahlungAbschliessen(clientSecret);
      assert.deepEqual(await beauftrageUndHebeAuf(h, prorationDate), ERLEDIGT);
    },
  },
];

for (const { fall, zahlungen, erwartet = "done", schliesseAb } of ZWEITER_VERSUCH) {
  test(`Der Wechsel zu Pro scheitert bei Stripe, der Kunde kündigt und schickt denselben Wechsel dann mit dem Willen, die Kündigung aufzuheben, noch einmal (${fall}): das bezahlte Pro läuft ohne Kündigung weiter, eine Abbuchung`, async (t) => {
    haltUhrAn(t);
    const stoerung = { [STRIPE_AUFTRAG.TARIF_WECHSELN]: meldetFehler };
    const stripe = stripeMitAbo({}, { stoerung, zahlungen });
    await mitKunde({ stripe, kopie: kopie("starter") }, async (h) => {
      const { prorationDate } = (await h.hole(VORSCHAU)).body;
      assert.deepEqual(await beauftrage(h, prorationDate), NICHT_VERFUEGBAR);
      delete stoerung[STRIPE_AUFTRAG.TARIF_WECHSELN];
      assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
      await starterBleibtGekuendigt(h);
      const { body } = await beauftrageUndHebeAuf(h, prorationDate);
      assert.equal(body.status, erwartet, `Antwort: ${JSON.stringify(body)}`);
      await schliesseAb(h, { stripe, clientSecret: body.clientSecret, prorationDate });
      await proLaeuftWeiter(h);
    });
    assert.deepEqual(abgebucht(stripe), [WECHSELBETRAG.amount_due]);
  });
}

const ERLEDIGTE_PRO_AUFTRAEGE = [
  {
    fall: "Starter mit Kündigung wechselte zu Pro",
    aufbau: () => gekuendigterStarter(),
    tarif: "starter",
    erledige: async (h) => assert.deepEqual(await beauftrageUndHebeAuf(h), ERLEDIGT),
    abbuchungen: [WECHSELBETRAG.amount_due],
  },
  {
    fall: "Starter mit Kündigung wechselte nach einer Bankfreigabe zu Pro",
    aufbau: () => gekuendigterStarter({ zahlungen: [ZAHLUNG.FREIGABE] }),
    tarif: "starter",
    erledige: async (h, stripe) => {
      stripe.zahlungAbschliessen((await beauftrageUndHebeAuf(h)).body.clientSecret);
      assert.deepEqual(await beauftrageUndHebeAuf(h), ERLEDIGT);
    },
    abbuchungen: [WECHSELBETRAG.amount_due],
  },
  {
    fall: "Starter mit Kündigung wechselte zu Pro, das Aufheben der Kündigung gelang erst beim zweiten Klick",
    aufbau: (stoerung) => gekuendigterStarter({ stoerung }),
    tarif: "starter",
    erledige: async (h, _stripe, stoerung) => {
      Object.assign(stoerung, { [STRIPE_AUFTRAG.ABO_AENDERN]: meldetFehler });
      assert.deepEqual(await beauftrageUndHebeAuf(h), NICHT_VERFUEGBAR);
      Object.assign(stoerung, { [STRIPE_AUFTRAG.ABO_AENDERN]: undefined });
      assert.deepEqual(await beauftrageUndHebeAuf(h), ERLEDIGT);
    },
    abbuchungen: [WECHSELBETRAG.amount_due],
  },
  {
    fall: "Starter mit Kündigung wechselte zu Pro, die Kündigung war aufgehoben, aber Stripe fiel danach aus, erst der zweite Klick meldete Erfolg",
    aufbau: (stoerung) => gekuendigterStarter({ stoerung }),
    tarif: "starter",
    erledige: async (h, _stripe, stoerung) => {
      Object.assign(stoerung, {
        [STRIPE_AUFTRAG.ABO_AENDERN]: async (_adresse, _optionen, antworten) => {
          Object.assign(stoerung, { [STRIPE_AUFTRAG.ABO_MERKMAL]: meldetFehler });
          return antworten();
        },
      });
      assert.deepEqual(await beauftrageUndHebeAuf(h), NICHT_VERFUEGBAR);
      Object.assign(stoerung, { [STRIPE_AUFTRAG.ABO_AENDERN]: undefined, [STRIPE_AUFTRAG.ABO_MERKMAL]: undefined });
      assert.deepEqual(await beauftrageUndHebeAuf(h), ERLEDIGT);
    },
    abbuchungen: [WECHSELBETRAG.amount_due],
  },
  {
    fall: "Starter mit Kündigung wechselte zu Pro, das Aufheben der Kündigung scheiterte, und der Kunde nahm sie selbst zurück",
    aufbau: (stoerung) => gekuendigterStarter({ stoerung }),
    tarif: "starter",
    erledige: async (h, _stripe, stoerung) => {
      Object.assign(stoerung, { [STRIPE_AUFTRAG.ABO_AENDERN]: meldetFehler });
      assert.deepEqual(await beauftrageUndHebeAuf(h), NICHT_VERFUEGBAR);
      Object.assign(stoerung, { [STRIPE_AUFTRAG.ABO_AENDERN]: undefined });
      assert.deepEqual(await h.sende(ZURUECKNEHMEN), ERLEDIGT);
    },
    abbuchungen: [WECHSELBETRAG.amount_due],
  },
  {
    fall: "Pro mit Kündigung lief auf Wunsch weiter",
    aufbau: () => stripeMitAbo({ preis: PRO, ...ZUM_MONATSENDE }),
    tarif: "business",
    erledige: async (h) => assert.deepEqual(await beauftrageUndHebeAuf(h), ERLEDIGT),
    abbuchungen: [],
  },
];

for (const { fall, aufbau, tarif, erledige, abbuchungen } of ERLEDIGTE_PRO_AUFTRAEGE) {
  test(`${fall}, danach kündigt der Kunde Pro, und ein zweiter Tab schickt den alten Auftrag noch einmal: die neue Kündigung bleibt, keine weitere Abbuchung`, async (t) => {
    haltUhrAn(t);
    const stoerung = {};
    const stripe = aufbau(stoerung);
    await mitKunde({ stripe, kopie: kopie(tarif, PERIODE.ende) }, async (h) => {
      await erledige(h, stripe, stoerung);
      await proLaeuftWeiter(h);
      t.mock.timers.tick(EINE_MINUTE_MS);
      assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
      await beauftrageUndHebeAuf(h);
      await proBleibtGekuendigt(h);
    });
    assert.deepEqual(abgebucht(stripe), abbuchungen);
  });
}

const ZEITPLAN_GELOEST = [
  { fall: "Stripes Antwort kommt an" },
  { fall: "Stripes Antwort geht verloren", beiHermesKommtAn: meldetFehler },
];

for (const { fall, beiHermesKommtAn } of ZEITPLAN_GELOEST) {
  test(`Pro mit vorgemerktem Wechsel zu Starter, der Kunde kündigt im Stripe-Kundenportal, während Hermes den Wechsel aufhebt (${fall}): Pro bleibt, die spätere Kündigung gilt, keine Abbuchung`, async (t) => {
    haltUhrAn(t);
    const stoerung = { [STRIPE_AUFTRAG.ZEITPLAN_LOESEN]: danachImPortalGekuendigt(() => stripe, beiHermesKommtAn) };
    const stripe = proMitVorgemerktemStarter({}, { stoerung });
    await mitKunde({ stripe, kopie: kopie("business") }, async (h) => {
      assert.deepEqual(await beauftrage(h), ERLEDIGT);
      await proBleibtGekuendigt(h);
    });
    assert.deepEqual(abgebucht(stripe), []);
  });
}

const AUFHEBEN_SCHEITERT = [
  { fall: "Stripe meldet einen Fehler", stoerung: meldetFehler, ausloesen: (lauf) => lauf() },
  { fall: "Stripe antwortet nicht", stoerung: antwortetNie, ausloesen: mitKurzerFrist },
];

for (const { fall, stoerung: ausfall, ausloesen } of AUFHEBEN_SCHEITERT) {
  test(`Starter mit Kündigung, Pro ist bezahlt, aber das Aufheben der Kündigung scheitert (${fall}): 502, der Stand zeigt Pro mit Kündigung, ein neuer Klick hebt sie ohne Zahlung auf, Mails zum Tarifwechsel und zur Rücknahme`, async (t) => {
    haltUhrAn(t);
    const stoerung = { [STRIPE_AUFTRAG.ABO_AENDERN]: ausfall };
    const stripe = gekuendigterStarter({ stoerung });
    await mitKunde({ stripe, kopie: GEKUENDIGTER_STARTER }, async (h) => {
      await ausloesen(async () => assert.deepEqual(await beauftrageUndHebeAuf(h), NICHT_VERFUEGBAR));
      await proBleibtGekuendigt(h);
      delete stoerung[STRIPE_AUFTRAG.ABO_AENDERN];
      assert.deepEqual(await beauftrageUndHebeAuf(h), ERLEDIGT);
      await proLaeuftWeiter(h);
      pruefeTarifwechselUndRuecknahme(h);
    });
    assert.deepEqual(abgebucht(stripe), [WECHSELBETRAG.amount_due]);
  });
}

test("Pro mit vorgemerktem Starter und ohne Kündigung, der erste Pro-Auftrag mit demselben Zeitpunkt hatte noch eine Kündigung vorgefunden, die Seite schickt ihn noch einmal: Erfolg, Starter bleibt vorgemerkt", async (t) => {
  haltUhrAn(t);
  const stripe = proMitVorgemerktemStarter({ metadata: { pro_auftrag: `${JETZT}:gekuendigt` } });
  await mitKunde({ stripe, kopie: kopie("business") }, async (h) => {
    assert.deepEqual(await beauftrage(h, JETZT), ERLEDIGT);
    await pruefeAbo(h, { tarif: "business", wechsel: { planSlug: "starter", at: PERIODE.ende } });
  });
  assert.deepEqual(stripe.schreibzugriffe().filter(({ name }) => name === STRIPE_AUFTRAG.ZEITPLAN_LOESEN), []);
  assert.deepEqual(abgebucht(stripe), []);
});

const KUENDIGUNG_NICHT_GESEHEN = [
  { angabe: "die Seite meldet, dass sie den Hinweis nicht gezeigt hat", eingabe: { liftsCancellation: false } },
  { angabe: "die Seite sagt nichts dazu", eingabe: {} },
];
const UNGESEHENE_KUENDIGUNG = antwortMit(409, { error: "cancellation_pending" });
const FRUEHERER_AUFTRAG = Object.freeze({ metadata: { pro_auftrag: `${JETZT - MEHR_ALS_EINE_VIERTELSTUNDE}:gekuendigt` } });
const GEKUENDIGT_IM_ALTEN_TAB = [
  ...KUENDIGUNGEN.map(({ art, felder }) => ({
    fall: `Starter ist inzwischen gekündigt ${art}`,
    aufbau: () => stripeMitAbo(felder),
    vorher: { tarif: "starter", endetAm: felder.cancel_at },
  })),
  ...KUENDIGUNGEN.map(({ art, felder }) => ({
    fall: `Pro läuft schon aus einem früheren Auftrag und ist gekündigt ${art}`,
    aufbau: () => stripeMitAbo({ preis: PRO, ...FRUEHERER_AUFTRAG, ...felder }),
    vorher: { tarif: "business", endetAm: felder.cancel_at },
  })),
];

for (const { fall, aufbau, vorher } of GEKUENDIGT_IM_ALTEN_TAB) {
  for (const { angabe, eingabe } of KUENDIGUNG_NICHT_GESEHEN) {
    test(`${fall}, Auftrag Pro, ${angabe}: 409 cancellation_pending, die Kündigung bleibt, keine Abbuchung, keine Mail, bei Stripe ändert sich nichts`, async (t) => {
      haltUhrAn(t);
      const stripe = aufbau();
      await mitKunde({ stripe, kopie: kopie(vorher.tarif, vorher.endetAm) }, async (h) => {
        assert.deepEqual(await h.sende(AUFTRAG, { body: { prorationDate: JETZT, ...eingabe } }), UNGESEHENE_KUENDIGUNG);
        await pruefeAbo(h, vorher);
        assert.deepEqual(h.mails, []);
      });
      assert.deepEqual(stripe.schreibzugriffe(), []);
    });
  }
}

test("Pro ist gekündigt und zugleich ist Starter vorgemerkt, Auftrag Pro ohne Angabe zur Kündigung: 409 cancellation_pending, bei Stripe ändert sich nichts, auch der vorgemerkte Starter bleibt", async (t) => {
  haltUhrAn(t);
  const stripe = proMitVorgemerktemStarter({ ...ZUM_MONATSENDE, ...FRUEHERER_AUFTRAG });
  await mitKunde({ stripe, kopie: kopie("business", PERIODE.ende) }, async (h) => {
    assert.deepEqual(await beauftrage(h), UNGESEHENE_KUENDIGUNG);
    assert.deepEqual(h.mails, []);
  });
  assert.deepEqual(stripe.schreibzugriffe(), []);
});

test("Starter ohne Kündigung, der Kunde kündigt während der offenen Bankfreigabe, die Seite schickt denselben Auftrag noch einmal: 409 cancellation_pending, nichts wird abgebucht, die Kündigung bleibt", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitAbo({}, { zahlungen: [ZAHLUNG.FREIGABE] });
  await mitKunde({ stripe, kopie: kopie("starter") }, async (h) => {
    assert.equal((await beauftrage(h)).body.status, "requires_action");
    assert.deepEqual(await h.sende(KUENDIGEN), ERLEDIGT);
    const vorher = stripe.schreibzugriffe().length;
    assert.deepEqual(await beauftrage(h), UNGESEHENE_KUENDIGUNG);
    assert.equal(stripe.schreibzugriffe().length, vorher, "der zweite Auftrag ändert bei Stripe nichts");
    await starterBleibtGekuendigt(h);
  });
  assert.deepEqual(abgebucht(stripe), [0]);
});

test("Starter ohne Kündigung, der Kunde kündigt im Stripe-Kundenportal, während die Zahlung für Pro noch läuft, die Seite schickt denselben Auftrag noch einmal: „processing“, damit niemand ein zweites Mal bestellt, und die Kündigung bleibt auch unter Pro", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitAbo({}, { zahlungen: [ZAHLUNG.LAEUFT] });
  await mitKunde({ stripe, kopie: kopie("starter") }, async (h) => {
    assert.deepEqual(await beauftrage(h), LAEUFT_NOCH);
    Object.assign(stripe.objekt(KUNDE.abo), ZUM_MONATSENDE);
    assert.deepEqual(await beauftrage(h), LAEUFT_NOCH);
    stripe.zahlungAbschliessen();
    assert.deepEqual(await beauftrage(h), ERLEDIGT);
    await proBleibtGekuendigt(h);
  });
  assert.deepEqual(abgebucht(stripe), [WECHSELBETRAG.amount_due]);
});

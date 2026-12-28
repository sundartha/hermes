import assert from "node:assert/strict";
import { after, test } from "node:test";

import { starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import {
  FOLGEPERIODE,
  GEKUENDIGT,
  PERIODE,
  PRO,
  bestandMitZeitplan,
  gekuendigteKopieVon,
  kennungenVon,
  kopieVon,
  phaseZu,
  postenZu,
  proBestand,
  proMitVorgemerktemStarter,
  starterBestand,
  starterMitUnbezahltemWechselZuPro,
} from "../gemeinsam/stripe-bestand.js";

const STAND = "/api/self-service/billing/subscription";
const ZU_STARTER = `${STAND}/downgrade`;
const BEI_PRO_BLEIBEN = `${STAND}/keep-pro`;
const PRO_WECHSEL_ABBRECHEN = `${STAND}/abort-upgrade`;
const KUENDIGEN = `${STAND}/cancel`;
const ZURUECKNEHMEN = `${STAND}/resume`;
const UEBERSICHT = "/api/self-service/state";

const ERLEDIGT = Object.freeze({ status: 200, body: { status: "done" } });
const NICHT_VERFUEGBAR = Object.freeze({ status: 502, body: { error: "billing_unavailable" } });
const abgewiesen = (error) => ({ status: 409, body: { error } });
const KUENDIGUNG_GESEHEN = Object.freeze({ body: { liftsCancellation: true } });
const FEHLER_VON_STRIPE = Object.freeze({ status: 500, inhalt: JSON.stringify({ error: { type: "api_error", message: "interner Text von Stripe" } }) });
const ABLEHNUNG_VON_STRIPE = Object.freeze({ status: 400, inhalt: JSON.stringify({ error: { type: "invalid_request_error", message: "interner Text von Stripe" } }) });
const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const UNBEKANNTER_PREIS = Object.freeze({ id: "price_unbekannt", unit_amount: 499, currency: "eur" });

const RUECKNAHME = "Your cancellation has been withdrawn";
const KUENDIGUNG_BESTAETIGT = "Confirmation of your cancellation";

const { nachbau, angemeldeterKunde, beiStripe, mailsAn, meldeAboAenderung } = await starteHermesMitNachbau({ after });

const ZEITPLAN_ANLEGEN = Object.freeze({ methode: "POST", pfad: "/v1/subscription_schedules" });
const PHASEN_SETZEN = Object.freeze({ methode: "POST", pfad: "/v1/subscription_schedules/{schedule}" });
const ZEITPLAN_LOESEN = Object.freeze({ methode: "POST", pfad: "/v1/subscription_schedules/{schedule}/release" });
const aboLesen = (name) => ({ methode: "GET", pfad: `/v1/subscriptions/${kennungenVon(name).abo}` });
const rechnungStornieren = (name) => ({ methode: "POST", pfad: `/v1/invoices/${kennungenVon(name).rechnung}/void` });

const proKunde = (name) => angemeldeterKunde(name, proBestand(name), kopieVon(name, { planSlug: "business" }));
const gekuendigterProKunde = (name, bestand = proBestand(name, GEKUENDIGT)) => angemeldeterKunde(name, bestand, gekuendigteKopieVon(name, { planSlug: "business" }));
const proKundeMitVorgemerktemStarter = (name) => angemeldeterKunde(name, proMitVorgemerktemStarter(name), kopieVon(name, { planSlug: "business" }));
const kundeMitUnbezahltemWechsel = (name) => angemeldeterKunde(name, starterBestand(name, starterMitUnbezahltemWechselZuPro(name)), kopieVon(name));

const PRO_LAEUFT = Object.freeze({ planSlug: "business", cancelAt: null, scheduledChange: null });
const PRO_IST_GEKUENDIGT = Object.freeze({ planSlug: "business", cancelAt: PERIODE.ende, scheduledChange: null });
const STARTER_IST_VORGEMERKT = Object.freeze({ planSlug: "business", cancelAt: null, scheduledChange: { planSlug: "starter", at: PERIODE.ende } });
const STARTER_LAEUFT = Object.freeze({ planSlug: "starter", cancelAt: null, scheduledChange: null });

async function lies(kunde, pfad) {
  const { status, body } = await kunde.hole(pfad);
  assert.equal(status, 200, `GET ${pfad} zeigt dem Kunden sein Abo, Antwort: ${JSON.stringify(body)}`);
  return body;
}

async function standVon(kunde) {
  const { planSlug, cancelAt, scheduledChange } = (await lies(kunde, STAND)).subscription;
  return { planSlug, cancelAt, scheduledChange };
}

const minutenVon = async (kunde) => (await lies(kunde, UEBERSICHT)).quota.includedMinutes;
const betreffzeilenAn = async (name) => (await mailsAn(name)).map(({ betreff }) => betreff);

async function stripeMeldet(name) {
  assert.equal((await meldeAboAenderung(name)).status, 200, "Hermes nimmt die Stripe-Meldung an");
}

async function monatGehtZuEnde(name) {
  await nachbau.wechsleMonat({ abo: kennungenVon(name).abo, jetzt: PERIODE.ende });
  await stripeMeldet(name);
}

test("Pro, Wechsel zu Starter: bis zum Ende des bezahlten Monats bleiben Pro und seine Minuten, der Stand nennt Starter mit Datum und Betrag, ohne Abbuchung und ohne Mail", async () => {
  const kunde = await proKunde("wechsel");
  const { rechnungen } = await beiStripe("wechsel");

  assert.deepEqual(await kunde.sende(ZU_STARTER), ERLEDIGT);
  await stripeMeldet("wechsel");

  assert.deepEqual(await standVon(kunde), STARTER_IST_VORGEMERKT);
  assert.deepEqual((await lies(kunde, STAND)).subscription.nextCharge, { amountCents: 594, currency: "eur", at: PERIODE.ende });
  assert.equal(await minutenVon(kunde), 120);
  assert.deepEqual((await beiStripe("wechsel")).rechnungen, rechnungen);
  assert.deepEqual(await betreffzeilenAn("wechsel"), []);
});

test("Nach dem Ende des bezahlten Pro-Monats: Starter läuft unbefristet mit seinen Minuten, mit Steuer und derselben Karte, und eine Mail nennt den neuen Tarif", async () => {
  const kunde = await proKunde("monatsende");
  assert.deepEqual(await kunde.sende(ZU_STARTER), ERLEDIGT);

  await monatGehtZuEnde("monatsende");

  assert.deepEqual(await standVon(kunde), STARTER_LAEUFT);
  const { subscription, paymentMethod } = await lies(kunde, STAND);
  assert.deepEqual(subscription.nextCharge, { amountCents: 594, currency: "eur", at: FOLGEPERIODE.ende });
  assert.equal(paymentMethod.id, "pm_monatsende");
  assert.equal(await minutenVon(kunde), 30);
  const betreffzeilen = await betreffzeilenAn("monatsende");
  assert.equal(betreffzeilen.length, 1, `genau eine Mail, bekommen hat der Kunde: ${JSON.stringify(betreffzeilen)}`);
  assert.match(betreffzeilen[0], /Hermes Starter/);
});

test("Doppelklick auf Wechsel zu Starter: beide Antworten melden Erfolg, und Starter ist vorgemerkt", async () => {
  const kunde = await proKunde("doppelklick");

  assert.deepEqual(await Promise.all([kunde.sende(ZU_STARTER), kunde.sende(ZU_STARTER)]), [ERLEDIGT, ERLEDIGT]);
  assert.deepEqual(await standVon(kunde), STARTER_IST_VORGEMERKT);
});

test("Starter ist schon vorgemerkt, noch ein Klick auf Wechsel zu Starter: Erfolg, auch wenn Stripe gerade keine Änderung annimmt, denn es ist nichts mehr zu tun", async () => {
  const kunde = await proKundeMitVorgemerktemStarter("schon_vorgemerkt");
  const ausfall = await nachbau.bestelle({ ...PHASEN_SETZEN, ...FEHLER_VON_STRIPE });

  const antwort = await kunde.sende(ZU_STARTER);
  await nachbau.nimmZurueck(ausfall);

  assert.deepEqual(antwort, ERLEDIGT);
  assert.deepEqual(await standVon(kunde), STARTER_IST_VORGEMERKT);
});

test("Gekündigtes Pro, Wechsel zu Starter, die Stripe-Meldung kommt an, bevor der Auftrag fertig ist: die Kündigung ist weg, Starter folgt, und die einzige Mail ist die zum Tarifwechsel am Monatsende", ZEITGRENZE, async (t) => {
  const kunde = await gekuendigterProKunde("meldung_zuerst");
  const angehalten = await nachbau.bestelle({ ...PHASEN_SETZEN, ausbleibt: true, wirkt: "sofort" });
  const bisher = (await nachbau.anfragen(PHASEN_SETZEN)).length;

  const antwort = kunde.sende(ZU_STARTER, KUENDIGUNG_GESEHEN);
  await nachbau.warteAufAnfragen(t, PHASEN_SETZEN, bisher + 1);
  await stripeMeldet("meldung_zuerst");
  await nachbau.nimmZurueck(angehalten);

  assert.deepEqual(await antwort, ERLEDIGT);
  assert.deepEqual(await standVon(kunde), STARTER_IST_VORGEMERKT);
  assert.deepEqual(await betreffzeilenAn("meldung_zuerst"), []);

  await monatGehtZuEnde("meldung_zuerst");
  assert.deepEqual(await standVon(kunde), STARTER_LAEUFT);
  const betreffzeilen = await betreffzeilenAn("meldung_zuerst");
  assert.equal(betreffzeilen.length, 1, `genau eine Mail, bekommen hat der Kunde: ${JSON.stringify(betreffzeilen)}`);
  assert.match(betreffzeilen[0], /Hermes Starter/);
});

test("Pro kündigen und gleich danach zu Starter wechseln, bevor die Bestätigung der Kündigung hinaus ist: sie entfällt, und es kommt auch keine Mail zur Rücknahme", async () => {
  const kunde = await proKunde("umentschieden");

  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_IST_GEKUENDIGT);
  assert.deepEqual(await kunde.sende(ZU_STARTER, KUENDIGUNG_GESEHEN), ERLEDIGT);

  assert.deepEqual(await standVon(kunde), STARTER_IST_VORGEMERKT);
  assert.deepEqual(await betreffzeilenAn("umentschieden"), []);
});

test("Wechsel zu Starter, danach Kündigen: nach dem bezahlten Monat ist das Abo zu Ende, Starter beginnt nicht", async () => {
  const kunde = await proKunde("doch_kuendigen");
  assert.deepEqual(await kunde.sende(ZU_STARTER), ERLEDIGT);

  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_IST_GEKUENDIGT);
  assert.deepEqual(await betreffzeilenAn("doch_kuendigen"), [KUENDIGUNG_BESTAETIGT]);

  await nachbau.wechsleMonat({ abo: kennungenVon("doch_kuendigen").abo, jetzt: PERIODE.ende });
  assert.deepEqual((await beiStripe("doch_kuendigen")).abos.map(({ status }) => status), ["canceled"]);
});

const proMitZeitplanOhneStarter = (name, felder) => bestandMitZeitplan(name, [phaseZu(PRO, PERIODE), phaseZu(PRO, FOLGEPERIODE)], { items: postenZu(PRO), ...felder });

test("Gekündigtes Pro mit einem Zeitplan ohne Starter, die Kündigung wird bei Stripe zurückgenommen: Pro läuft weiter, eine Mail bestätigt die Rücknahme mit Tarif, Preis und Datum", async () => {
  const kunde = await gekuendigterProKunde("im_portal", proMitZeitplanOhneStarter("im_portal", GEKUENDIGT));

  await nachbau.legeStripeBestandAn(proMitZeitplanOhneStarter("im_portal"));
  await stripeMeldet("im_portal");

  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  const mails = await mailsAn("im_portal");
  assert.deepEqual(mails.map(({ betreff }) => betreff), [RUECKNAHME]);
  const zeilen = mails[0].text.split("\n");
  const angaben = zeilen.filter((zeile) => /^(Plan|Price|Next payment):/.test(zeile));
  assert.deepEqual(angaben, ["Plan: Hermes Pro", "Price: €9.99 per month", "Next payment: 1 Jan 2030"]);
});

test("Dasselbe, aber Stripe gibt den Zeitplan beim ersten Mal nicht heraus: noch keine Mail, denn Hermes weiß nicht, ob Pro weiterläuft; die nächste Meldung bringt genau eine", async () => {
  await gekuendigterProKunde("spaeter_klar", proMitZeitplanOhneStarter("spaeter_klar", GEKUENDIGT));
  await nachbau.legeStripeBestandAn(proMitZeitplanOhneStarter("spaeter_klar"));
  await nachbau.bestelle({ ...aboLesen("spaeter_klar"), ...FEHLER_VON_STRIPE });

  await meldeAboAenderung("spaeter_klar");
  assert.deepEqual(await betreffzeilenAn("spaeter_klar"), []);

  await stripeMeldet("spaeter_klar");
  assert.deepEqual(await betreffzeilenAn("spaeter_klar"), [RUECKNAHME]);
});

for (const { fall, name, stoerung } of [
  { fall: "Stripe legt den Zeitplan nicht an", name: "nicht_angelegt", stoerung: { ...ZEITPLAN_ANLEGEN, ...FEHLER_VON_STRIPE } },
  { fall: "Stripe legt den Zeitplan an, aber die Antwort geht verloren", name: "antwort_weg", stoerung: { ...ZEITPLAN_ANLEGEN, ...FEHLER_VON_STRIPE, wirkt: "sofort" } },
  { fall: "Stripe nimmt die Phasen nicht an", name: "phasen_abgelehnt", stoerung: { ...PHASEN_SETZEN, ...ABLEHNUNG_VON_STRIPE } },
]) {
  test(`Gekündigtes Pro, Wechsel zu Starter scheitert (${fall}): 502 billing_unavailable, die Kündigung gilt weiter, keine Mail, der nächste Klick merkt Starter vor`, async () => {
    const kunde = await gekuendigterProKunde(name);
    await nachbau.bestelle(stoerung);

    assert.deepEqual(await kunde.sende(ZU_STARTER, KUENDIGUNG_GESEHEN), NICHT_VERFUEGBAR);
    assert.deepEqual(await standVon(kunde), PRO_IST_GEKUENDIGT);
    assert.deepEqual(await betreffzeilenAn(name), []);

    assert.deepEqual(await kunde.sende(ZU_STARTER, KUENDIGUNG_GESEHEN), ERLEDIGT);
    assert.deepEqual(await standVon(kunde), STARTER_IST_VORGEMERKT);
  });
}

test("Gekündigtes Pro, Wechsel zu Starter scheitert nach dem Anlegen des Zeitplans, der Kunde nimmt danach die Kündigung zurück: Pro läuft weiter, und erst dann kommt die Mail dazu", async () => {
  const kunde = await gekuendigterProKunde("dann_zurueck");
  await nachbau.bestelle({ ...PHASEN_SETZEN, ...ABLEHNUNG_VON_STRIPE });
  assert.deepEqual(await kunde.sende(ZU_STARTER, KUENDIGUNG_GESEHEN), NICHT_VERFUEGBAR);
  assert.deepEqual(await betreffzeilenAn("dann_zurueck"), []);

  assert.deepEqual(await kunde.sende(ZURUECKNEHMEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual(await betreffzeilenAn("dann_zurueck"), [RUECKNAHME]);
});

for (const { fall, name, danach } of [
  { fall: "beim Nachlesen steht die Kündigung noch", name: "nur_scheinbar", danach: GEKUENDIGT },
  { fall: "beim Nachlesen ist das Abo beendet", name: "beendet_dabei", danach: { status: "canceled", ended_at: PERIODE.beginn } },
]) {
  test(`Stripe nimmt den Wechsel zu Starter an, aber ${fall}: 502 statt einer falschen Zusage`, ZEITGRENZE, async (t) => {
    const kunde = await gekuendigterProKunde(name);
    const angehalten = await nachbau.bestelle({ ...PHASEN_SETZEN, ausbleibt: true, wirkt: "sofort" });
    const bisher = (await nachbau.anfragen(PHASEN_SETZEN)).length;

    const antwort = kunde.sende(ZU_STARTER, KUENDIGUNG_GESEHEN);
    await nachbau.warteAufAnfragen(t, PHASEN_SETZEN, bisher + 1);
    await nachbau.legeStripeBestandAn(proMitVorgemerktemStarter(name, danach));
    await nachbau.nimmZurueck(angehalten);

    assert.deepEqual(await antwort, NICHT_VERFUEGBAR);
  });
}

for (const { fall, name, bestand, kopie, error } of [
  { fall: "Pro ist inzwischen gekündigt, und die Seite hat den Kunden nicht darauf hingewiesen", name: "ungesehen", bestand: proBestand("ungesehen", GEKUENDIGT), kopie: gekuendigteKopieVon("ungesehen", { planSlug: "business" }), error: "cancellation_pending" },
  {
    fall: "am Abo hängt ein Zeitplan mit einem unbekannten Preis",
    name: "fremder_zeitplan",
    bestand: bestandMitZeitplan("fremder_zeitplan", [phaseZu(PRO, PERIODE), phaseZu(UNBEKANNTER_PREIS, FOLGEPERIODE)], { items: postenZu(PRO) }),
    kopie: kopieVon("fremder_zeitplan", { planSlug: "business" }),
    error: "subscription_unclear",
  },
]) {
  test(`Wechsel zu Starter, ${fall}: 409 ${error}, keine Mail, und bei Stripe bleibt alles, wie es war`, async () => {
    const kunde = await angemeldeterKunde(name, bestand, kopie);
    const vorher = await beiStripe(name);

    assert.deepEqual(await kunde.sende(ZU_STARTER), abgewiesen(error));
    assert.deepEqual(await beiStripe(name), vorher);
    assert.deepEqual(await betreffzeilenAn(name), []);
  });
}

test("Wechsel zu Starter mit ungültigem liftsCancellation: 400 invalid_body, und auch danach ist bei Stripe alles, wie es war", async () => {
  const kunde = await proKunde("ungueltig");
  const vorher = await beiStripe("ungueltig");

  assert.deepEqual(await kunde.sende(ZU_STARTER, { body: { liftsCancellation: "ja" } }), { status: 400, body: { error: "invalid_body" } });
  assert.deepEqual(await kunde.sende(BEI_PRO_BLEIBEN), ERLEDIGT, "ein gültiger Auftrag danach, er läuft hinter allem, was der abgewiesene noch täte");
  assert.deepEqual(await beiStripe("ungueltig"), vorher);
});

test("Starter ist vorgemerkt, der Kunde bleibt bei Pro: die Vormerkung ist weg, und Pro läuft auch nach dem Monatsende weiter, ohne Mail", async () => {
  const kunde = await proKundeMitVorgemerktemStarter("bleibt_pro");

  assert.deepEqual(await kunde.sende(BEI_PRO_BLEIBEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);

  await monatGehtZuEnde("bleibt_pro");
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual(await betreffzeilenAn("bleibt_pro"), []);
});

test("Starter ist vorgemerkt und Pro inzwischen gekündigt, der Kunde klickt im alten Tab auf „Bei Pro bleiben“: nur die Vormerkung ist weg, die Kündigung bleibt, ohne Mail", async () => {
  const kunde = await gekuendigterProKunde("alter_tab", proMitVorgemerktemStarter("alter_tab", GEKUENDIGT));

  assert.deepEqual(await kunde.sende(BEI_PRO_BLEIBEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_IST_GEKUENDIGT);
  assert.deepEqual(await betreffzeilenAn("alter_tab"), []);
});

test("Starter gilt inzwischen, der Kunde klickt im alten Tab auf „Bei Pro bleiben“: 409 already_on_plan, und bei Stripe bleibt alles, wie es war", async () => {
  const kunde = await angemeldeterKunde("zu_spaet", starterBestand("zu_spaet"), kopieVon("zu_spaet"));
  const vorher = await beiStripe("zu_spaet");

  assert.deepEqual(await kunde.sende(BEI_PRO_BLEIBEN), abgewiesen("already_on_plan"));
  assert.deepEqual(await beiStripe("zu_spaet"), vorher);
});

test("Am gekündigten Pro hängt ein Zeitplan ohne Starter, der Kunde klickt im alten Tab auf „Bei Pro bleiben“: Erfolg, und bei Stripe bleibt alles, wie es war", async () => {
  const kunde = await gekuendigterProKunde("nichts_vorgemerkt", proMitZeitplanOhneStarter("nichts_vorgemerkt", GEKUENDIGT));
  const vorher = await beiStripe("nichts_vorgemerkt");

  assert.deepEqual(await kunde.sende(BEI_PRO_BLEIBEN), ERLEDIGT);
  assert.deepEqual(await beiStripe("nichts_vorgemerkt"), vorher);
});

test("„Bei Pro bleiben“, aber Stripe löst die Vormerkung nicht: 502 billing_unavailable, Starter bleibt vorgemerkt, der nächste Klick gelingt", async () => {
  const kunde = await proKundeMitVorgemerktemStarter("nicht_geloest");
  await nachbau.bestelle({ ...ZEITPLAN_LOESEN, ...FEHLER_VON_STRIPE });

  assert.deepEqual(await kunde.sende(BEI_PRO_BLEIBEN), NICHT_VERFUEGBAR);
  assert.deepEqual(await standVon(kunde), STARTER_IST_VORGEMERKT);

  assert.deepEqual(await kunde.sende(BEI_PRO_BLEIBEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
});

test("Starter mit unbezahltem Wechsel zu Pro, der Kunde bricht den Wechsel ab: die Rechnung dafür ist storniert, Starter läuft weiter, ohne Mail", async () => {
  const kunde = await kundeMitUnbezahltemWechsel("abbrechen");

  assert.deepEqual(await kunde.sende(PRO_WECHSEL_ABBRECHEN), ERLEDIGT);
  assert.deepEqual((await beiStripe("abbrechen")).rechnungen.map(({ status }) => status), ["void"]);
  assert.deepEqual(await standVon(kunde), STARTER_LAEUFT);
  assert.deepEqual(await betreffzeilenAn("abbrechen"), []);
});

test("Der Kunde bricht den Wechsel zu Pro ab, aber Stripe storniert die Rechnung nicht: 502 billing_unavailable, denn Pro kann noch abgebucht werden", async () => {
  const kunde = await kundeMitUnbezahltemWechsel("kein_storno");
  await nachbau.bestelle({ ...rechnungStornieren("kein_storno"), ...ABLEHNUNG_VON_STRIPE });

  assert.deepEqual(await kunde.sende(PRO_WECHSEL_ABBRECHEN), NICHT_VERFUEGBAR);
});

test("Pro ist inzwischen bezahlt, der Abbruch des Wechsels kommt zu spät: 409 already_on_plan, und bei Stripe bleibt alles, wie es war", async () => {
  const kunde = await proKunde("schon_bezahlt");
  const vorher = await beiStripe("schon_bezahlt");

  assert.deepEqual(await kunde.sende(PRO_WECHSEL_ABBRECHEN), abgewiesen("already_on_plan"));
  assert.deepEqual(await beiStripe("schon_bezahlt"), vorher);
});

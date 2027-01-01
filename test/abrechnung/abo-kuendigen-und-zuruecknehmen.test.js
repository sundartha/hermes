import assert from "node:assert/strict";
import { after, test } from "node:test";
import { format } from "node:util";

import { starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { schweigeBisZurFrist } from "../gemeinsam/nachbau.js";
import {
  GEKUENDIGT,
  PERIODE,
  PRO,
  STARTER,
  VORPERIODE,
  aboVon,
  bestandMitZeitplan,
  gekuendigteKopieVon,
  kennungenVon,
  kopieVon,
  phaseZu,
  postenZu,
  proMitVorgemerktemStarter,
  rechnungVon,
  starterBestand,
  starterMitUnbezahltemWechselZuPro,
} from "../gemeinsam/stripe-bestand.js";

const STAND = "/api/self-service/billing/subscription";
const KUENDIGEN = `${STAND}/cancel`;
const ZURUECKNEHMEN = `${STAND}/resume`;
const UEBERSICHT = "/api/self-service/state";
const ERLEDIGT = Object.freeze({ status: 200, body: { status: "done" } });
const NICHT_VERFUEGBAR = Object.freeze({ status: 502, body: { error: "billing_unavailable" } });
const FEHLER_VON_STRIPE = Object.freeze({ status: 500, inhalt: JSON.stringify({ error: { type: "api_error", message: "interner Text von Stripe" } }) });
const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const STRIPE_SCHREIBFRIST_MS = 15_000;

const { nachbau, angemeldeterKunde, angemeldeterBesucher, beiStripe, mailsAn, meldeAboAenderung, protokoll, weiteresHermes } = await starteHermesMitNachbau({ after });

const ABO_LISTE = Object.freeze({ methode: "GET", pfad: "/v1/subscriptions" });
const aboAendern = (name) => ({ methode: "POST", pfad: `/v1/subscriptions/${kennungenVon(name).abo}` });
const zeitplanLoesen = (name) => ({ methode: "POST", pfad: `/v1/subscription_schedules/${kennungenVon(name).zeitplan}/release` });
const rechnungStornieren = (name) => ({ methode: "POST", pfad: `/v1/invoices/${kennungenVon(name).rechnung}/void` });

const starterMitAltemZeitplan = (name, felder) => bestandMitZeitplan(name, [phaseZu(PRO, VORPERIODE), phaseZu(STARTER, PERIODE)], felder);

async function standVon(kunde) {
  const { status, body } = await kunde.hole(STAND);
  assert.equal(status, 200, `der Kunde bekommt den Stand seines Abos, Antwort: ${JSON.stringify(body)}`);
  const { planSlug, zustand, cancelAt, scheduledChange, nextCharge } = body.subscription;
  return { planSlug, zustand, cancelAt, scheduledChange, nextCharge };
}

async function kuendigungInDerUebersicht(kunde) {
  const { status, body } = await kunde.hole(UEBERSICHT);
  assert.equal(status, 200, `die Übersicht des Kunden lädt, Antwort: ${JSON.stringify(body)}`);
  return body.subscription.cancelAtPeriodEnd;
}

async function rechnungsstatusBeiStripe(name) {
  const { rechnungen } = await beiStripe(name);
  return rechnungen.map(({ status }) => status);
}

const ENDET_MIT_DEM_BEZAHLTEN_MONAT = Object.freeze({ planSlug: "starter", zustand: "aktiv", cancelAt: PERIODE.ende, scheduledChange: null, nextCharge: null });
const LAEUFT_WEITER = Object.freeze({ planSlug: "starter", zustand: "aktiv", cancelAt: null, scheduledChange: null, nextCharge: { amountCents: 594, currency: "eur", at: PERIODE.ende } });

test("Kündigen: das Abo läuft bis zum Ende des bezahlten Monats, danach wird nichts mehr abgebucht, und die Übersicht zeigt die Kündigung sofort", async () => {
  const kunde = await angemeldeterKunde("kuendigen", starterBestand("kuendigen"), kopieVon("kuendigen"));

  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), ENDET_MIT_DEM_BEZAHLTEN_MONAT);
  assert.equal(await kuendigungInDerUebersicht(kunde), true);
});

test("Doppelklick auf Kündigen, ein weiterer Klick und die Meldung von Stripe: jede Antwort ist Erfolg, der Kunde bekommt genau eine Bestätigung", async () => {
  const kunde = await angemeldeterKunde("doppelklick", starterBestand("doppelklick"), kopieVon("doppelklick"));

  assert.deepEqual(await Promise.all([kunde.sende(KUENDIGEN), kunde.sende(KUENDIGEN)]), [ERLEDIGT, ERLEDIGT]);
  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);
  assert.equal((await meldeAboAenderung("doppelklick")).status, 200);

  assert.deepEqual((await mailsAn("doppelklick")).map(({ betreff }) => betreff), ["Confirmation of your cancellation"]);
  assert.deepEqual(await standVon(kunde), ENDET_MIT_DEM_BEZAHLTEN_MONAT);
});

test("Schon gekündigt, aber Hermes weiß es noch nicht: nach einem weiteren Klick nennt die eine Bestätigung den Eingang der ersten Kündigung", async () => {
  const kunde = await angemeldeterKunde("schon_gekuendigt", starterBestand("schon_gekuendigt", { abos: [aboVon("schon_gekuendigt", GEKUENDIGT)] }), kopieVon("schon_gekuendigt"));

  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);

  const eingangJeMail = (await mailsAn("schon_gekuendigt")).map(({ text }) => text.split("\n").filter((zeile) => /^Received:/.test(zeile)));
  assert.deepEqual(eingangJeMail, [["Received: 1 Jan 2026, 01:00 (Berlin time)"]]);
});

test("Kündigen bei überfälliger Zahlung: die Kündigung gilt, die Rechnung für den genutzten Monat bleibt offen", async () => {
  const bestand = starterBestand("ueberfaellig", {
    abos: [aboVon("ueberfaellig", { status: "past_due", latest_invoice: "in_ueberfaellig" })],
    rechnungen: [rechnungVon("ueberfaellig", { status: "open", amount_remaining: 594 })],
  });
  const kunde = await angemeldeterKunde("ueberfaellig", bestand, kopieVon("ueberfaellig", { zustand: "zahlung_offen" }));

  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), { ...ENDET_MIT_DEM_BEZAHLTEN_MONAT, zustand: "zahlung_offen" });
  assert.deepEqual(await rechnungsstatusBeiStripe("ueberfaellig"), ["open"]);
});

test("Kündigen bei vorgemerktem Wechsel zu Starter: Pro läuft bis zum Ende des bezahlten Monats, und bei Stripe hängt kein Zeitplan mehr am Abo", async () => {
  const kunde = await angemeldeterKunde("vorgemerkt", proMitVorgemerktemStarter("vorgemerkt"), kopieVon("vorgemerkt", { planSlug: "business" }));

  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), { ...ENDET_MIT_DEM_BEZAHLTEN_MONAT, planSlug: "business" });
  assert.deepEqual((await beiStripe("vorgemerkt")).abos.map(({ schedule }) => schedule), [null]);
});

for (const { fall, name, felder, kopie } of [
  { fall: "Kündigen bei unbezahltem Wechsel zu Pro", name: "wechsel", felder: {}, kopie: kopieVon("wechsel") },
  { fall: "Noch einmal kündigen, weil ein unbezahlter Wechsel zu Pro offen blieb", name: "wechsel_blieb", felder: GEKUENDIGT, kopie: gekuendigteKopieVon("wechsel_blieb") },
]) {
  test(`${fall}: die Kündigung gilt, und die Rechnung für den Wechsel ist storniert`, async () => {
    const kunde = await angemeldeterKunde(name, starterBestand(name, starterMitUnbezahltemWechselZuPro(name, felder)), kopie);

    assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);
    assert.deepEqual(await standVon(kunde), ENDET_MIT_DEM_BEZAHLTEN_MONAT);
    assert.deepEqual(await rechnungsstatusBeiStripe(name), ["void"]);
  });
}

test("Stripe storniert die Rechnung für den Wechsel zu Pro nicht: die Kündigung gilt trotzdem, und der Kunde bekommt Erfolg", async () => {
  const kunde = await angemeldeterKunde("kein_storno", starterBestand("kein_storno", starterMitUnbezahltemWechselZuPro("kein_storno")), kopieVon("kein_storno"));
  await nachbau.bestelle({ ...rechnungStornieren("kein_storno"), ...FEHLER_VON_STRIPE });

  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), ENDET_MIT_DEM_BEZAHLTEN_MONAT);
});

test("Schon gekündigt, und beim Lösen des vorgemerkten Wechsels verschwindet die Kündigung bei Stripe: nach dem Klick auf Kündigen gilt sie wieder", ZEITGRENZE, async (t) => {
  const kunde = await angemeldeterKunde("verschwunden", proMitVorgemerktemStarter("verschwunden", GEKUENDIGT), gekuendigteKopieVon("verschwunden", { planSlug: "business" }));
  const angehalten = await nachbau.bestelle({ ...zeitplanLoesen("verschwunden"), ausbleibt: true, wirkt: "sofort" });

  const antwort = kunde.sende(KUENDIGEN);
  await nachbau.warteAufAnfragen(t, zeitplanLoesen("verschwunden"));
  await nachbau.legeStripeBestandAn({ abos: [aboVon("verschwunden", { items: postenZu(PRO) })] });
  await nachbau.nimmZurueck(angehalten);

  assert.deepEqual(await antwort, ERLEDIGT);
  assert.deepEqual(await standVon(kunde), { ...ENDET_MIT_DEM_BEZAHLTEN_MONAT, planSlug: "business" });
});

test("Stripe löst den vorgemerkten Wechsel, aber die Antwort geht verloren: der Kunde bekommt Erfolg, und die Kündigung gilt", async () => {
  const kunde = await angemeldeterKunde("antwort_weg", proMitVorgemerktemStarter("antwort_weg"), kopieVon("antwort_weg", { planSlug: "business" }));
  await nachbau.bestelle({ ...zeitplanLoesen("antwort_weg"), ...FEHLER_VON_STRIPE, wirkt: "sofort" });

  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), { ...ENDET_MIT_DEM_BEZAHLTEN_MONAT, planSlug: "business" });
});

test("Während Hermes den alten Zeitplan löst, entsteht bei Stripe ein unbezahlter Wechsel zu Pro, und das Lösen scheitert: die Kündigung gilt, und auch die neue Rechnung ist storniert", ZEITGRENZE, async (t) => {
  const kunde = await angemeldeterKunde("frischer_stand", starterMitAltemZeitplan("frischer_stand"), kopieVon("frischer_stand"));
  const angehalten = await nachbau.bestelle({ ...zeitplanLoesen("frischer_stand"), ausbleibt: true });

  const antwort = kunde.sende(KUENDIGEN);
  await nachbau.warteAufAnfragen(t, zeitplanLoesen("frischer_stand"));
  await nachbau.legeStripeBestandAn(starterMitUnbezahltemWechselZuPro("frischer_stand"));
  await nachbau.bestelle({ ...zeitplanLoesen("frischer_stand"), ...FEHLER_VON_STRIPE });
  await nachbau.nimmZurueck(angehalten);

  assert.deepEqual(await antwort, ERLEDIGT);
  assert.deepEqual(await standVon(kunde), ENDET_MIT_DEM_BEZAHLTEN_MONAT);
  assert.deepEqual(await rechnungsstatusBeiStripe("frischer_stand"), ["void"]);
});

test("Stripe löst den vorgemerkten Wechsel nicht: 502 billing_unavailable, Pro und der Wechsel zu Starter bleiben, und der Kunde bekommt keine Bestätigung", async () => {
  const kunde = await angemeldeterKunde("nicht_geloest", proMitVorgemerktemStarter("nicht_geloest"), kopieVon("nicht_geloest", { planSlug: "business" }));
  const vorher = await standVon(kunde);
  await nachbau.bestelle({ ...zeitplanLoesen("nicht_geloest"), ...FEHLER_VON_STRIPE });

  assert.deepEqual(await kunde.sende(KUENDIGEN), NICHT_VERFUEGBAR);
  assert.deepEqual(vorher.scheduledChange, { planSlug: "starter", at: PERIODE.ende });
  assert.deepEqual(await standVon(kunde), vorher);
  assert.deepEqual(await mailsAn("nicht_geloest"), []);
});

test("Stripe fällt nach dem Lösen des vorgemerkten Wechsels aus: 502 billing_unavailable ohne Bestätigung, der nächste Klick vollendet die Kündigung", async () => {
  const kunde = await angemeldeterKunde("halb", proMitVorgemerktemStarter("halb"), kopieVon("halb", { planSlug: "business" }));
  await nachbau.bestelle({ ...aboAendern("halb"), ...FEHLER_VON_STRIPE });

  assert.deepEqual(await kunde.sende(KUENDIGEN), NICHT_VERFUEGBAR);
  assert.equal(await kuendigungInDerUebersicht(kunde), false, "die Übersicht zeigt keine Kündigung, die nicht gilt");
  assert.deepEqual(await mailsAn("halb"), []);

  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), { ...ENDET_MIT_DEM_BEZAHLTEN_MONAT, planSlug: "business" });
});

test("Stripe fällt gleich nach der Kündigung aus: der Kunde bekommt Erfolg, und die spätere Meldung von Stripe bringt die eine Bestätigung", ZEITGRENZE, async (t) => {
  const kunde = await angemeldeterKunde("danach", starterBestand("danach"), kopieVon("danach"));
  const angehalten = await nachbau.bestelle({ ...aboAendern("danach"), ausbleibt: true, wirkt: "sofort" });

  const antwort = kunde.sende(KUENDIGEN);
  await nachbau.warteAufAnfragen(t, aboAendern("danach"));
  await nachbau.bestelle({ ...ABO_LISTE, ...FEHLER_VON_STRIPE });
  await nachbau.nimmZurueck(angehalten);

  assert.deepEqual(await antwort, ERLEDIGT);
  assert.deepEqual(await mailsAn("danach"), []);
  assert.equal((await meldeAboAenderung("danach")).status, 200);
  assert.deepEqual((await mailsAn("danach")).map(({ betreff }) => betreff), ["Confirmation of your cancellation"]);
});

test("Nach der Kündigung scheitert die Bereitstellung der Nummer: der Kunde bekommt trotzdem Erfolg, und die Kündigung gilt", async () => {
  const kunde = await angemeldeterKunde("ohne_nummer", starterBestand("ohne_nummer"), kopieVon("ohne_nummer"));
  const bei = await weiteresHermes({}, async () => {
    throw new Error("Nummernbestand nicht erreichbar");
  });

  assert.deepEqual(await kunde.sende(KUENDIGEN, { bei }), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), ENDET_MIT_DEM_BEZAHLTEN_MONAT);
});

test("Die Kündigung eines Kunden hängt bei Stripe: ein anderer Kunde kann trotzdem kündigen, danach wird auch die erste fertig", ZEITGRENZE, async (t) => {
  const erster = await angemeldeterKunde("erster", starterBestand("erster"), kopieVon("erster"));
  const zweiter = await angemeldeterKunde("zweiter", starterBestand("zweiter"), kopieVon("zweiter"));
  const angehalten = await nachbau.bestelle({ ...aboAendern("erster"), ausbleibt: true });

  const antwort = erster.sende(KUENDIGEN);
  await nachbau.warteAufAnfragen(t, aboAendern("erster"));
  assert.deepEqual(await zweiter.sende(KUENDIGEN), ERLEDIGT);
  assert.equal((await standVon(erster)).cancelAt, null, "die Kündigung des ersten Kunden hängt noch");

  await nachbau.nimmZurueck(angehalten);
  assert.deepEqual(await antwort, ERLEDIGT, "der erste Kunde bekommt Erfolg, sobald Stripe antwortet");
});

test("Noch nie gekauft, Kündigen: 409 no_customer", async () => {
  const besucher = await angemeldeterBesucher("nie_gekauft");
  assert.deepEqual(await besucher.sende(KUENDIGEN), { status: 409, body: { error: "no_customer" } });
});

for (const { fall, name, abos, error } of [
  { fall: "Abo beendet", name: "beendet", abos: [aboVon("beendet", { status: "canceled", ended_at: PERIODE.beginn })], error: "no_subscription" },
  { fall: "Zwei laufende Abos", name: "zwei", abos: [aboVon("zwei"), aboVon("zwei", { id: "sub_zwei_pro", items: postenZu(PRO) })], error: "subscription_unclear" },
]) {
  test(`${fall}, Kündigen: 409 ${error}, und bei Stripe bleibt alles, wie es war`, async () => {
    const kunde = await angemeldeterKunde(name, starterBestand(name, { abos }));
    const vorher = await beiStripe(name);

    assert.deepEqual(await kunde.sende(KUENDIGEN), { status: 409, body: { error } });
    assert.deepEqual(await beiStripe(name), vorher);
  });
}

test("Fremde Kennungen in der Anfrage haben keine Wirkung: gekündigt wird nur das eigene Abo", async () => {
  const fremd = kennungenVon("fremd");
  await nachbau.legeStripeBestandAn(starterBestand("fremd"));
  const kunde = await angemeldeterKunde("eigen", starterBestand("eigen"), kopieVon("eigen"));
  const vorher = await beiStripe("fremd");

  const angaben = { customer: fremd.kunde, customerId: fremd.kunde, subscription: fremd.abo, subscriptionId: fremd.abo };
  assert.deepEqual(await kunde.sende(`${KUENDIGEN}?${new URLSearchParams(angaben)}`, { body: angaben }), ERLEDIGT);

  assert.deepEqual(await beiStripe("fremd"), vorher);
  assert.deepEqual(await standVon(kunde), ENDET_MIT_DEM_BEZAHLTEN_MONAT);
});

test("Kündigung zurücknehmen: das Abo läuft weiter, die nächste Abbuchung steht wieder im Stand, und eine Mail bestätigt die Rücknahme mit Tarif, Preis und Datum", async () => {
  const kunde = await angemeldeterKunde("zuruecknehmen", starterBestand("zuruecknehmen", { abos: [aboVon("zuruecknehmen", GEKUENDIGT)] }), gekuendigteKopieVon("zuruecknehmen"));

  assert.deepEqual(await kunde.sende(ZURUECKNEHMEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), LAEUFT_WEITER);
  assert.equal(await kuendigungInDerUebersicht(kunde), false);

  const mails = await mailsAn("zuruecknehmen");
  assert.deepEqual(mails.map(({ betreff }) => betreff), ["Your cancellation has been withdrawn"]);
  const zeilen = mails[0].text.split("\n");
  const angaben = zeilen.filter((zeile) => /^(Plan|Price|Next payment):/.test(zeile));
  assert.deepEqual(angaben, ["Plan: Hermes Starter", "Price: €4.99 per month", "Next payment: 1 Jan 2030"]);
});

test("Kündigung zurücknehmen, während noch ein alter Zeitplan am Abo hängt: das Abo läuft weiter", async () => {
  const kunde = await angemeldeterKunde("mit_zeitplan", starterMitAltemZeitplan("mit_zeitplan", GEKUENDIGT), gekuendigteKopieVon("mit_zeitplan"));

  assert.deepEqual(await kunde.sende(ZURUECKNEHMEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), LAEUFT_WEITER);
});

test("Zurücknehmen ohne Kündigung bei vorgemerktem Wechsel zu Starter: Erfolg, und bei Stripe bleibt alles, auch der Wechsel, wie es war", async () => {
  const kunde = await angemeldeterKunde("nichts_zu_tun", proMitVorgemerktemStarter("nichts_zu_tun"), kopieVon("nichts_zu_tun", { planSlug: "business" }));
  const vorher = await beiStripe("nichts_zu_tun");

  assert.deepEqual(await kunde.sende(ZURUECKNEHMEN), ERLEDIGT);
  assert.deepEqual(await beiStripe("nichts_zu_tun"), vorher);
});

test("Stripe nimmt die Kündigung nicht zurück: 502 billing_unavailable, die Übersicht zeigt sie weiter, keine Mail, der nächste Klick nimmt sie zurück", async () => {
  const kunde = await angemeldeterKunde("ruecknahme_aus", starterBestand("ruecknahme_aus", { abos: [aboVon("ruecknahme_aus", GEKUENDIGT)] }), gekuendigteKopieVon("ruecknahme_aus"));
  await nachbau.bestelle({ ...aboAendern("ruecknahme_aus"), ...FEHLER_VON_STRIPE });

  assert.deepEqual(await kunde.sende(ZURUECKNEHMEN), NICHT_VERFUEGBAR);
  assert.equal(await kuendigungInDerUebersicht(kunde), true);
  assert.deepEqual(await mailsAn("ruecknahme_aus"), []);

  assert.deepEqual(await kunde.sende(ZURUECKNEHMEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), LAEUFT_WEITER);
});

test("Kündigen und Zurücknehmen stehen im Protokoll des Betreibers mit Mandant und Ausgang, auch der Versuch, der an Stripe scheitert", async () => {
  const kunde = await angemeldeterKunde("im_protokoll", starterBestand("im_protokoll"), kopieVon("im_protokoll"));
  await nachbau.bestelle({ ...aboAendern("im_protokoll"), ...FEHLER_VON_STRIPE });

  assert.deepEqual(await kunde.sende(KUENDIGEN), NICHT_VERFUEGBAR);
  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);
  assert.deepEqual(await kunde.sende(ZURUECKNEHMEN), ERLEDIGT);

  const auftraege = protokoll.filter((zeile) => zeile.startsWith("self_service_subscription_") && zeile.includes("tenant=t_sub-im_protokoll "));
  assert.deepEqual(auftraege, [
    "self_service_subscription_cancel tenant=t_sub-im_protokoll outcome=billing_unavailable",
    "self_service_subscription_cancel tenant=t_sub-im_protokoll outcome=done",
    "self_service_subscription_resume tenant=t_sub-im_protokoll outcome=done",
  ]);
});

test("Kündigen, Stripe antwortet nicht: nach 15 Sekunden bekommt der Kunde 502 billing_unavailable, der nächste Klick gelingt", ZEITGRENZE, async (t) => {
  const kunde = await angemeldeterKunde("schweigen", starterBestand("schweigen"), kopieVon("schweigen"));

  const antwort = await schweigeBisZurFrist(t, nachbau, { weg: aboAendern("schweigen"), fristMs: STRIPE_SCHREIBFRIST_MS, anfrage: () => kunde.sende(KUENDIGEN) });

  assert.deepEqual(antwort, NICHT_VERFUEGBAR);
  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), ENDET_MIT_DEM_BEZAHLTEN_MONAT);
});

test("Stripe beantwortet die Kündigung mit einem Kartenfehler: 502 billing_unavailable, und die Freigabekennung aus dem Fehler steht in keinem Protokoll", async (t) => {
  const kunde = await angemeldeterKunde("kartenfehler", starterBestand("kartenfehler"), kopieVon("kartenfehler"));
  const freigabe = "pi_im_fehler_secret_erfunden";
  const kartenfehler = { type: "card_error", code: "card_declined", message: "Your card was declined.", payment_intent: { id: "pi_im_fehler", client_secret: freigabe } };
  await nachbau.bestelle({ ...aboAendern("kartenfehler"), status: 402, inhalt: JSON.stringify({ error: kartenfehler }) });
  const zeilen = [];
  for (const art of ["log", "info", "warn", "error", "debug"]) t.mock.method(console, art, (...teile) => zeilen.push(format(...teile)));

  assert.deepEqual(await kunde.sende(KUENDIGEN), NICHT_VERFUEGBAR);
  assert.deepEqual([...zeilen, ...protokoll].filter((zeile) => zeile.includes(freigabe)), []);
});

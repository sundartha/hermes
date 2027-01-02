import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { widerrufZustimmung } from "../../src/i18n/eingang.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { OEFFENTLICHE_ADRESSE, mandantVon, starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { FOLGEPERIODE, GEKUENDIGT, PAKET_PREISE, PERIODE, STARTER, aboVon, gekuendigteKopieVon, kennungenVon, kopieVon, postenZu, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { kontingentAus } from "../helpers/freie-minuten.js";

const KAUFEN = "/api/self-service/billing/minute-packs";
const UEBERSICHT = "/api/self-service/state?sprache=de";
const { text: WORTLAUT, fassung } = widerrufZustimmung("de");
const ZWEI_STUNDEN_MS = 7_200_000;
const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const RECHNUNG_ANLEGEN = Object.freeze({ methode: "POST", pfad: "/v1/invoices" });
const RECHNUNG_LESEN = Object.freeze({ methode: "GET", pfad: "/v1/invoices/{invoice}" });
const RECHNUNG_BEZAHLEN = Object.freeze({ methode: "POST", pfad: "/v1/invoices/{invoice}/pay" });
const ZAHLUNG_BESTAETIGEN = Object.freeze({ methode: "POST", pfad: "/v1/payment_intents/{intent}/confirm" });
const RECHNUNG_ABSCHLIESSEN = Object.freeze({ methode: "POST", pfad: "/v1/invoices/{invoice}/finalize" });
const AUSFALL = Object.freeze({ status: 500, inhalt: JSON.stringify({ error: { type: "api_error", message: "interner Text von Stripe" } }) });

const ERLEDIGT_10 = Object.freeze({ status: 200, body: { status: "done", minutes: 10 } });
const LAEUFT_NOCH = Object.freeze({ status: 200, body: { status: "processing" } });
const ABGELEHNT = Object.freeze({ status: 402, body: { error: "payment_failed" } });
const NICHT_VERFUEGBAR = Object.freeze({ status: 502, body: { error: "billing_unavailable" } });
const abgewiesen = (error) => ({ status: 409, body: { error } });

const { nachbau, sql, angemeldeterKunde, beiStripe, zahlungZu, stelleZu, stripeEreignis, stuendlicherAbgleich, meldeAboAenderung, weiteresHermes, mailsAn } = await starteHermesMitNachbau({ after });

const bestandVon = (name, bestand) => {
  const { kunde, karte } = kennungenVon(name);
  return starterBestand(name, {
    preise: [STARTER, ...Object.values(PAKET_PREISE)],
    zahlungsmittel: [{ id: karte, type: "card", customer: kunde, card: { brand: "visa", exp_month: 12, exp_year: 2031, funding: "credit", last4: "4242" } }],
    rechnungen: [],
    ...bestand,
  });
};
const kundeMitStarter = (name, bestand, kopie = kopieVon(name, { currentPeriodStart: PERIODE.beginn })) => angemeldeterKunde(name, bestandVon(name, bestand), kopie);
const karteGeht = (name, zahlung) => ({ zahlungsausgaenge: [{ id: kennungenVon(name).karte, zahlung }] });
const kaufe = (kunde, felder, bei) => kunde.sende(KAUFEN, { bei, body: { paket: "small", auftrag: randomUUID(), sprache: "de", zustimmung: { fassung }, ...felder } });

async function minutenVon(kunde) {
  const { quota } = (await kunde.hole(UEBERSICHT)).body;
  return { gesamt: quota.includedMinutes, uebrig: quota.remainingMinutes };
}
const NUR_TARIF = Object.freeze({ gesamt: 30, uebrig: 30 });
const MIT_10_MEHR = Object.freeze({ gesamt: 40, uebrig: 40 });

const rechnungenVon = async (name) => (await beiStripe(name)).rechnungen.map(({ status, amount_paid: bezahlt }) => ({ status, bezahlt }));
const EINMAL_599 = Object.freeze([{ status: "paid", bezahlt: 599 }]);

async function zweiStundenSpaeter(geschieht) {
  steuereTestUhr({ art: "vorstellen", ms: ZWEI_STUNDEN_MS });
  try {
    await geschieht();
  } finally {
    steuereTestUhr({ art: "vorstellen", ms: -ZWEI_STUNDEN_MS });
  }
}

for (const { paket, minuten, cent } of [
  { paket: "small", minuten: 10, cent: 599 },
  { paket: "medium", minuten: 30, cent: 1299 },
  { paket: "large", minuten: 60, cent: 2299 },
]) {
  test(`Ein Kunde mit Starter kauft ${minuten} Minuten: seine Karte zahlt einmal ${cent} Cent, und die Minuten stehen sofort in der Übersicht`, async () => {
    const kunde = await kundeMitStarter(`kauf_${paket}`);

    assert.deepEqual(await kaufe(kunde, { paket }), { status: 200, body: { status: "done", minutes: minuten } });

    const [{ id, status, amount_paid: bezahlt }] = (await beiStripe(`kauf_${paket}`)).rechnungen;
    assert.deepEqual({ status, bezahlt, mit: (await zahlungZu(id)).payment_method }, { status: "paid", bezahlt: cent, mit: kennungenVon(`kauf_${paket}`).karte });
    assert.deepEqual(await minutenVon(kunde), { gesamt: 30 + minuten, uebrig: 30 + minuten });
  });
}

test("Zwei Käufe nacheinander zählen beide, und der Kunde bekommt je Kauf eine Bestellbestätigung", async () => {
  const kunde = await kundeMitStarter("zweimal");

  await kaufe(kunde, { paket: "small" });
  await kaufe(kunde, { paket: "medium" });

  assert.deepEqual(await minutenVon(kunde), { gesamt: 70, uebrig: 70 });
  const betreffe = (await mailsAn("zweimal")).map(({ betreff }) => betreff);
  assert.deepEqual(betreffe.toSorted(), ["Deine Bestellbestätigung: 10 Minuten für Hermes", "Deine Bestellbestätigung: 30 Minuten für Hermes"]);
});

test("Ein Kunde mit Starter zum heutigen Preis kauft 30 Minuten dazu: das Verhältnis der Tarife in seiner Übersicht bleibt 1", async () => {
  const bei = await weiteresHermes({ minutenJeTarif: kontingentAus({ MINUTEN_STARTER: "20", STRIPE_STARTER_PRICE_ID: STARTER.id }) });
  const kunde = await kundeMitStarter("verhaeltnis", {}, kopieVon("verhaeltnis", { currentPeriodStart: PERIODE.beginn, preisKennung: STARTER.id }));

  await kaufe(kunde, { paket: "medium" }, bei);

  const { quota, subscription } = (await kunde.hole(UEBERSICHT, bei)).body;
  assert.deepEqual({ minuten: quota.includedMinutes, talkTimeRatio: subscription.talkTimeRatio }, { minuten: 50, talkTimeRatio: 1 });
});

test("Ein Doppelklick auf Kaufen schickt denselben Auftrag zweimal: die Karte zahlt einmal, die Minuten zählen einmal", async () => {
  const kunde = await kundeMitStarter("doppelklick");
  const auftrag = randomUUID();

  const antworten = await Promise.all([kaufe(kunde, { auftrag }), kaufe(kunde, { auftrag })]);

  assert.deepEqual(antworten, [ERLEDIGT_10, ERLEDIGT_10]);
  assert.deepEqual(await rechnungenVon("doppelklick"), EINMAL_599);
  assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);
});

test("Die Karte wird abgelehnt: 402, keine Minuten, keine offene Rechnung; mit gedeckter Karte klappt der nächste Kauf", async () => {
  const kunde = await kundeMitStarter("abgelehnt", karteGeht("abgelehnt", "abgelehnt"));

  assert.deepEqual(await kaufe(kunde), ABGELEHNT);
  assert.deepEqual(await rechnungenVon("abgelehnt"), [{ status: "void", bezahlt: 0 }]);
  assert.deepEqual(await minutenVon(kunde), NUR_TARIF);

  await nachbau.legeStripeBestandAn(karteGeht("abgelehnt", "gelingt"));
  assert.deepEqual(await kaufe(kunde), ERLEDIGT_10);
  assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);
});

test("Die Bank verlangt eine Freigabe: der Kunde bekommt die Angaben dafür und noch keine Minuten; nach der Freigabe schließt derselbe Auftrag den Kauf ab", async () => {
  const kunde = await kundeMitStarter("freigabe", karteGeht("freigabe", "freigabe"));
  const auftrag = randomUUID();

  const { status, body } = await kaufe(kunde, { auftrag });
  const [{ id }] = (await beiStripe("freigabe")).rechnungen;
  const { client_secret: clientSecret } = await zahlungZu(id);
  assert.deepEqual({ status, ergebnis: body.status, clientSecret: body.clientSecret }, { status: 200, ergebnis: "requires_action", clientSecret });
  assert.match(body.publishableKey, /^pk_test_/);
  assert.deepEqual(await minutenVon(kunde), NUR_TARIF);

  await nachbau.schliesseZahlungAb(clientSecret);
  assert.deepEqual(await kaufe(kunde, { auftrag }), ERLEDIGT_10);
  assert.deepEqual(await rechnungenVon("freigabe"), EINMAL_599);
  assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);
});

test("Ein Kunde zahlt sein Abo mit Klarna und kauft Minuten: Klarna zahlt einmal, und die Minuten stehen sofort in der Übersicht", async () => {
  const kunde = await kundeMitStarter("klarna", karteGeht("klarna", "klarna"));

  assert.deepEqual(await kaufe(kunde), ERLEDIGT_10);

  assert.deepEqual(await rechnungenVon("klarna"), EINMAL_599);
  assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);
});

test("Klarna verlangt eine Freigabe: der Kunde bekommt die Angaben dafür und kommt danach in seinen Kundenbereich zurück; nach der Freigabe schließt derselbe Auftrag den Kauf ab", async () => {
  const kunde = await kundeMitStarter("klarna_freigabe", karteGeht("klarna_freigabe", "klarna_freigabe"));
  const auftrag = randomUUID();

  const { status, body } = await kaufe(kunde, { auftrag });
  const [{ id }] = (await beiStripe("klarna_freigabe")).rechnungen;
  const { client_secret: clientSecret, next_action: weiter } = await zahlungZu(id);
  assert.deepEqual({ status, ergebnis: body.status, clientSecret: body.clientSecret }, { status: 200, ergebnis: "requires_action", clientSecret });
  assert.equal(weiter.redirect_to_url.return_url, `${OEFFENTLICHE_ADRESSE}/app`);

  await nachbau.schliesseZahlungAb(clientSecret);
  assert.deepEqual(await kaufe(kunde, { auftrag }), ERLEDIGT_10);
  assert.deepEqual(await rechnungenVon("klarna_freigabe"), EINMAL_599);
});

test("Klarna lehnt den Kauf ab: 402, keine Minuten, keine offene Rechnung", async () => {
  const kunde = await kundeMitStarter("klarna_abgelehnt", karteGeht("klarna_abgelehnt", "klarna_abgelehnt"));

  assert.deepEqual(await kaufe(kunde), ABGELEHNT);

  assert.deepEqual(await rechnungenVon("klarna_abgelehnt"), [{ status: "void", bezahlt: 0 }]);
  assert.deepEqual(await minutenVon(kunde), NUR_TARIF);
});

for (const { fall, name, wirkt } of [
  { fall: "Stripe fällt aus, bevor Klarna zahlt", name: "klarna_ausfall", wirkt: {} },
  { fall: "Klarna zahlt, aber die Antwort geht verloren", name: "klarna_verloren", wirkt: { wirkt: "sofort" } },
]) {
  test(`${fall}: der Kunde sieht einen Fehler, der zweite Klick bringt die Minuten mit einer einzigen Abbuchung`, async () => {
    const kunde = await kundeMitStarter(name, karteGeht(name, "klarna"));
    const auftrag = randomUUID();
    await nachbau.bestelle({ ...ZAHLUNG_BESTAETIGEN, ...AUSFALL, ...wirkt });

    assert.deepEqual(await kaufe(kunde, { auftrag }), NICHT_VERFUEGBAR);
    assert.deepEqual(await kaufe(kunde, { auftrag }), ERLEDIGT_10);

    assert.deepEqual(await rechnungenVon(name), EINMAL_599);
    assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);
  });
}

test("Stripe fällt aus, bevor Klarna zahlt, und der Kunde bestellt neu statt zu wiederholen: die erste Rechnung ist storniert, er zahlt nur die zweite", async () => {
  const kunde = await kundeMitStarter("klarna_neu", karteGeht("klarna_neu", "klarna"));
  await nachbau.bestelle({ ...ZAHLUNG_BESTAETIGEN, ...AUSFALL });
  assert.deepEqual(await kaufe(kunde), NICHT_VERFUEGBAR);

  assert.deepEqual(await kaufe(kunde), ERLEDIGT_10);

  const rechnungen = await rechnungenVon("klarna_neu");
  assert.deepEqual(rechnungen.toSorted((eine, andere) => eine.bezahlt - andere.bezahlt), [{ status: "void", bezahlt: 0 }, { status: "paid", bezahlt: 599 }]);
});

test("Der Kunde bricht die Freigabe ab und kauft neu: die erste Rechnung ist storniert, er zahlt nur die zweite", async () => {
  const kunde = await kundeMitStarter("abbruch", karteGeht("abbruch", "freigabe"));
  await kaufe(kunde);
  await nachbau.legeStripeBestandAn(karteGeht("abbruch", "gelingt"));

  assert.deepEqual(await kaufe(kunde, { paket: "medium" }), { status: 200, body: { status: "done", minutes: 30 } });

  const rechnungen = await rechnungenVon("abbruch");
  assert.deepEqual(rechnungen.toSorted((eine, andere) => eine.bezahlt - andere.bezahlt), [{ status: "void", bezahlt: 0 }, { status: "paid", bezahlt: 1299 }]);
});

test("Der Betreiber schreibt eine nie freigegebene Rechnung bei Stripe ab: der Kunde kann danach wieder Minuten kaufen", async () => {
  const kunde = await kundeMitStarter("abgeschrieben", karteGeht("abgeschrieben", "freigabe"));
  await kaufe(kunde);
  const [rechnung] = (await beiStripe("abgeschrieben")).rechnungen;
  await nachbau.legeStripeBestandAn({ rechnungen: [{ ...rechnung, status: "uncollectible" }], ...karteGeht("abgeschrieben", "gelingt") });

  assert.deepEqual(await kaufe(kunde), ERLEDIGT_10);

  assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);
});

test("Der Betreiber schreibt die Rechnung bei Stripe ab, und derselbe Auftrag kommt noch einmal: 402, keine Abbuchung, keine Minuten", async () => {
  const kunde = await kundeMitStarter("abgeschrieben_erneut", karteGeht("abgeschrieben_erneut", "freigabe"));
  const auftrag = randomUUID();
  await kaufe(kunde, { auftrag });
  const [rechnung] = (await beiStripe("abgeschrieben_erneut")).rechnungen;
  await nachbau.legeStripeBestandAn({ rechnungen: [{ ...rechnung, status: "uncollectible" }] });

  assert.deepEqual(await kaufe(kunde, { auftrag }), ABGELEHNT);

  assert.deepEqual(await rechnungenVon("abgeschrieben_erneut"), [{ status: "uncollectible", bezahlt: 0 }]);
  assert.deepEqual(await minutenVon(kunde), NUR_TARIF);
});

test("Eine Lastschrift läuft noch: „processing“, auch bei einem zweiten Kauf, ohne zweite Rechnung; kommt das Geld an, bringt Stripes Meldung die Minuten genau einmal", async () => {
  const kunde = await kundeMitStarter("lastschrift", karteGeht("lastschrift", "laeuft"));

  assert.deepEqual(await kaufe(kunde), LAEUFT_NOCH);
  assert.deepEqual(await kaufe(kunde), LAEUFT_NOCH);
  assert.deepEqual(await rechnungenVon("lastschrift"), [{ status: "open", bezahlt: 0 }]);
  assert.deepEqual(await minutenVon(kunde), NUR_TARIF);

  const [{ id }] = (await beiStripe("lastschrift")).rechnungen;
  await nachbau.schliesseZahlungAb((await zahlungZu(id)).client_secret);
  const meldung = stripeEreignis("invoice.paid", (await beiStripe("lastschrift")).rechnungen[0]);
  assert.equal((await stelleZu(meldung)).status, 200);
  assert.equal((await stelleZu(meldung)).status, 200);
  assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);
});

test("Stripe bucht ab, aber die Antwort geht verloren: der Kunde sieht einen Fehler, der zweite Klick bringt die Minuten ohne zweite Abbuchung", async () => {
  const kunde = await kundeMitStarter("verloren");
  const auftrag = randomUUID();
  await nachbau.bestelle({ ...RECHNUNG_BEZAHLEN, ...AUSFALL, wirkt: "sofort" });

  assert.deepEqual(await kaufe(kunde, { auftrag }), NICHT_VERFUEGBAR);
  assert.deepEqual(await kaufe(kunde, { auftrag }), ERLEDIGT_10);

  assert.deepEqual(await rechnungenVon("verloren"), EINMAL_599);
  assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);
});

test("Die Karte ist belastet, aber die Datenbank fällt beim Gutschreiben aus: der zweite Klick bringt die Minuten ohne zweite Abbuchung, und der Kunde bekommt genau eine Bestellbestätigung", async (t) => {
  const kunde = await kundeMitStarter("gutschrift_scheitert");
  const auftrag = randomUUID();
  const ausfall = await stoereDatenbank(t, sql, { tabelle: "minutenpaket", bei: "UPDATE", wenn: `NEW.tenant_id = '${mandantVon("gutschrift_scheitert")}' AND NEW.bezahlt_at IS NOT NULL` });

  assert.deepEqual(await kaufe(kunde, { auftrag }), NICHT_VERFUEGBAR);
  await ausfall.beheben();
  assert.deepEqual(await kaufe(kunde, { auftrag }), ERLEDIGT_10);

  assert.deepEqual(await rechnungenVon("gutschrift_scheitert"), EINMAL_599);
  assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);
  const betreffe = (await mailsAn("gutschrift_scheitert")).map(({ betreff }) => betreff);
  assert.deepEqual(betreffe, ["Deine Bestellbestätigung: 10 Minuten für Hermes"]);
});

test("Die Karte ist belastet, aber Hermes kann am Kunden nicht vermerken, dass kein Paket mehr offen ist: er sieht einen Fehler und keine neuen Minuten, der zweite Klick bringt sie ohne zweite Abbuchung", async (t) => {
  const kunde = await kundeMitStarter("vermerk_scheitert");
  const auftrag = randomUUID();
  const ausfall = await stoereDatenbank(t, sql, { tabelle: "tenant", bei: "UPDATE", wenn: `NEW.id = '${mandantVon("vermerk_scheitert")}' AND OLD.minutenpaket_offen AND NOT NEW.minutenpaket_offen` });

  assert.deepEqual(await kaufe(kunde, { auftrag }), NICHT_VERFUEGBAR);
  assert.deepEqual(await minutenVon(kunde), NUR_TARIF);
  await ausfall.beheben();
  assert.deepEqual(await kaufe(kunde, { auftrag }), ERLEDIGT_10);

  assert.deepEqual(await rechnungenVon("vermerk_scheitert"), EINMAL_599);
  assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);
});

test("Stripe bucht ab, die Antwort geht verloren, und der Kunde bestellt neu statt zu wiederholen: er bekommt die bezahlten Minuten und zahlt kein zweites Mal", async () => {
  const kunde = await kundeMitStarter("neu_bestellt");
  await nachbau.bestelle({ ...RECHNUNG_BEZAHLEN, ...AUSFALL, wirkt: "sofort" });
  assert.deepEqual(await kaufe(kunde), NICHT_VERFUEGBAR);

  assert.deepEqual(await kaufe(kunde), ERLEDIGT_10);

  assert.deepEqual(await rechnungenVon("neu_bestellt"), EINMAL_599);
  assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);
});

test("Stripe bucht ab, die Antwort geht verloren, und der Kunde kommt nicht wieder: der stündliche Abgleich bringt die Minuten", async () => {
  const kunde = await kundeMitStarter("stuendlich");
  await nachbau.bestelle({ ...RECHNUNG_BEZAHLEN, ...AUSFALL, wirkt: "sofort" });
  assert.deepEqual(await kaufe(kunde), NICHT_VERFUEGBAR);

  await stuendlicherAbgleich();

  assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);
});

test("Stripe fällt vor dem Bezahlen aus: derselbe Auftrag schließt den Kauf mit einer Abbuchung ab", async () => {
  const kunde = await kundeMitStarter("ausfall");
  const auftrag = randomUUID();
  await nachbau.bestelle({ ...RECHNUNG_ABSCHLIESSEN, ...AUSFALL });

  assert.deepEqual(await kaufe(kunde, { auftrag }), NICHT_VERFUEGBAR);
  assert.deepEqual(await rechnungenVon("ausfall"), [{ status: "draft", bezahlt: 0 }]);
  assert.deepEqual(await kaufe(kunde, { auftrag }), ERLEDIGT_10);

  assert.deepEqual(await rechnungenVon("ausfall"), EINMAL_599);
});

test("Stripe fällt vor dem Bezahlen aus, und der Kunde bestellt neu statt zu wiederholen: er zahlt nur die neue Bestellung", async () => {
  const kunde = await kundeMitStarter("ausfall_neu");
  await nachbau.bestelle({ ...RECHNUNG_ABSCHLIESSEN, ...AUSFALL });
  assert.deepEqual(await kaufe(kunde), NICHT_VERFUEGBAR);

  assert.deepEqual(await kaufe(kunde), ERLEDIGT_10);

  const rechnungen = await rechnungenVon("ausfall_neu");
  assert.deepEqual(rechnungen.toSorted((eine, andere) => eine.bezahlt - andere.bezahlt), [{ status: "draft", bezahlt: 0 }, { status: "paid", bezahlt: 599 }]);
  assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);
});

test("Stripe fällt vor dem Bezahlen aus, der Kunde bestellt neu und zahlt, dann kommt der alte Auftrag noch einmal: 402, keine zweite Abbuchung", async () => {
  const kunde = await kundeMitStarter("alter_auftrag");
  const alterAuftrag = randomUUID();
  await nachbau.bestelle({ ...RECHNUNG_ABSCHLIESSEN, ...AUSFALL });
  assert.deepEqual(await kaufe(kunde, { auftrag: alterAuftrag }), NICHT_VERFUEGBAR);
  assert.deepEqual(await kaufe(kunde), ERLEDIGT_10);

  assert.deepEqual(await kaufe(kunde, { auftrag: alterAuftrag }), ABGELEHNT);

  assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);
});

test("Stripe fällt vor dem Bezahlen aus, und danach fehlt das Zahlungsmittel: derselbe Auftrag nennt den Grund, und die Rechnung bleibt ein Entwurf", async () => {
  const kunde = await kundeMitStarter("karte_entfernt");
  const auftrag = randomUUID();
  await nachbau.bestelle({ ...RECHNUNG_ABSCHLIESSEN, ...AUSFALL });
  assert.deepEqual(await kaufe(kunde, { auftrag }), NICHT_VERFUEGBAR);
  await nachbau.legeStripeBestandAn({ abos: [aboVon("karte_entfernt", { default_payment_method: null })] });

  assert.deepEqual(await kaufe(kunde, { auftrag }), abgewiesen("payment_method_missing"));

  assert.deepEqual(await rechnungenVon("karte_entfernt"), [{ status: "draft", bezahlt: 0 }]);
});

test("Derselbe Auftrag kommt nach dem Kauf mit einem anderen Paket: 409 order_mismatch, und es bleibt bei der ersten Abbuchung", async () => {
  const kunde = await kundeMitStarter("anderes_paket");
  const auftrag = randomUUID();
  assert.deepEqual(await kaufe(kunde, { auftrag, paket: "small" }), ERLEDIGT_10);

  assert.deepEqual(await kaufe(kunde, { auftrag, paket: "large" }), abgewiesen("order_mismatch"));

  assert.deepEqual(await rechnungenVon("anderes_paket"), EINMAL_599);
});

test("Stripe antwortet beim Kauf eines Kunden nicht: ein anderer Kunde kauft trotzdem, und der erste Kauf gelingt, sobald Stripe antwortet", ZEITGRENZE, async (t) => {
  const wartender = await kundeMitStarter("wartender");
  const nachbar = await kundeMitStarter("nachbar");
  const bisher = (await nachbau.anfragen(RECHNUNG_ABSCHLIESSEN)).length;
  const angehalten = await nachbau.bestelle({ ...RECHNUNG_ABSCHLIESSEN, ausbleibt: true });

  const ersterKauf = kaufe(wartender);
  await nachbau.warteAufAnfragen(t, RECHNUNG_ABSCHLIESSEN, bisher + 1);
  const nachbarkauf = await kaufe(nachbar);
  await nachbau.nimmZurueck(angehalten);

  assert.deepEqual({ nachbar: nachbarkauf, wartender: await ersterKauf }, { nachbar: ERLEDIGT_10, wartender: ERLEDIGT_10 });
});

test("Stripe legt die Rechnung an, aber die Antwort geht verloren: derselbe Auftrag bezahlt diese Rechnung, statt eine zweite anzulegen", async () => {
  const kunde = await kundeMitStarter("anlegen_verloren");
  const auftrag = randomUUID();
  await nachbau.bestelle({ ...RECHNUNG_ANLEGEN, ...AUSFALL, wirkt: "sofort" });
  assert.deepEqual(await kaufe(kunde, { auftrag }), NICHT_VERFUEGBAR);

  assert.deepEqual(await kaufe(kunde, { auftrag }), ERLEDIGT_10);

  assert.deepEqual(await rechnungenVon("anlegen_verloren"), EINMAL_599);
});

test("Stripe nennt zur früheren offenen Rechnung keine Zahlung: der neue Kauf gelingt, und die alte Rechnung ist storniert", async () => {
  const kunde = await kundeMitStarter("ohne_zahlung", karteGeht("ohne_zahlung", "freigabe"));
  await kaufe(kunde);
  const [rechnung] = (await beiStripe("ohne_zahlung")).rechnungen;
  await nachbau.legeStripeBestandAn(karteGeht("ohne_zahlung", "gelingt"));
  const payments = { object: "list", data: [], has_more: false, url: "/v1/invoice_payments" };
  await nachbau.bestelle({ ...RECHNUNG_LESEN, status: 200, inhalt: JSON.stringify({ ...rechnung, payments }) });

  assert.deepEqual(await kaufe(kunde, { paket: "medium" }), { status: 200, body: { status: "done", minutes: 30 } });

  const rechnungen = await rechnungenVon("ohne_zahlung");
  assert.deepEqual(rechnungen.toSorted((eine, andere) => eine.bezahlt - andere.bezahlt), [{ status: "void", bezahlt: 0 }, { status: "paid", bezahlt: 1299 }]);
});

test("Der Betreiber sieht bei Stripe an der Rechnung, welcher Kunde welches Paket gekauft hat", async () => {
  const auftrag = randomUUID();
  await kaufe(await kundeMitStarter("merkmale"), { auftrag });

  const [{ metadata }] = (await beiStripe("merkmale")).rechnungen;

  assert.deepEqual(metadata, { tenant_ref: "t_sub-merkmale", minutenpaket: "small", auftrag });
});

test("Beginnt ein neuer Abrechnungsmonat, sind gekaufte Minuten verfallen, der Tarif zählt wieder voll", async () => {
  const kunde = await kundeMitStarter("verfall");
  await kaufe(kunde);
  assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);

  await nachbau.legeStripeBestandAn({ abos: [aboVon("verfall", { items: postenZu(STARTER, FOLGEPERIODE) })] });
  await meldeAboAenderung("verfall");

  assert.deepEqual(await minutenVon(kunde), NUR_TARIF);
});

for (const { fall, name, abo, kopie, antwort } of [
  { fall: "Das Abo ist gekündigt", name: "gekuendigt", abo: GEKUENDIGT, kopie: gekuendigteKopieVon("gekuendigt"), antwort: abgewiesen("cancellation_pending") },
  { fall: "Die Abo-Zahlung ist offen", name: "schulden", abo: { status: "past_due" }, kopie: kopieVon("schulden", { zustand: "zahlung_offen" }), antwort: abgewiesen("subscription_inactive") },
  { fall: "Kein Zahlungsmittel ist hinterlegt", name: "ohne_karte", abo: { default_payment_method: null }, kopie: kopieVon("ohne_karte"), antwort: abgewiesen("payment_method_missing") },
]) {
  test(`${fall}: kein Kauf, keine Rechnung`, async () => {
    const kunde = await kundeMitStarter(name, { abos: [aboVon(name, abo)] }, kopie);

    assert.deepEqual(await kaufe(kunde), antwort);
    assert.deepEqual(await rechnungenVon(name), []);
  });
}

for (const { fall, name, felder, antwort } of [
  { fall: "Ohne Haken bei der Zustimmung", name: "ohne_haken", felder: { zustimmung: null }, antwort: { status: 400, body: { error: "consent_required" } } },
  { fall: "Mit einem Haken unter einem alten Wortlaut", name: "alter_haken", felder: { zustimmung: { fassung: "alt" } }, antwort: { status: 409, body: { error: "consent_outdated", zustimmung: { text: WORTLAUT, fassung } } } },
]) {
  test(`${fall}: kein Kauf, keine Rechnung`, async () => {
    const kunde = await kundeMitStarter(name);

    assert.deepEqual(await kaufe(kunde, felder), antwort);
    assert.deepEqual(await rechnungenVon(name), []);
  });
}

for (const { fall, name, felder } of [
  { fall: "ein unbekanntes Paket", name: "unbekannt", felder: { paket: "riesig" } },
  { fall: "einen Auftrag ohne gültige Kennung", name: "kennung", felder: { auftrag: "1" } },
]) {
  test(`Der Browser schickt ${fall}: 400, keine Rechnung`, async () => {
    const kunde = await kundeMitStarter(name);

    assert.equal((await kaufe(kunde, felder)).status, 400);
    assert.deepEqual(await rechnungenVon(name), []);
  });
}

for (const { abweichung, preis, name } of [
  { abweichung: "Der Preis bei Stripe ist höher als der gezeigte", preis: { unit_amount: 699 }, name: "preis" },
  { abweichung: "Der Preis bei Stripe steht in Dollar statt in Euro", preis: { currency: "usd" }, name: "waehrung" },
]) {
  test(`${abweichung}: der Kunde zahlt nichts`, async (t) => {
    const kunde = await kundeMitStarter(name, { preise: [STARTER, { ...PAKET_PREISE.klein, ...preis }] });
    t.after(() => nachbau.legeStripeBestandAn({ preise: [PAKET_PREISE.klein] }));

    assert.deepEqual(await kaufe(kunde), abgewiesen("price_mismatch"));
    assert.deepEqual(await rechnungenVon(name), [{ status: "void", bezahlt: 0 }]);
  });
}

test("Ein Kunde mit französischem Browser sieht die Pakete mit dem englischen Wortlaut der Zustimmung", async () => {
  const kunde = await kundeMitStarter("franzoesisch");

  const { status, body } = await kunde.hole("/api/self-service/state?sprache=fr");

  assert.deepEqual({ status, zustimmung: body.minutePacks.zustimmung }, { status: 200, zustimmung: widerrufZustimmung("en") });
});

test("Die Übersicht nennt drei Pakete mit Minuten und Preis und den Wortlaut der Zustimmung", async () => {
  const kunde = await kundeMitStarter("angebot");

  assert.deepEqual((await kunde.hole(UEBERSICHT)).body.minutePacks, {
    packs: [
      { slug: "small", minutes: 10, amountCents: 599, currency: "eur", featured: false },
      { slug: "medium", minutes: 30, amountCents: 1299, currency: "eur", featured: true },
      { slug: "large", minutes: 60, amountCents: 2299, currency: "eur", featured: false },
    ],
    zustimmung: { text: WORTLAUT, fassung },
  });
});

for (const { fehlt, einstellung, name } of [
  { fehlt: "der Preis eines Pakets", einstellung: { stripeMinutesLargePriceId: "" }, name: "ohne_preis" },
  { fehlt: "der öffentliche Schlüssel von Stripe", einstellung: { stripePublishableKey: "" }, name: "ohne_schluessel" },
]) {
  test(`Fehlt ${fehlt} in den Einstellungen, bietet Hermes keine Pakete an und verkauft keines`, async () => {
    const bei = await weiteresHermes(einstellung);
    const kunde = await kundeMitStarter(name);

    assert.equal((await kunde.hole(UEBERSICHT, bei)).body.minutePacks, null);
    assert.deepEqual(await kaufe(kunde, {}, bei), abgewiesen("packs_unavailable"));
    assert.deepEqual(await rechnungenVon(name), []);
  });
}

for (const { sprache, betreff, gueltigBis } of [
  { sprache: "de", betreff: "Deine Bestellbestätigung: 10 Minuten für Hermes", gueltigBis: "Gültig bis: 01.01.2030" },
  { sprache: "en", betreff: "Your order confirmation: 10 minutes for Hermes", gueltigBis: "Valid until: 1 Jan 2030" },
]) {
  test(`Kommt das Geld erst nach dem Kauf an, bekommt der Kunde eine Bestellbestätigung in der Sprache des Kaufs (${sprache}) mit Preis und Enddatum, auch bei doppelter Meldung nur eine`, async () => {
    const name = `mail_${sprache}`;
    const kunde = await kundeMitStarter(name, karteGeht(name, "laeuft"));
    assert.deepEqual(await kaufe(kunde, { sprache, zustimmung: { fassung: widerrufZustimmung(sprache).fassung } }), LAEUFT_NOCH);
    const [{ id }] = (await beiStripe(name)).rechnungen;
    await nachbau.schliesseZahlungAb((await zahlungZu(id)).client_secret);
    const meldung = stripeEreignis("invoice.paid", (await beiStripe(name)).rechnungen[0]);
    await stelleZu(meldung);
    await stelleZu(meldung);

    const mails = await mailsAn(name);

    assert.deepEqual(mails.map((mail) => mail.betreff), [betreff]);
    assert.ok(mails[0].text.includes(gueltigBis), mails[0].text);
    assert.match(mails[0].text, /5[.,]99/);
  });
}

test("Eine Freigabe bleibt liegen: nach zwei Stunden storniert der Abgleich die Rechnung", async () => {
  await kaufe(await kundeMitStarter("liegt", karteGeht("liegt", "freigabe")));
  await stuendlicherAbgleich();
  assert.deepEqual(await rechnungenVon("liegt"), [{ status: "open", bezahlt: 0 }]);

  await zweiStundenSpaeter(stuendlicherAbgleich);

  assert.deepEqual(await rechnungenVon("liegt"), [{ status: "void", bezahlt: 0 }]);
});

test("Eine Lastschrift läuft nach zwei Stunden noch: der Abgleich storniert sie nicht, und kommt danach das Geld an, bringt der nächste Abgleich die Minuten", async () => {
  const kunde = await kundeMitStarter("lange_lastschrift", karteGeht("lange_lastschrift", "laeuft"));
  assert.deepEqual(await kaufe(kunde), LAEUFT_NOCH);
  const [{ id }] = (await beiStripe("lange_lastschrift")).rechnungen;

  await zweiStundenSpaeter(async () => {
    await stuendlicherAbgleich();
    await nachbau.schliesseZahlungAb((await zahlungZu(id)).client_secret);
    await stuendlicherAbgleich();
  });

  assert.deepEqual(await minutenVon(kunde), MIT_10_MEHR);
});

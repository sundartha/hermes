import assert from "node:assert/strict";
import { after, test } from "node:test";
import { format } from "node:util";

import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import {
  FOLGEPERIODE,
  GEKUENDIGT,
  PERIODE,
  PRO,
  STARTER,
  aboVon,
  bestandMitZeitplan,
  gekuendigteKopieVon,
  kennungenVon,
  kopieVon,
  mitEingerichteterKarte,
  mitNeuerKarte,
  phaseZu,
  postenZu,
  proBestand,
  proMitVorgemerktemStarter,
  starterBestand,
  wechselvorschauVon,
} from "../gemeinsam/stripe-bestand.js";

const BEGINNEN = "/api/self-service/billing/payment-method";
const UEBERNEHMEN = `${BEGINNEN}/confirm`;
const STAND = "/api/self-service/billing/subscription";
const ZU_PRO = `${STAND}/upgrade`;
const VORSCHAU = `${STAND}/upgrade-preview`;

const ERLEDIGT = Object.freeze({ status: 200, body: { status: "done" } });
const NICHT_GEFUNDEN = Object.freeze({ status: 404, body: { error: "setup_not_found" } });
const NICHT_VERFUEGBAR = Object.freeze({ status: 502, body: { error: "billing_unavailable" } });
const abgewiesen = (error) => ({ status: 409, body: { error } });
const FEHLER_VON_STRIPE = Object.freeze({ status: 500, inhalt: JSON.stringify({ error: { type: "api_error", message: "interner Text von Stripe" } }) });
const ABLEHNUNG_VON_STRIPE = Object.freeze({ status: 400, inhalt: JSON.stringify({ error: { type: "invalid_request_error", message: "interner Text von Stripe" } }) });

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const TAG_S = 86_400;

const { nachbau, angemeldeterKunde, angemeldeterBesucher, beiStripe, einrichtungZu, mailsAn, meldeAboAenderung, protokoll, zahlungZu } = await starteHermesMitNachbau({ after });

const EINRICHTUNG_ANLEGEN = Object.freeze({ methode: "POST", pfad: "/v1/setup_intents" });
const EINRICHTUNG_LESEN = Object.freeze({ methode: "GET", pfad: "/v1/setup_intents/{intent}" });
const PHASEN_SETZEN = Object.freeze({ methode: "POST", pfad: "/v1/subscription_schedules/{schedule}" });
const RECHNUNG_STORNIEREN = Object.freeze({ methode: "POST", pfad: "/v1/invoices/{invoice}/void" });
const RECHNUNGEN_LESEN = Object.freeze({ methode: "GET", pfad: "/v1/invoices" });
const aboAendern = (name) => ({ methode: "POST", pfad: `/v1/subscriptions/${kennungenVon(name).abo}` });

const ALTE_KARTE = "4242";
const NEUE_KARTE = "5555";
const STARTER_AM_MONATSENDE = Object.freeze({ planSlug: "starter", at: PERIODE.ende });

const jetztS = () => Math.floor(jetztMs() / 1000);
const starterKunde = (name, bestand) => angemeldeterKunde(name, mitEingerichteterKarte(name, starterBestand(name, bestand)), kopieVon(name));
const proKunde = (name, bestand) => angemeldeterKunde(name, mitEingerichteterKarte(name, bestand), kopieVon(name, { planSlug: "business" }));
async function wechsleZuPro(kunde) {
  const { status, body } = await kunde.hole(VORSCHAU);
  assert.equal(status, 200, `der Kunde sieht das Angebot, Antwort: ${JSON.stringify(body)}`);
  return kunde.sende(ZU_PRO, { body: { prorationDate: body.prorationDate, creditCents: body.creditCents } });
}
const uebernimm = (kunde, setupIntentId) => kunde.sende(UEBERNEHMEN, { body: { setupIntentId } });
const uebernimmNeueKarte = (kunde, name) => uebernimm(kunde, kennungenVon(name).einrichtung);

async function standVon(kunde) {
  const { status, body } = await kunde.hole(STAND);
  assert.equal(status, 200, `der Kunde bekommt den Stand seines Abos, Antwort: ${JSON.stringify(body)}`);
  const { planSlug: tarif, cancelAt: endet, scheduledChange: danach } = body.subscription;
  return { karte: body.paymentMethod?.last4, tarif, endet, danach };
}

const STARTER_MIT_ALTER_KARTE = Object.freeze({ karte: ALTE_KARTE, tarif: "starter", endet: null, danach: null });
const STARTER_MIT_NEUER_KARTE = Object.freeze({ ...STARTER_MIT_ALTER_KARTE, karte: NEUE_KARTE });
const PRO_MIT_NEUER_KARTE = Object.freeze({ ...STARTER_MIT_NEUER_KARTE, tarif: "business" });

async function beginne(kunde, optionen) {
  const { status, body } = await kunde.sende(BEGINNEN, optionen);
  assert.deepEqual({ status, angaben: Object.keys(body) }, { status: 200, angaben: ["clientSecret"] }, `die Seite bekommt genau, was Stripe.js braucht, Antwort: ${JSON.stringify(body)}`);
  return body.clientSecret;
}

async function wechselrechnungen(name) {
  const { rechnungen } = await beiStripe(name);
  return rechnungen.filter(({ id }) => id !== kennungenVon(name).rechnung);
}

async function zahlungGehtEin(name) {
  const [{ id }] = await wechselrechnungen(name);
  await nachbau.schliesseZahlungAb((await zahlungZu(id)).client_secret);
}

async function monatGehtZuEnde(name) {
  await nachbau.wechsleMonat({ abo: kennungenVon(name).abo, jetzt: PERIODE.ende });
  assert.equal((await meldeAboAenderung(name)).status, 200, "Hermes nimmt die Stripe-Meldung an");
}

test("Neue Karte: bis zur Übernahme gilt die alte, danach die neue, ohne Abbuchung und ohne Mail", async () => {
  const kunde = await angemeldeterKunde("wechsel", mitNeuerKarte("wechsel", starterBestand("wechsel")), kopieVon("wechsel"));
  const { rechnungen } = await beiStripe("wechsel");

  const clientSecret = await beginne(kunde);
  const einrichtung = await nachbau.gibZahlungsmittelEin({ clientSecret, zahlungsmittel: kennungenVon("wechsel").neueKarte });
  assert.deepEqual(await standVon(kunde), STARTER_MIT_ALTER_KARTE);

  assert.deepEqual(await uebernimm(kunde, einrichtung), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), STARTER_MIT_NEUER_KARTE);
  assert.deepEqual((await beiStripe("wechsel")).rechnungen, rechnungen);
  assert.deepEqual(await mailsAn("wechsel"), []);
});

test("Gratis-Testphase ohne Zahlungsmittel, danach würde das Abo pausieren: der Kunde sieht sein Abo ohne nächste Abbuchung, hinterlegt eine Karte und sieht danach Karte und nächste Abbuchung", async () => {
  const testphase = aboVon("testphase", { status: "trialing", default_payment_method: null, trial_settings: { end_behavior: { missing_payment_method: "pause" } } });
  const kunde = await angemeldeterKunde("testphase", mitNeuerKarte("testphase", starterBestand("testphase", { abos: [testphase] })), kopieVon("testphase"));
  const gezeigt = async () => {
    const { status, body } = await kunde.hole(STAND);
    assert.equal(status, 200, `der Kunde bekommt den Stand seines Abos, Antwort: ${JSON.stringify(body)}`);
    const { planSlug: tarif, zustand, nextCharge: abbuchung } = body.subscription;
    return { tarif, zustand, abbuchung, karte: body.paymentMethod?.last4 ?? null, rechnungen: body.invoices.map(({ amountCents }) => amountCents) };
  };

  assert.deepEqual(await gezeigt(), { tarif: "starter", zustand: "aktiv", abbuchung: null, karte: null, rechnungen: [594] });

  const einrichtung = await nachbau.gibZahlungsmittelEin({ clientSecret: await beginne(kunde), zahlungsmittel: kennungenVon("testphase").neueKarte });
  assert.deepEqual(await uebernimm(kunde, einrichtung), ERLEDIGT);

  assert.deepEqual(await gezeigt(), { tarif: "starter", zustand: "aktiv", abbuchung: { amountCents: 594, currency: "eur", at: PERIODE.ende }, karte: NEUE_KARTE, rechnungen: [594] });
});

test("Zahlungsmittel beginnen: Stripe richtet es für den angemeldeten Kunden und für spätere Abbuchungen ein, auch wenn die Anfrage einen fremden Kunden nennt; die Zahlungsarten kommen aus dem Dashboard", async () => {
  await nachbau.legeStripeBestandAn(starterBestand("fremder_kunde"));
  const kunde = await starterKunde("beginnen");

  const clientSecret = await beginne(kunde, { body: { customer: "cus_fremder_kunde", customerId: "cus_fremder_kunde" } });

  const { customer, usage, automatic_payment_methods: ausDemDashboard } = await einrichtungZu(clientSecret);
  assert.deepEqual({ customer, usage, ausDemDashboard: ausDemDashboard.enabled }, { customer: "cus_beginnen", usage: "off_session", ausDemDashboard: true });
});

test("Beginnen und Übernehmen, auch mit einem Fehler von Stripe: weder das clientSecret noch die Kennung der Einrichtung steht in einem Protokoll", async (t) => {
  const kunde = await angemeldeterKunde("geheim", mitNeuerKarte("geheim", starterBestand("geheim")), kopieVon("geheim"));
  const zeilen = [];
  for (const art of ["log", "info", "warn", "error", "debug"]) t.mock.method(console, art, (...teile) => zeilen.push(format(...teile)));

  const clientSecret = await beginne(kunde);
  const einrichtung = await nachbau.gibZahlungsmittelEin({ clientSecret, zahlungsmittel: kennungenVon("geheim").neueKarte });
  await nachbau.bestelle({ ...EINRICHTUNG_LESEN, ...FEHLER_VON_STRIPE });
  assert.deepEqual(await uebernimm(kunde, einrichtung), NICHT_VERFUEGBAR);
  assert.deepEqual(await uebernimm(kunde, einrichtung), ERLEDIGT);

  assert.ok(clientSecret.startsWith(einrichtung), "das clientSecret enthält die Kennung, die Suche danach findet beides");
  assert.deepEqual([...zeilen, ...protokoll].filter((zeile) => zeile.includes(einrichtung)), []);
});

test("Gekündigtes Pro mit einem zweiten Posten, neue Karte: sie gilt, die Kündigung und beide Posten bleiben", async () => {
  const zweiPosten = { data: [...postenZu(PRO).data, ...postenZu(STARTER).data] };
  const bestand = mitEingerichteterKarte("gekuendigt", proBestand("gekuendigt", { items: zweiPosten, ...GEKUENDIGT }));
  const kunde = await angemeldeterKunde("gekuendigt", bestand, gekuendigteKopieVon("gekuendigt", { planSlug: "business" }));
  const { abos: [vorher] } = await beiStripe("gekuendigt");

  assert.deepEqual(await uebernimmNeueKarte(kunde, "gekuendigt"), ERLEDIGT);

  const { abos: [danach] } = await beiStripe("gekuendigt");
  assert.deepEqual(danach, { ...vorher, default_payment_method: "pm_neu_gekuendigt", canceled_at: danach.canceled_at });
});

test("Starter ist über das alte Kundenportal vorgemerkt, jede Phase nennt die alte Karte, neue Karte: Starter bleibt zum selben Datum vorgemerkt, und auch der erste Starter-Monat läuft über die neue", async () => {
  const mitAlterKarte = (preis, monat) => ({ ...phaseZu(preis, monat), default_payment_method: kennungenVon("vorgemerkt").karte });
  const kunde = await proKunde("vorgemerkt", bestandMitZeitplan("vorgemerkt", [mitAlterKarte(PRO, PERIODE), mitAlterKarte(STARTER, FOLGEPERIODE)], { items: postenZu(PRO) }));

  assert.deepEqual(await uebernimmNeueKarte(kunde, "vorgemerkt"), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), { ...PRO_MIT_NEUER_KARTE, danach: STARTER_AM_MONATSENDE });

  await monatGehtZuEnde("vorgemerkt");
  assert.deepEqual(await standVon(kunde), STARTER_MIT_NEUER_KARTE);
});

test("Starter ist vorgemerkt, Stripe nimmt die Phasen mit der neuen Karte nicht an: 502 statt Erfolg, Starter bleibt vorgemerkt, und ein neuer Klick vollendet den Wechsel der Karte", async () => {
  const kunde = await proKunde("phasen_abgelehnt", proMitVorgemerktemStarter("phasen_abgelehnt"));
  await nachbau.bestelle({ ...PHASEN_SETZEN, ...ABLEHNUNG_VON_STRIPE });

  assert.deepEqual(await uebernimmNeueKarte(kunde, "phasen_abgelehnt"), NICHT_VERFUEGBAR, "sonst zahlte die alte Karte den ersten Starter-Monat, und der Kunde wüsste es nicht");
  assert.deepEqual((await standVon(kunde)).danach, STARTER_AM_MONATSENDE);

  assert.deepEqual(await uebernimmNeueKarte(kunde, "phasen_abgelehnt"), ERLEDIGT);
  await monatGehtZuEnde("phasen_abgelehnt");
  assert.deepEqual(await standVon(kunde), STARTER_MIT_NEUER_KARTE);
});

async function waehrendDieKarteHinterlegtWird(t, { kunde, name, geschieht }) {
  const weg = aboAendern(name);
  const angehalten = await nachbau.bestelle({ ...weg, feld: "default_payment_method", ausbleibt: true, wirkt: "sofort" });
  const antwort = uebernimmNeueKarte(kunde, name);
  await nachbau.warteAufAnfragen(t, weg);
  await geschieht();
  await nachbau.nimmZurueck(angehalten);
  return antwort;
}

test("Starter ist vorgemerkt, und der bezahlte Pro-Monat endet, während Stripe die neue Karte hinterlegt: Starter gilt ab jetzt, nicht noch ein Monat Pro, und läuft mit der neuen Karte", ZEITGRENZE, async (t) => {
  steuereTestUhr({ art: "anhalten" });
  const ende = jetztS() + 5;
  const monat = { beginn: ende - 30 * TAG_S, ende };
  const folgemonat = { beginn: ende, ende: ende + 31 * TAG_S };
  const phasen = [phaseZu(PRO, monat), phaseZu(STARTER, folgemonat)];
  const kunde = await proKunde("monatsende", bestandMitZeitplan("monatsende", phasen, { items: postenZu(PRO, monat) }));

  const antwort = await waehrendDieKarteHinterlegtWird(t, {
    kunde,
    name: "monatsende",
    async geschieht() {
      steuereTestUhr({ art: "vorstellen", ms: 6000 });
      await nachbau.wechsleMonat({ abo: kennungenVon("monatsende").abo, jetzt: ende });
    },
  });

  assert.deepEqual(antwort, ERLEDIGT);
  assert.deepEqual(await standVon(kunde), STARTER_MIT_NEUER_KARTE);
});

test("Starter ist vorgemerkt, und jemand ändert den Zeitplan bei Stripe auf „danach weiter Pro“, während Stripe die neue Karte hinterlegt: 409 subscription_unclear, der fremde Zeitplan bleibt", ZEITGRENZE, async (t) => {
  const { kunde: customer, abo: subscription, zeitplan } = kennungenVon("fremder_zeitplan");
  const kunde = await proKunde("fremder_zeitplan", proMitVorgemerktemStarter("fremder_zeitplan"));

  const antwort = await waehrendDieKarteHinterlegtWird(t, {
    kunde,
    name: "fremder_zeitplan",
    geschieht: () => nachbau.legeStripeBestandAn({ zeitplaene: [{ id: zeitplan, customer, subscription, phases: [phaseZu(PRO, PERIODE), phaseZu(PRO, FOLGEPERIODE)] }] }),
  });

  assert.deepEqual(antwort, abgewiesen("subscription_unclear"));
  const { abos: [{ schedule }] } = await beiStripe("fremder_zeitplan");
  assert.deepEqual(schedule.phases.map(({ items }) => items[0].price), [PRO.id, PRO.id]);
});

test("Nach dem laufenden Monat geht laut Zeitplan Pro weiter, neue Karte: 409 subscription_unclear, und bei Stripe bleibt alles, wie es war", async () => {
  const kunde = await proKunde("unklar", bestandMitZeitplan("unklar", [phaseZu(PRO, PERIODE), phaseZu(PRO, FOLGEPERIODE)], { items: postenZu(PRO) }));
  const vorher = await beiStripe("unklar");

  assert.deepEqual(await uebernimmNeueKarte(kunde, "unklar"), abgewiesen("subscription_unclear"));
  assert.deepEqual(await beiStripe("unklar"), vorher);
});

test("Übernehmen, bevor bei Stripe ein Zahlungsmittel eingegeben ist: 409 setup_incomplete, die alte Karte bleibt", async () => {
  const kunde = await starterKunde("nicht_eingegeben");
  const { id } = await einrichtungZu(await beginne(kunde));

  assert.deepEqual(await uebernimm(kunde, id), abgewiesen("setup_incomplete"));
  assert.deepEqual(await standVon(kunde), STARTER_MIT_ALTER_KARTE);
});

for (const { fall, name, einrichtung } of [
  { fall: "sie gehört einem anderen Kunden", name: "eigener", einrichtung: "seti_anderer" },
  { fall: "Stripe kennt sie nicht", name: "unbekannt", einrichtung: "seti_gibt_es_nicht" },
]) {
  test(`Übernehmen einer Einrichtung, ${fall}: 404 setup_not_found, und bei Stripe bleibt alles, wie es war`, async () => {
    await nachbau.legeStripeBestandAn(mitEingerichteterKarte("anderer", starterBestand("anderer")));
    const kunde = await starterKunde(name);
    const vorher = await beiStripe(name);

    assert.deepEqual(await uebernimm(kunde, einrichtung), NICHT_GEFUNDEN);
    assert.deepEqual(await beiStripe(name), vorher);
  });
}

test("Doppelklick auf Übernehmen und danach noch ein Klick: jede Antwort meldet Erfolg, und die neue Karte gilt", async () => {
  const kunde = await starterKunde("doppelklick");

  assert.deepEqual(await Promise.all([uebernimmNeueKarte(kunde, "doppelklick"), uebernimmNeueKarte(kunde, "doppelklick")]), [ERLEDIGT, ERLEDIGT]);
  assert.deepEqual(await uebernimmNeueKarte(kunde, "doppelklick"), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), STARTER_MIT_NEUER_KARTE);
});

const mitWechselZuPro = (name, zahlung) => ({ wechselvorschauen: [wechselvorschauVon(name, { zahlung })] });

test("Der Wechsel zu Pro wartet auf die Freigabe der Bank, neue Karte, und die Antwort auf das Storno geht verloren: Erfolg, die neue Karte bezahlt den Wechsel nicht, und Starter läuft weiter", async () => {
  const kunde = await starterKunde("storno_verloren", mitWechselZuPro("storno_verloren", "freigabe"));
  assert.equal((await wechsleZuPro(kunde)).body.status, "requires_action");
  await nachbau.bestelle({ ...RECHNUNG_STORNIEREN, ...FEHLER_VON_STRIPE, wirkt: "sofort" });

  assert.deepEqual(await uebernimmNeueKarte(kunde, "storno_verloren"), ERLEDIGT);
  assert.deepEqual((await wechselrechnungen("storno_verloren")).map(({ status, amount_paid: bezahlt }) => ({ status, bezahlt })), [{ status: "void", bezahlt: 0 }]);
  assert.deepEqual(await standVon(kunde), STARTER_MIT_NEUER_KARTE);
});

test("Der Wechsel zu Pro wartet auf die Freigabe der Bank und lässt sich nicht stornieren, neue Karte: 502, die alte Karte bleibt, sonst könnte die neue den Wechsel bezahlen", async () => {
  const kunde = await starterKunde("kein_storno", mitWechselZuPro("kein_storno", "freigabe"));
  assert.equal((await wechsleZuPro(kunde)).body.status, "requires_action");
  await nachbau.bestelle({ ...RECHNUNG_STORNIEREN, ...ABLEHNUNG_VON_STRIPE });

  assert.deepEqual(await uebernimmNeueKarte(kunde, "kein_storno"), NICHT_VERFUEGBAR);
  assert.deepEqual((await wechselrechnungen("kein_storno")).map(({ status }) => status), ["open"]);
  assert.deepEqual(await standVon(kunde), STARTER_MIT_ALTER_KARTE);
});

test("Die alte Karte bezahlt gerade den Wechsel zu Pro, neue Karte: sie ist hinterlegt, und Pro kommt mit genau einer Zahlung", async () => {
  const kunde = await starterKunde("zahlung_laeuft", mitWechselZuPro("zahlung_laeuft", "laeuft"));
  assert.equal((await wechsleZuPro(kunde)).body.status, "processing");

  assert.deepEqual(await uebernimmNeueKarte(kunde, "zahlung_laeuft"), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), STARTER_MIT_NEUER_KARTE);

  await zahlungGehtEin("zahlung_laeuft");
  assert.deepEqual(await standVon(kunde), PRO_MIT_NEUER_KARTE);
  assert.deepEqual((await wechselrechnungen("zahlung_laeuft")).map(({ amount_paid: bezahlt }) => bezahlt), [297]);
});

test("Stripe kann die Rechnungen gerade nicht nennen, das Abo ist bezahlt: die neue Karte wird trotzdem übernommen", async () => {
  const kunde = await starterKunde("ohne_rechnungen");
  const ausfall = await nachbau.bestelle({ ...RECHNUNGEN_LESEN, ...FEHLER_VON_STRIPE, anzahl: "alle" });

  const antwort = await uebernimmNeueKarte(kunde, "ohne_rechnungen");
  await nachbau.nimmZurueck(ausfall);

  assert.deepEqual(antwort, ERLEDIGT);
  assert.deepEqual(await standVon(kunde), STARTER_MIT_NEUER_KARTE);
});

test("Zahlungsmittel beginnen, Stripe legt keine Einrichtung an: 502 billing_unavailable ohne den Text von Stripe, der nächste Klick gelingt", async () => {
  const kunde = await starterKunde("ausfall_beginnen");
  await nachbau.bestelle({ ...EINRICHTUNG_ANLEGEN, ...FEHLER_VON_STRIPE });

  assert.deepEqual(await kunde.sende(BEGINNEN), NICHT_VERFUEGBAR);
  await beginne(kunde);
});

for (const { fall, name, ausfall } of [
  { fall: "nennt die Einrichtung nicht", name: "ausfall_lesen", ausfall: EINRICHTUNG_LESEN },
  { fall: "hinterlegt die Karte nicht am Abo", name: "ausfall_hinterlegen", ausfall: { ...aboAendern("ausfall_hinterlegen"), feld: "default_payment_method" } },
]) {
  test(`Übernehmen, Stripe ${fall}: 502 billing_unavailable, die alte Karte bleibt, der nächste Klick gelingt`, async () => {
    const kunde = await starterKunde(name);
    await nachbau.bestelle({ ...ausfall, ...FEHLER_VON_STRIPE });

    assert.deepEqual(await uebernimmNeueKarte(kunde, name), NICHT_VERFUEGBAR);
    assert.deepEqual(await standVon(kunde), STARTER_MIT_ALTER_KARTE);

    assert.deepEqual(await uebernimmNeueKarte(kunde, name), ERLEDIGT);
    assert.deepEqual(await standVon(kunde), STARTER_MIT_NEUER_KARTE);
  });
}

test("Zahlungsmittel beginnen, ohne je bei Stripe Kunde gewesen zu sein: 409 no_customer", async () => {
  const besucher = await angemeldeterBesucher("besucher");
  assert.deepEqual(await besucher.sende(BEGINNEN), abgewiesen("no_customer"));
});

test("Übernehmen mit einer unbrauchbaren Kennung: 400 invalid_body, und auch danach ist bei Stripe alles, wie es war", async () => {
  const kunde = await starterKunde("ungueltig");
  const vorher = await beiStripe("ungueltig");

  assert.deepEqual(await uebernimm(kunde, "pm_neu_ungueltig"), { status: 400, body: { error: "invalid_body" } });
  assert.deepEqual(await kunde.sende(`${STAND}/abort-upgrade`), ERLEDIGT, "ein gültiger Auftrag danach, er läuft hinter allem, was der abgewiesene noch täte");
  assert.deepEqual(await beiStripe("ungueltig"), vorher);
});

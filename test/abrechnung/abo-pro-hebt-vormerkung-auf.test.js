import assert from "node:assert/strict";
import { after, test } from "node:test";

import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import {
  FOLGEPERIODE,
  GEKUENDIGT,
  PERIODE,
  PRO,
  aboVon,
  bestandMitZeitplan,
  gekuendigteKopieVon,
  kennungenVon,
  kopieVon,
  phaseZu,
  postenZu,
  proBestand,
  proMitVorgemerktemStarter,
  starterBestand,
  wechselvorschauVon,
} from "../gemeinsam/stripe-bestand.js";

const STAND = "/api/self-service/billing/subscription";
const VORSCHAU = `${STAND}/upgrade-preview`;
const ZU_PRO = `${STAND}/upgrade`;
const KUENDIGEN = `${STAND}/cancel`;
const ZURUECKNEHMEN = `${STAND}/resume`;
const UEBERSICHT = "/api/self-service/state";

const ERLEDIGT = Object.freeze({ status: 200, body: { status: "done" } });
const LAEUFT_NOCH = Object.freeze({ status: 200, body: { status: "processing" } });
const KARTE_ABGELEHNT = Object.freeze({ status: 402, body: { error: "payment_failed" } });
const NICHT_VERFUEGBAR = Object.freeze({ status: 502, body: { error: "billing_unavailable" } });
const abgewiesen = (error) => ({ status: 409, body: { error } });
const FEHLER_VON_STRIPE = Object.freeze({ status: 500, inhalt: JSON.stringify({ error: { type: "api_error", message: "interner Text von Stripe" } }) });
const UNBEKANNTER_PREIS = Object.freeze({ id: "price_unbekannt", unit_amount: 499, currency: "eur" });
const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const MINUTE_S = 60;
const MEHR_ALS_EINE_VIERTELSTUNDE_S = 16 * MINUTE_S;

const RUECKNAHME = "Your cancellation has been withdrawn";
const ZU_PRO_GEWECHSELT = "You're now on Hermes Pro";

const { nachbau, angemeldeterKunde, beiStripe, mailsAn, meldeAboAenderung, zahlungZu } = await starteHermesMitNachbau({ after });

const ABO_LISTE = Object.freeze({ methode: "GET", pfad: "/v1/subscriptions" });
const aboAendern = (name) => ({ methode: "POST", pfad: `/v1/subscriptions/${kennungenVon(name).abo}` });
const zeitplanLoesen = (name) => ({ methode: "POST", pfad: `/v1/subscription_schedules/${kennungenVon(name).zeitplan}/release` });
const TARIFWECHSEL = Object.freeze({ feld: "items[0][price]" });
const KUENDIGUNG_AUFHEBEN = Object.freeze({ feld: "cancel_at_period_end" });
const SOFORT = Object.freeze({ wirkt: "sofort" });
const MERKEN_WECHSELN = 2;
const MERKEN_WECHSELN_AUFHEBEN = 3;
const AUFTRAG_MERKEN = Object.freeze({ feld: "metadata[pro_auftrag]" });

const starterVorDemWechsel = (name, { zahlung = "gelingt", ...felder } = {}) =>
  starterBestand(name, { abos: [aboVon(name, felder)], wechselvorschauen: [wechselvorschauVon(name, { zahlung })] });
const starterKunde = (name, zahlung) => angemeldeterKunde(name, starterVorDemWechsel(name, { zahlung }), kopieVon(name));
const gekuendigterStarterKunde = (name, zahlung) => angemeldeterKunde(name, starterVorDemWechsel(name, { zahlung, ...GEKUENDIGT }), gekuendigteKopieVon(name));
const proKundeMitVorgemerktemStarter = (name) => angemeldeterKunde(name, proMitVorgemerktemStarter(name), kopieVon(name, { planSlug: "business" }));
const gekuendigterProKunde = (name, bestand = proBestand(name, GEKUENDIGT)) => angemeldeterKunde(name, bestand, gekuendigteKopieVon(name, { planSlug: "business" }));
const kuendigtImPortal = (name, felder) => nachbau.legeStripeBestandAn({ abos: [aboVon(name, { ...felder, ...GEKUENDIGT })] });

const jetztS = () => Math.floor(jetztMs() / 1000);
function spaeter(sekunden) {
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: sekunden * 1000 });
}

async function lies(kunde, pfad) {
  const { status, body } = await kunde.hole(pfad);
  assert.equal(status, 200, `GET ${pfad} antwortet dem Kunden, Antwort: ${JSON.stringify(body)}`);
  return body;
}

const angezeigterZeitpunkt = async (kunde) => (await lies(kunde, VORSCHAU)).prorationDate;
const beauftrage = (kunde, prorationDate) => kunde.sende(ZU_PRO, { body: { prorationDate } });
const beauftrageUndHebeAuf = (kunde, prorationDate) => kunde.sende(ZU_PRO, { body: { prorationDate, liftsCancellation: true } });

const PRO_LAEUFT = Object.freeze({ tarif: "business", endetAm: null, danach: null, minuten: 120 });
const PRO_IST_GEKUENDIGT = Object.freeze({ ...PRO_LAEUFT, endetAm: PERIODE.ende });
const STARTER_IST_VORGEMERKT = Object.freeze({ ...PRO_LAEUFT, danach: { planSlug: "starter", at: PERIODE.ende } });
const STARTER_IST_GEKUENDIGT = Object.freeze({ tarif: "starter", endetAm: PERIODE.ende, danach: null, minuten: 30 });

async function standVon(kunde) {
  const { planSlug: tarif, cancelAt: endetAm, scheduledChange: danach } = (await lies(kunde, STAND)).subscription;
  const { includedMinutes: minuten } = (await lies(kunde, UEBERSICHT)).quota;
  return { tarif, endetAm, danach, minuten };
}

async function wechselrechnungen(name) {
  const { rechnungen } = await beiStripe(name);
  return rechnungen.filter(({ id }) => id !== kennungenVon(name).rechnung);
}
async function abgebucht(name) {
  const betraege = (await wechselrechnungen(name)).map(({ amount_paid: bezahlt }) => bezahlt);
  return betraege.filter((betrag) => betrag > 0);
}

const betreffzeilenAn = async (name) => (await mailsAn(name)).map(({ betreff }) => betreff);

async function stripeMeldet(name) {
  assert.equal((await meldeAboAenderung(name)).status, 200, "Hermes nimmt die Stripe-Meldung an");
}

function freigabeAus({ status, body }) {
  assert.deepEqual({ status, stand: body.status }, { status: 200, stand: "requires_action" }, `Antwort: ${JSON.stringify(body)}`);
  return body.clientSecret;
}

async function schliesseLaufendeZahlungAb(name) {
  const [{ id }] = await wechselrechnungen(name);
  await nachbau.schliesseZahlungAb((await zahlungZu(id)).client_secret);
}

async function waehrendStripeArbeitet(t, { weg, feld = {}, wirkt = {}, alsNaechste = 1, anfrage, geschieht }) {
  const angehalten = await nachbau.bestelle({ ...weg, ...feld, ...wirkt, ausbleibt: true });
  const bisher = (await nachbau.anfragen(weg)).length;
  const antwort = anfrage();
  await nachbau.warteAufAnfragen(t, weg, bisher + alsNaechste);
  await geschieht();
  await nachbau.nimmZurueck(angehalten);
  return antwort;
}

test("Pro mit vorgemerktem Starter, der Kunde bleibt nach einer Vorschau von 0 Cent bei Pro: die Vormerkung ist weg, nichts wird abgebucht, keine Mail", async () => {
  const kunde = await proKundeMitVorgemerktemStarter("vorgemerkt");
  const { amountCents, prorationDate } = await lies(kunde, VORSCHAU);
  assert.equal(amountCents, 0);

  assert.deepEqual(await beauftrage(kunde, prorationDate), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual(await wechselrechnungen("vorgemerkt"), []);
  assert.deepEqual(await betreffzeilenAn("vorgemerkt"), []);
});

test("Pro ist gekündigt und zugleich Starter vorgemerkt, der Kunde bleibt bei Pro und hebt die Kündigung auf: beides ist weg, nichts wird abgebucht, eine Mail bestätigt die Rücknahme", async () => {
  const kunde = await gekuendigterProKunde("beides", proMitVorgemerktemStarter("beides", GEKUENDIGT));

  assert.deepEqual(await beauftrageUndHebeAuf(kunde, jetztS()), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual(await wechselrechnungen("beides"), []);
  assert.deepEqual(await betreffzeilenAn("beides"), [RUECKNAHME]);
});

test("Stripe löst den vorgemerkten Wechsel zu Starter nicht: 502 billing_unavailable, Starter bleibt vorgemerkt, der nächste Klick hebt die Vormerkung auf", async () => {
  const kunde = await proKundeMitVorgemerktemStarter("nicht_geloest");
  const prorationDate = await angezeigterZeitpunkt(kunde);
  await nachbau.bestelle({ ...zeitplanLoesen("nicht_geloest"), ...FEHLER_VON_STRIPE });

  assert.deepEqual(await beauftrage(kunde, prorationDate), NICHT_VERFUEGBAR);
  assert.deepEqual(await standVon(kunde), STARTER_IST_VORGEMERKT);

  assert.deepEqual(await beauftrage(kunde, prorationDate), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
});

test("Pro läuft, die frühere Kündigung ist zurückgenommen und Starter seitdem vorgemerkt, dann schickt ein alter Tab den Auftrag Pro von damals noch einmal: Erfolg, und Starter bleibt vorgemerkt", async () => {
  const prorationDate = jetztS();
  const auftragVonDamals = { metadata: { pro_auftrag: `${prorationDate}:gekuendigt` } };
  const kunde = await angemeldeterKunde("alt_vorgemerkt", proMitVorgemerktemStarter("alt_vorgemerkt", auftragVonDamals), kopieVon("alt_vorgemerkt", { planSlug: "business" }));

  assert.deepEqual(await beauftrageUndHebeAuf(kunde, prorationDate), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), STARTER_IST_VORGEMERKT);
});

test("Der Kunde kündigt im Stripe-Kundenportal, während Hermes den vorgemerkten Starter aufhebt, und Stripes Antwort geht verloren: Erfolg, und die spätere Kündigung gilt", ZEITGRENZE, async (t) => {
  const kunde = await proKundeMitVorgemerktemStarter("portal_beim_loesen");
  const prorationDate = await angezeigterZeitpunkt(kunde);

  const antwort = await waehrendStripeArbeitet(t, {
    weg: zeitplanLoesen("portal_beim_loesen"),
    anfrage: () => beauftrage(kunde, prorationDate),
    geschieht: async () => {
      await kuendigtImPortal("portal_beim_loesen", { items: postenZu(PRO) });
      await nachbau.bestelle({ ...zeitplanLoesen("portal_beim_loesen"), ...FEHLER_VON_STRIPE });
    },
  });

  assert.deepEqual(antwort, ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_IST_GEKUENDIGT);
});

for (const { fall, name, bestand, kopie, error } of [
  { fall: "Starter ist gekündigt, und die Seite hat den Kunden nicht darauf hingewiesen", name: "starter_ungesehen", bestand: starterVorDemWechsel("starter_ungesehen", GEKUENDIGT), kopie: gekuendigteKopieVon("starter_ungesehen"), error: "cancellation_pending" },
  {
    fall: "Pro ist gekündigt und Starter vorgemerkt, und die Seite hat den Kunden nicht auf die Kündigung hingewiesen",
    name: "pro_ungesehen",
    bestand: proMitVorgemerktemStarter("pro_ungesehen", GEKUENDIGT),
    kopie: gekuendigteKopieVon("pro_ungesehen", { planSlug: "business" }),
    error: "cancellation_pending",
  },
  {
    fall: "am laufenden Pro hängt ein Zeitplan mit einem unbekannten Preis",
    name: "fremder_zeitplan",
    bestand: bestandMitZeitplan("fremder_zeitplan", [phaseZu(PRO, PERIODE), phaseZu(UNBEKANNTER_PREIS, FOLGEPERIODE)], { items: postenZu(PRO) }),
    kopie: kopieVon("fremder_zeitplan", { planSlug: "business" }),
    error: "subscription_unclear",
  },
]) {
  test(`Auftrag Pro, ${fall}: 409 ${error}, keine Mail, und bei Stripe bleibt alles, wie es war`, async () => {
    const kunde = await angemeldeterKunde(name, bestand, kopie);
    const vorher = await beiStripe(name);

    assert.deepEqual(await beauftrage(kunde, jetztS()), abgewiesen(error));
    assert.deepEqual(await beiStripe(name), vorher);
    assert.deepEqual(await betreffzeilenAn(name), []);
  });
}

test("Gekündigter Starter, Wechsel zu Pro: der Wechsel ist einmal bezahlt, Pro läuft ohne Kündigung weiter, und auch nach der Stripe-Meldung ist die einzige Mail die zum Tarifwechsel", async () => {
  const kunde = await gekuendigterStarterKunde("wechsel");

  assert.deepEqual(await beauftrageUndHebeAuf(kunde, await angezeigterZeitpunkt(kunde)), ERLEDIGT);
  await stripeMeldet("wechsel");

  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual(await abgebucht("wechsel"), [297]);
  assert.deepEqual(await betreffzeilenAn("wechsel"), [ZU_PRO_GEWECHSELT]);
});

test("Gekündigter Starter, Wechsel zu Pro, und Hermes kann das Abo danach einmal nicht lesen: erst die spätere Stripe-Meldung bringt eine Mail, und zwar nur die zum Tarifwechsel", ZEITGRENZE, async (t) => {
  const kunde = await gekuendigterStarterKunde("abgleich_spaeter");
  const prorationDate = await angezeigterZeitpunkt(kunde);

  const antwort = await waehrendStripeArbeitet(t, {
    weg: aboAendern("abgleich_spaeter"),
    feld: KUENDIGUNG_AUFHEBEN,
    wirkt: SOFORT,
    alsNaechste: MERKEN_WECHSELN_AUFHEBEN,
    anfrage: () => beauftrageUndHebeAuf(kunde, prorationDate),
    geschieht: () => nachbau.bestelle({ ...ABO_LISTE, ...FEHLER_VON_STRIPE }),
  });

  assert.deepEqual(antwort, ERLEDIGT);
  assert.deepEqual(await betreffzeilenAn("abgleich_spaeter"), []);
  await stripeMeldet("abgleich_spaeter");
  assert.deepEqual(await betreffzeilenAn("abgleich_spaeter"), [ZU_PRO_GEWECHSELT]);
});

test("Gekündigter Starter, Wechsel zu Pro, die Stripe-Meldung kommt an, bevor der Auftrag fertig ist: der Kunde bekommt nur die Mail zum Tarifwechsel", ZEITGRENZE, async (t) => {
  const kunde = await gekuendigterStarterKunde("meldung_zuerst");
  const prorationDate = await angezeigterZeitpunkt(kunde);

  const antwort = await waehrendStripeArbeitet(t, {
    weg: aboAendern("meldung_zuerst"),
    feld: KUENDIGUNG_AUFHEBEN,
    wirkt: SOFORT,
    alsNaechste: MERKEN_WECHSELN_AUFHEBEN,
    anfrage: () => beauftrageUndHebeAuf(kunde, prorationDate),
    geschieht: () => stripeMeldet("meldung_zuerst"),
  });

  assert.deepEqual(antwort, ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual(await betreffzeilenAn("meldung_zuerst"), [ZU_PRO_GEWECHSELT]);
});

test("Gekündigtes Pro läuft auf Wunsch weiter, die Stripe-Meldung kommt an, bevor der Auftrag fertig ist: genau eine Mail bestätigt die Rücknahme", ZEITGRENZE, async (t) => {
  const kunde = await gekuendigterProKunde("pro_meldung_zuerst");
  const prorationDate = await angezeigterZeitpunkt(kunde);

  const antwort = await waehrendStripeArbeitet(t, {
    weg: aboAendern("pro_meldung_zuerst"),
    feld: KUENDIGUNG_AUFHEBEN,
    wirkt: SOFORT,
    anfrage: () => beauftrageUndHebeAuf(kunde, prorationDate),
    geschieht: () => stripeMeldet("pro_meldung_zuerst"),
  });

  assert.deepEqual(antwort, ERLEDIGT);
  assert.deepEqual(await betreffzeilenAn("pro_meldung_zuerst"), [RUECKNAHME]);
});

test("Gekündigter Starter, Doppelklick auf Wechsel zu Pro: beide Antworten melden Erfolg, eine Abbuchung, und die Kündigung ist weg", async () => {
  const kunde = await gekuendigterStarterKunde("doppelklick");
  const prorationDate = await angezeigterZeitpunkt(kunde);

  assert.deepEqual(await Promise.all([beauftrageUndHebeAuf(kunde, prorationDate), beauftrageUndHebeAuf(kunde, prorationDate)]), [ERLEDIGT, ERLEDIGT]);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual(await abgebucht("doppelklick"), [297]);
});

test("Gekündigter Starter, Wechsel zu Pro scheitert an der Karte: Starter und die Kündigung bleiben, nichts wird abgebucht, keine Mail", async () => {
  const kunde = await gekuendigterStarterKunde("abgelehnt", "abgelehnt");

  assert.deepEqual(await beauftrageUndHebeAuf(kunde, await angezeigterZeitpunkt(kunde)), KARTE_ABGELEHNT);
  assert.deepEqual(await standVon(kunde), STARTER_IST_GEKUENDIGT);
  assert.deepEqual(await abgebucht("abgelehnt"), []);
  assert.deepEqual(await betreffzeilenAn("abgelehnt"), []);
});

test("Gekündigter Starter, Pro ist bezahlt, aber Stripe hebt die Kündigung nicht auf: 502 billing_unavailable, der Stand zeigt Pro mit Kündigung, der nächste Klick hebt sie ohne zweite Abbuchung auf", async () => {
  const kunde = await gekuendigterStarterKunde("nicht_aufgehoben");
  const prorationDate = await angezeigterZeitpunkt(kunde);
  await nachbau.bestelle({ ...aboAendern("nicht_aufgehoben"), ...KUENDIGUNG_AUFHEBEN, ...FEHLER_VON_STRIPE });

  assert.deepEqual(await beauftrageUndHebeAuf(kunde, prorationDate), NICHT_VERFUEGBAR);
  assert.deepEqual(await standVon(kunde), PRO_IST_GEKUENDIGT);
  assert.deepEqual(await betreffzeilenAn("nicht_aufgehoben"), [ZU_PRO_GEWECHSELT]);

  assert.deepEqual(await beauftrageUndHebeAuf(kunde, prorationDate), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual(await abgebucht("nicht_aufgehoben"), [297]);
  assert.deepEqual(await betreffzeilenAn("nicht_aufgehoben"), [ZU_PRO_GEWECHSELT, RUECKNAHME]);
});

test("Gekündigter Starter, die Bank verlangt eine Freigabe: die Kündigung bleibt bis zur Zahlung, derselbe Auftrag hebt sie danach auf, auch wenn die Vorschau inzwischen abgelaufen wäre", async () => {
  const kunde = await gekuendigterStarterKunde("freigabe", "freigabe");
  const prorationDate = await angezeigterZeitpunkt(kunde);
  const freigabe = freigabeAus(await beauftrageUndHebeAuf(kunde, prorationDate));
  assert.deepEqual(await standVon(kunde), STARTER_IST_GEKUENDIGT);

  await nachbau.schliesseZahlungAb(freigabe);
  spaeter(MEHR_ALS_EINE_VIERTELSTUNDE_S);
  await stripeMeldet("freigabe");
  assert.deepEqual(await standVon(kunde), PRO_IST_GEKUENDIGT);

  assert.deepEqual(await beauftrageUndHebeAuf(kunde, prorationDate), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual(await abgebucht("freigabe"), [297]);
});

test("Gekündigter Starter, der Kunde kündigt während der offenen Bankfreigabe erneut: der alte Auftrag bucht nichts ab und hebt die Kündigung nicht auf", async () => {
  const kunde = await gekuendigterStarterKunde("erneut_gekuendigt", "freigabe");
  const prorationDate = await angezeigterZeitpunkt(kunde);
  freigabeAus(await beauftrageUndHebeAuf(kunde, prorationDate));
  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);

  assert.deepEqual(await beauftrageUndHebeAuf(kunde, prorationDate), KARTE_ABGELEHNT);
  assert.deepEqual(await standVon(kunde), STARTER_IST_GEKUENDIGT);
  assert.deepEqual(await abgebucht("erneut_gekuendigt"), []);
});

test("Der Kunde kündigt Starter während der offenen Bankfreigabe, und die Seite schickt den Wechsel noch einmal, ohne auf die Kündigung hinzuweisen: 409 cancellation_pending, und bei Stripe bleibt alles, wie es war", async () => {
  const kunde = await starterKunde("bei_freigabe_gekuendigt", "freigabe");
  const prorationDate = await angezeigterZeitpunkt(kunde);
  freigabeAus(await beauftrage(kunde, prorationDate));
  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);
  const vorher = await beiStripe("bei_freigabe_gekuendigt");

  assert.deepEqual(await beauftrage(kunde, prorationDate), abgewiesen("cancellation_pending"));
  assert.deepEqual(await beiStripe("bei_freigabe_gekuendigt"), vorher);
});

test("Der Kunde kündigt im Stripe-Kundenportal, während der Wechsel zu Pro bezahlt wird: Pro ist einmal bezahlt, und die Kündigung gilt", ZEITGRENZE, async (t) => {
  const kunde = await starterKunde("portal_beim_wechsel");
  const prorationDate = await angezeigterZeitpunkt(kunde);

  const antwort = await waehrendStripeArbeitet(t, {
    weg: aboAendern("portal_beim_wechsel"),
    feld: TARIFWECHSEL,
    wirkt: SOFORT,
    alsNaechste: MERKEN_WECHSELN,
    anfrage: () => beauftrage(kunde, prorationDate),
    geschieht: () => kuendigtImPortal("portal_beim_wechsel", { items: postenZu(PRO) }),
  });

  assert.deepEqual(antwort, ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_IST_GEKUENDIGT);
  assert.deepEqual(await abgebucht("portal_beim_wechsel"), [297]);
});

test("Der Kunde kündigt, während die Zahlung für Pro noch läuft, und schickt denselben Auftrag noch einmal: „processing“, damit niemand ein zweites Mal bestellt, und die Kündigung gilt auch unter Pro", async () => {
  const kunde = await starterKunde("zahlung_laeuft", "laeuft");
  const prorationDate = await angezeigterZeitpunkt(kunde);
  assert.deepEqual(await beauftrage(kunde, prorationDate), LAEUFT_NOCH);
  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);

  assert.deepEqual(await beauftrage(kunde, prorationDate), LAEUFT_NOCH);
  await schliesseLaufendeZahlungAb("zahlung_laeuft");
  assert.deepEqual(await beauftrage(kunde, prorationDate), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_IST_GEKUENDIGT);
  assert.deepEqual(await abgebucht("zahlung_laeuft"), [297]);
});

test("Der Wechsel zu Pro scheitert, der Kunde kündigt und schickt denselben Wechsel mit Aufheben der Kündigung noch einmal, die Bank verlangt eine Freigabe: danach läuft das bezahlte Pro ohne Kündigung weiter", async () => {
  const kunde = await starterKunde("zweiter_versuch", "freigabe");
  const prorationDate = await angezeigterZeitpunkt(kunde);
  await nachbau.bestelle({ ...aboAendern("zweiter_versuch"), ...TARIFWECHSEL, ...FEHLER_VON_STRIPE });
  assert.deepEqual(await beauftrage(kunde, prorationDate), NICHT_VERFUEGBAR);
  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);

  await nachbau.schliesseZahlungAb(freigabeAus(await beauftrageUndHebeAuf(kunde, prorationDate)));
  assert.deepEqual(await beauftrageUndHebeAuf(kunde, prorationDate), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual(await abgebucht("zweiter_versuch"), [297]);
});

async function alterAuftragHebtNeueKuendigungNichtAuf(kunde, prorationDate) {
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT, "vor der neuen Kündigung läuft Pro ohne Ende");
  assert.deepEqual(await kunde.sende(KUENDIGEN), ERLEDIGT);
  assert.deepEqual(await beauftrageUndHebeAuf(kunde, prorationDate), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_IST_GEKUENDIGT);
}

for (const { fall, name, anlegen, abbuchungen } of [
  { fall: "Gekündigter Starter wechselte zu Pro", name: "alt_wechsel", anlegen: gekuendigterStarterKunde, abbuchungen: [297] },
  { fall: "Gekündigtes Pro lief auf Wunsch weiter", name: "alt_pro", anlegen: gekuendigterProKunde, abbuchungen: [] },
]) {
  test(`${fall}, danach kündigt der Kunde Pro, und ein zweiter Tab schickt den alten Auftrag noch einmal: die neue Kündigung gilt, keine weitere Abbuchung`, async () => {
    const kunde = await anlegen(name);
    const prorationDate = await angezeigterZeitpunkt(kunde);
    assert.deepEqual(await beauftrageUndHebeAuf(kunde, prorationDate), ERLEDIGT);

    await alterAuftragHebtNeueKuendigungNichtAuf(kunde, prorationDate);
    assert.deepEqual(await abgebucht(name), abbuchungen);
  });
}

test("Gekündigter Starter wechselte zu Pro, die Kündigung war aufgehoben, aber Stripe fiel danach aus, und erst der zweite Klick meldete Erfolg: auch dann hebt der alte Auftrag eine neue Kündigung nicht auf", ZEITGRENZE, async (t) => {
  const kunde = await gekuendigterStarterKunde("alt_nicht_gemerkt");
  const prorationDate = await angezeigterZeitpunkt(kunde);
  const erster = await waehrendStripeArbeitet(t, {
    weg: aboAendern("alt_nicht_gemerkt"),
    feld: KUENDIGUNG_AUFHEBEN,
    wirkt: SOFORT,
    alsNaechste: MERKEN_WECHSELN_AUFHEBEN,
    anfrage: () => beauftrageUndHebeAuf(kunde, prorationDate),
    geschieht: () => nachbau.bestelle({ ...aboAendern("alt_nicht_gemerkt"), ...AUFTRAG_MERKEN, ...FEHLER_VON_STRIPE }),
  });
  assert.deepEqual(erster, NICHT_VERFUEGBAR);
  assert.deepEqual(await beauftrageUndHebeAuf(kunde, prorationDate), ERLEDIGT);

  await alterAuftragHebtNeueKuendigungNichtAuf(kunde, prorationDate);
});

test("Gekündigter Starter wechselte zu Pro, Stripe hob die Kündigung nicht auf, und der Kunde nahm sie selbst zurück: auch dann hebt der alte Auftrag eine neue Kündigung nicht auf", async () => {
  const kunde = await gekuendigterStarterKunde("alt_selbst_zurueck");
  const prorationDate = await angezeigterZeitpunkt(kunde);
  await nachbau.bestelle({ ...aboAendern("alt_selbst_zurueck"), ...KUENDIGUNG_AUFHEBEN, ...FEHLER_VON_STRIPE });
  assert.deepEqual(await beauftrageUndHebeAuf(kunde, prorationDate), NICHT_VERFUEGBAR);
  assert.deepEqual(await kunde.sende(ZURUECKNEHMEN), ERLEDIGT);

  await alterAuftragHebtNeueKuendigungNichtAuf(kunde, prorationDate);
});

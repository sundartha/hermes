import assert from "node:assert/strict";
import { after, test } from "node:test";
import { format } from "node:util";

import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { halteBisZurFrist } from "../gemeinsam/nachbau.js";
import {
  PERIODE,
  PRO,
  STARTER,
  VORPERIODE,
  aboVon,
  bestandMitZeitplan,
  kennungenVon,
  kopieVon,
  phaseZu,
  proBestand,
  starterBestand,
  wechselvorschauVon,
} from "../gemeinsam/stripe-bestand.js";

const STAND = "/api/self-service/billing/subscription";
const VORSCHAU = `${STAND}/upgrade-preview`;
const ZU_PRO = `${STAND}/upgrade`;
const UEBERSICHT = "/api/self-service/state";

const antwortMit = (body) => ({ status: 200, body });
const ERLEDIGT = Object.freeze(antwortMit({ status: "done" }));
const LAEUFT_NOCH = Object.freeze(antwortMit({ status: "processing" }));
const abgewiesen = (error) => ({ status: 409, body: { error } });
const KARTE_ABGELEHNT = Object.freeze({ status: 402, body: { error: "payment_failed" } });
const NICHT_VERFUEGBAR = Object.freeze({ status: 502, body: { error: "billing_unavailable" } });

const antwortVonStripe = (status, error) => ({ status, inhalt: JSON.stringify({ error: { message: "interner Text von Stripe", ...error } }) });
const FEHLER_VON_STRIPE = Object.freeze(antwortVonStripe(500, { type: "api_error" }));
const ABLEHNUNG_VON_STRIPE = Object.freeze(antwortVonStripe(400, { type: "invalid_request_error" }));
const FREIGABE_IM_FEHLER = "pi_im_fehler_secret_erfunden";
const KARTENFEHLER_VON_STRIPE = Object.freeze(antwortVonStripe(402, { type: "card_error", code: "card_declined", payment_intent: { id: "pi_im_fehler", client_secret: FREIGABE_IM_FEHLER } }));

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const ZAHLUNGSFRIST_MS = 30_000;
const LANGE_ZAHLUNG_MS = 15_000;
const MINUTE_S = 60;
const VIERTELSTUNDE_S = 900;

const { nachbau, angemeldeterKunde, beiStripe, mailsAn, meldeAboAenderung, protokoll, zahlungZu } = await starteHermesMitNachbau({ after });

const ABO_LISTE = Object.freeze({ methode: "GET", pfad: "/v1/subscriptions" });
const RECHNUNG_LESEN = Object.freeze({ methode: "GET", pfad: "/v1/invoices/{invoice}" });
const RECHNUNG_STORNIEREN = Object.freeze({ methode: "POST", pfad: "/v1/invoices/{invoice}/void" });
const ZAHLUNG_BESTAETIGEN = Object.freeze({ methode: "POST", pfad: "/v1/payment_intents/{intent}/confirm" });
const aboAendern = (name) => ({ methode: "POST", pfad: `/v1/subscriptions/${kennungenVon(name).abo}` });
const zeitplanLoesen = (name) => ({ methode: "POST", pfad: `/v1/subscription_schedules/${kennungenVon(name).zeitplan}/release` });
const TARIFWECHSEL = Object.freeze({ feld: "items[0][price]" });
const AUFTRAG_MERKEN = Object.freeze({ feld: "metadata[pro_auftrag]" });
const ERST_MERKEN_DANN_WECHSELN = 2;

const vorschauenZu = (name, zahlung) => ({ wechselvorschauen: [wechselvorschauVon(name, { zahlung })] });
const starterVorDemWechsel = (name, zahlung = "gelingt") =>
  starterBestand(name, { abos: [aboVon(name, { latest_invoice: kennungenVon(name).rechnung })], ...vorschauenZu(name, zahlung) });
const ersterStarterMonat = (name) => ({ ...bestandMitZeitplan(name, [phaseZu(PRO, VORPERIODE), phaseZu(STARTER, PERIODE)]), ...vorschauenZu(name) });
const starterKunde = (name, zahlung) => angemeldeterKunde(name, starterVorDemWechsel(name, zahlung), kopieVon(name));
const naechsteZahlungGelingt = (name) => nachbau.legeStripeBestandAn(vorschauenZu(name, "gelingt"));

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

const zeigeVorschau = (kunde) => lies(kunde, VORSCHAU);
const angebotVom = (prorationDate) => ({ prorationDate, creditCents: 0 });
const beauftrage = (kunde, { prorationDate, creditCents }) => kunde.sende(ZU_PRO, { body: { prorationDate, creditCents } });

async function wechsle(kunde) {
  const angebot = await zeigeVorschau(kunde);
  return { angebot, antwort: await beauftrage(kunde, angebot) };
}

const PRO_LAEUFT = Object.freeze({ tarif: "business", zustand: "aktiv", minuten: 120 });
const STARTER_LAEUFT = Object.freeze({ tarif: "starter", zustand: "aktiv", minuten: 30 });

async function standVon(kunde) {
  const { planSlug: tarif, zustand } = (await lies(kunde, STAND)).subscription;
  const { includedMinutes: minuten } = (await lies(kunde, UEBERSICHT)).quota;
  return { tarif, zustand, minuten };
}

async function wechselrechnungen(name) {
  const { rechnungen } = await beiStripe(name);
  return rechnungen.filter(({ id }) => id !== kennungenVon(name).rechnung);
}
async function rechnungsstatus(name) {
  const rechnungen = await wechselrechnungen(name);
  return rechnungen.map(({ status }) => status).toSorted();
}
async function abgebucht(name) {
  const betraege = (await wechselrechnungen(name)).map(({ amount_paid: bezahlt }) => bezahlt);
  return betraege.filter((betrag) => betrag > 0);
}

function freigabeAus({ status, body }) {
  assert.deepEqual({ status, stand: body.status, angaben: Object.keys(body).toSorted() }, { status: 200, stand: "requires_action", angaben: ["clientSecret", "status"] }, `Antwort: ${JSON.stringify(body)}`);
  return body.clientSecret;
}

async function stripeMeldet(name) {
  assert.equal((await meldeAboAenderung(name)).status, 200, "Hermes nimmt die Stripe-Meldung an");
}

function schreibtMit(t) {
  const zeilen = [];
  for (const art of ["log", "info", "warn", "error", "debug"]) t.mock.method(console, art, (...teile) => zeilen.push(format(...teile)));
  const bisher = protokoll.length;
  return () => [...zeilen, ...protokoll.slice(bisher)];
}

test("Wechsel zu Pro fünf Minuten nach der Vorschau: abgebucht wird genau einmal der angezeigte Betrag, die Rechnung nennt den angezeigten Abzug, und Pro ersetzt Starter mit seinen Minuten", async () => {
  const kunde = await starterKunde("wechsel");
  const angebot = await zeigeVorschau(kunde);
  spaeter(5 * MINUTE_S);

  assert.deepEqual(await beauftrage(kunde, angebot), ERLEDIGT);

  const rechnungen = await wechselrechnungen("wechsel");
  assert.deepEqual(rechnungen.map(({ status, amount_paid: bezahlt }) => ({ status, bezahlt })), [{ status: "paid", bezahlt: angebot.amountCents }]);
  const [{ lines }] = rechnungen;
  assert.deepEqual(lines.data.map(({ amount }) => amount).filter((betrag) => betrag < 0), [-angebot.creditCents]);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  const { abos } = await beiStripe("wechsel");
  assert.deepEqual(abos.map(({ items }) => items.data.map(({ price }) => price.id)), [[PRO.id]], "ein Abo mit einem Posten");
});

test("Pro gilt schon, der Kunde klickt mit einer alten Vorschau auf Wechsel zu Pro: Erfolg, und bei Stripe bleibt alles, wie es war", async () => {
  const kunde = await angemeldeterKunde("schon_pro", proBestand("schon_pro"), kopieVon("schon_pro", { planSlug: "business" }));
  const vorher = await beiStripe("schon_pro");

  assert.deepEqual(await beauftrage(kunde, angebotVom(jetztS() - 2 * VIERTELSTUNDE_S)), ERLEDIGT);
  assert.deepEqual(await beiStripe("schon_pro"), vorher);
});

test("Erster Starter-Monat nach einem Wechsel von Pro: Pro gilt wieder, und kein alter Zeitplan kann es später überschreiben", async () => {
  const kunde = await angemeldeterKunde("zurueck_zu_pro", ersterStarterMonat("zurueck_zu_pro"), kopieVon("zurueck_zu_pro"));

  assert.deepEqual((await wechsle(kunde)).antwort, ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual((await beiStripe("zurueck_zu_pro")).abos.map(({ schedule }) => schedule), [null]);
});

test("Stripe löst den alten Zeitplan nicht: 502 billing_unavailable, keine Abbuchung, Starter bleibt", async () => {
  const kunde = await angemeldeterKunde("zeitplan_haengt", ersterStarterMonat("zeitplan_haengt"), kopieVon("zeitplan_haengt"));
  await nachbau.bestelle({ ...zeitplanLoesen("zeitplan_haengt"), ...ABLEHNUNG_VON_STRIPE });

  assert.deepEqual((await wechsle(kunde)).antwort, NICHT_VERFUEGBAR);
  assert.deepEqual(await wechselrechnungen("zeitplan_haengt"), []);
  assert.deepEqual(await standVon(kunde), STARTER_LAEUFT);
});

test("Karte abgelehnt: 402 payment_failed, Starter läuft weiter, die Rechnung ist storniert, keine Mail; mit neuer Vorschau und gedeckter Karte gelingt der Wechsel", async () => {
  const kunde = await starterKunde("abgelehnt", "abgelehnt");

  assert.deepEqual((await wechsle(kunde)).antwort, KARTE_ABGELEHNT);
  assert.deepEqual(await standVon(kunde), STARTER_LAEUFT);
  assert.deepEqual(await rechnungsstatus("abgelehnt"), ["void"], "eine später hinterlegte Karte bezahlt den alten Wechsel nicht");
  assert.deepEqual(await mailsAn("abgelehnt"), []);

  await naechsteZahlungGelingt("abgelehnt");
  spaeter(MINUTE_S);
  assert.deepEqual((await wechsle(kunde)).antwort, ERLEDIGT);
  assert.deepEqual(await abgebucht("abgelehnt"), [297]);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
});

test("Karte abgelehnt, derselbe Auftrag kommt noch einmal: wieder 402, und Stripe versucht keine zweite Zahlung, auch wenn die Karte jetzt gedeckt wäre", async () => {
  const kunde = await starterKunde("abgelehnt_doppelt", "abgelehnt");
  const { angebot } = await wechsle(kunde);
  await naechsteZahlungGelingt("abgelehnt_doppelt");

  assert.deepEqual(await beauftrage(kunde, angebot), KARTE_ABGELEHNT);
  assert.deepEqual(await rechnungsstatus("abgelehnt_doppelt"), ["void"]);
  assert.deepEqual(await standVon(kunde), STARTER_LAEUFT);
});

test("Karte abgelehnt, und Stripe storniert die Rechnung nicht: trotzdem 402; ein neuer Versuch ersetzt sie und bucht einmal ab", async () => {
  const kunde = await starterKunde("kein_storno", "abgelehnt");
  await nachbau.bestelle({ ...RECHNUNG_STORNIEREN, ...FEHLER_VON_STRIPE });
  assert.deepEqual((await wechsle(kunde)).antwort, KARTE_ABGELEHNT);
  assert.deepEqual(await rechnungsstatus("kein_storno"), ["open"]);

  await naechsteZahlungGelingt("kein_storno");
  spaeter(MINUTE_S);
  assert.deepEqual((await wechsle(kunde)).antwort, ERLEDIGT);
  assert.deepEqual(await rechnungsstatus("kein_storno"), ["paid", "void"]);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
});

test("Die Bank verlangt eine Freigabe: der Kunde bekommt die Angaben dafür, sie stehen in keinem Protokoll; bis zur Zahlung gilt Starter, nach Freigabe und Stripe-Meldung Pro", async (t) => {
  const kunde = await starterKunde("freigabe", "freigabe");
  const mitgeschrieben = schreibtMit(t);

  const freigabe = freigabeAus((await wechsle(kunde)).antwort);

  assert.deepEqual(mitgeschrieben().filter((zeile) => zeile.includes(freigabe)), []);
  assert.deepEqual(await standVon(kunde), STARTER_LAEUFT);
  assert.deepEqual(await rechnungsstatus("freigabe"), ["open"], "der Kunde kann die Zahlung noch freigeben");

  await nachbau.schliesseZahlungAb(freigabe);
  await stripeMeldet("freigabe");
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual(await abgebucht("freigabe"), [297]);
});

test("Derselbe Auftrag noch einmal während der offenen Freigabe: dieselbe Zahlung bleibt gültig, und nach der Freigabe meldet derselbe Auftrag Erfolg", async () => {
  const kunde = await starterKunde("freigabe_doppelt", "freigabe");
  const { angebot, antwort } = await wechsle(kunde);
  const freigabe = freigabeAus(antwort);
  spaeter(MINUTE_S);

  assert.equal(freigabeAus(await beauftrage(kunde, angebot)), freigabe);
  assert.deepEqual(await rechnungsstatus("freigabe_doppelt"), ["open"]);

  await nachbau.schliesseZahlungAb(freigabe);
  assert.deepEqual(await beauftrage(kunde, angebot), ERLEDIGT);
  assert.deepEqual(await abgebucht("freigabe_doppelt"), [297]);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
});

test("Neuer Auftrag mit neuer Vorschau während der offenen Freigabe: die alte Rechnung ist storniert, bezahlt wird nur die neue", async () => {
  const kunde = await starterKunde("freigabe_neu", "freigabe");
  freigabeAus((await wechsle(kunde)).antwort);
  spaeter(MINUTE_S);

  const freigabe = freigabeAus((await wechsle(kunde)).antwort);
  assert.deepEqual(await rechnungsstatus("freigabe_neu"), ["open", "void"]);

  await nachbau.schliesseZahlungAb(freigabe);
  assert.deepEqual(await abgebucht("freigabe_neu"), [297]);
});

test("Ein Kunde zahlt sein Abo mit Klarna und wechselt zu Pro: Klarna zahlt einmal, und Pro gilt sofort", async () => {
  const kunde = await starterKunde("klarna", "klarna");

  assert.deepEqual((await wechsle(kunde)).antwort, ERLEDIGT);

  assert.deepEqual(await abgebucht("klarna"), [297]);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
});

test("Klarna verlangt für den Wechsel eine Freigabe: der Kunde bekommt die Angaben dafür, bis zur Zahlung gilt Starter, danach Pro", async () => {
  const kunde = await starterKunde("klarna_freigabe", "klarna_freigabe");

  const freigabe = freigabeAus((await wechsle(kunde)).antwort);
  assert.deepEqual(await standVon(kunde), STARTER_LAEUFT);

  await nachbau.schliesseZahlungAb(freigabe);
  await stripeMeldet("klarna_freigabe");
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual(await abgebucht("klarna_freigabe"), [297]);
});

test("Klarna lehnt den Wechsel ab: 402 payment_failed, Starter läuft weiter, die Rechnung ist storniert", async () => {
  const kunde = await starterKunde("klarna_abgelehnt", "klarna_abgelehnt");

  assert.deepEqual((await wechsle(kunde)).antwort, KARTE_ABGELEHNT);

  assert.deepEqual(await standVon(kunde), STARTER_LAEUFT);
  assert.deepEqual(await rechnungsstatus("klarna_abgelehnt"), ["void"]);
});

test("Stripe fällt aus, bevor Klarna den Wechsel zahlt: 502 billing_unavailable, derselbe Auftrag noch einmal meldet Erfolg mit einer einzigen Abbuchung", async () => {
  const kunde = await starterKunde("klarna_ausfall", "klarna");
  await nachbau.bestelle({ ...ZAHLUNG_BESTAETIGEN, ...FEHLER_VON_STRIPE });

  const { angebot, antwort } = await wechsle(kunde);
  assert.deepEqual(antwort, NICHT_VERFUEGBAR);

  assert.deepEqual(await beauftrage(kunde, angebot), ERLEDIGT);
  assert.deepEqual(await abgebucht("klarna_ausfall"), [297]);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
});

test("Klarna hat den Wechsel bezahlt, aber Stripe zeigt am Abo noch Starter: „processing“ statt Erfolg, nach der Stripe-Meldung gilt Pro", ZEITGRENZE, async (t) => {
  const kunde = await starterKunde("klarna_verzug", "klarna");
  const angebot = await zeigeVorschau(kunde);
  const bisher = (await nachbau.anfragen(ZAHLUNG_BESTAETIGEN)).length;
  const angehalten = await nachbau.bestelle({ ...ZAHLUNG_BESTAETIGEN, ausbleibt: true });
  const auftrag = beauftrage(kunde, angebot);
  await nachbau.warteAufAnfragen(t, ZAHLUNG_BESTAETIGEN, bisher + 1);
  const { abos: data } = await beiStripe("klarna_verzug");
  const nochStarter = await nachbau.bestelle({ ...ABO_LISTE, status: 200, inhalt: JSON.stringify({ object: "list", has_more: false, url: "/v1/subscriptions", data }), anzahl: "alle" });
  await nachbau.nimmZurueck(angehalten);
  const antwort = await auftrag;
  await nachbau.nimmZurueck(nochStarter);

  assert.deepEqual(antwort, LAEUFT_NOCH);
  await stripeMeldet("klarna_verzug");
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual(await abgebucht("klarna_verzug"), [297]);
});

test("Doppelklick auf Wechsel zu Pro: beide Antworten melden Erfolg, eine Abbuchung", async () => {
  const kunde = await starterKunde("doppelklick");
  const angebot = await zeigeVorschau(kunde);

  assert.deepEqual(await Promise.all([beauftrage(kunde, angebot), beauftrage(kunde, angebot)]), [ERLEDIGT, ERLEDIGT]);
  assert.deepEqual(await abgebucht("doppelklick"), [297]);
});

test("Zwei Fenster mit verschiedenen Vorschauen beauftragen den Wechsel gleichzeitig: beide melden Erfolg, eine Abbuchung", async () => {
  const kunde = await starterKunde("zwei_fenster");
  const erstes = await zeigeVorschau(kunde);
  spaeter(MINUTE_S);
  const zweites = await zeigeVorschau(kunde);

  assert.deepEqual(await Promise.all([beauftrage(kunde, erstes), beauftrage(kunde, zweites)]), [ERLEDIGT, ERLEDIGT]);
  assert.deepEqual(await abgebucht("zwei_fenster"), [297]);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
});

test("Die Zahlung läuft noch: „processing“, auch derselbe und ein neuer Auftrag lösen keine zweite Zahlung aus; ist das Geld da, gilt nach der Stripe-Meldung Pro", async () => {
  const kunde = await starterKunde("laeuft", "laeuft");
  const { angebot, antwort } = await wechsle(kunde);
  assert.deepEqual(antwort, LAEUFT_NOCH);
  assert.deepEqual(await standVon(kunde), STARTER_LAEUFT);

  assert.deepEqual(await beauftrage(kunde, angebot), LAEUFT_NOCH, "derselbe Auftrag noch einmal");
  spaeter(MINUTE_S);
  assert.deepEqual((await wechsle(kunde)).antwort, LAEUFT_NOCH, "ein Auftrag mit neuer Vorschau");
  const rechnungen = await wechselrechnungen("laeuft");
  assert.deepEqual(rechnungen.map(({ status }) => status), ["open"]);

  await nachbau.schliesseZahlungAb((await zahlungZu(rechnungen[0].id)).client_secret);
  await stripeMeldet("laeuft");
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual(await abgebucht("laeuft"), [297]);
});

test("Stripe bucht ab, aber die Antwort kommt nicht an: nach 30 Sekunden 502 billing_unavailable, derselbe Auftrag noch einmal meldet Erfolg ohne zweite Zahlung", ZEITGRENZE, async (t) => {
  const kunde = await starterKunde("antwort_verloren");
  const angebot = await zeigeVorschau(kunde);

  const { antwort } = await halteBisZurFrist(t, nachbau, {
    weg: aboAendern("antwort_verloren"),
    stoerung: { ...TARIFWECHSEL, wirkt: "sofort" },
    alsNaechste: ERST_MERKEN_DANN_WECHSELN,
    fristMs: ZAHLUNGSFRIST_MS,
    anfrage: () => beauftrage(kunde, angebot),
  });

  assert.deepEqual(antwort, NICHT_VERFUEGBAR);
  assert.deepEqual(await abgebucht("antwort_verloren"), [297], "Stripe hat schon abgebucht");
  assert.deepEqual(await beauftrage(kunde, angebot), ERLEDIGT);
  assert.deepEqual(await abgebucht("antwort_verloren"), [297]);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
});

test("Der erste Auftrag ist bei Stripe noch unterwegs, während der zweite eintrifft: Stripe führt beide aus, bucht aber einmal ab", ZEITGRENZE, async (t) => {
  const kunde = await starterKunde("unterwegs");
  const angebot = await zeigeVorschau(kunde);
  const weg = aboAendern("unterwegs");
  const erster = await halteBisZurFrist(t, nachbau, {
    weg,
    stoerung: { ...TARIFWECHSEL, wirkt: "beim_zuruecknehmen" },
    alsNaechste: ERST_MERKEN_DANN_WECHSELN,
    fristMs: ZAHLUNGSFRIST_MS,
    anfrage: () => beauftrage(kunde, angebot),
  });
  assert.deepEqual(erster.antwort, NICHT_VERFUEGBAR);
  assert.deepEqual(await wechselrechnungen("unterwegs"), [], "Stripe hat den ersten Auftrag noch nicht ausgeführt");

  const angehalten = await nachbau.bestelle({ ...weg, ...TARIFWECHSEL, ausbleibt: true });
  const bisher = (await nachbau.anfragen(weg)).length;
  const zweiter = beauftrage(kunde, angebot);
  await nachbau.warteAufAnfragen(t, weg, bisher + ERST_MERKEN_DANN_WECHSELN);
  await nachbau.nimmZurueck(erster.bestellung);
  await nachbau.nimmZurueck(angehalten);

  assert.deepEqual(await zweiter, ERLEDIGT);
  assert.deepEqual((await wechselrechnungen("unterwegs")).map(({ amount_paid: bezahlt }) => bezahlt), [297]);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
});

test("Die Zahlung dauert bei Stripe 15 Sekunden: Hermes wartet und meldet Erfolg", ZEITGRENZE, async (t) => {
  const kunde = await starterKunde("lange_zahlung");
  const angebot = await zeigeVorschau(kunde);
  const weg = aboAendern("lange_zahlung");
  steuereTestUhr({ art: "anhalten" });
  const angehalten = await nachbau.bestelle({ ...weg, ...TARIFWECHSEL, ausbleibt: true });

  const antwort = beauftrage(kunde, angebot);
  await nachbau.warteAufAnfragen(t, weg, ERST_MERKEN_DANN_WECHSELN);
  steuereTestUhr({ art: "vorstellen", ms: LANGE_ZAHLUNG_MS });
  await nachbau.nimmZurueck(angehalten);

  assert.deepEqual(await antwort, ERLEDIGT);
  assert.deepEqual(await abgebucht("lange_zahlung"), [297]);
});

test("Stripe fällt gleich nach der Abbuchung aus: 502 billing_unavailable statt einer geratenen Antwort, derselbe Auftrag noch einmal meldet Erfolg ohne zweite Zahlung", ZEITGRENZE, async (t) => {
  const kunde = await starterKunde("ausfall_danach");
  const angebot = await zeigeVorschau(kunde);
  const weg = aboAendern("ausfall_danach");
  const angehalten = await nachbau.bestelle({ ...weg, ...TARIFWECHSEL, ausbleibt: true, wirkt: "sofort" });

  const auftrag = beauftrage(kunde, angebot);
  await nachbau.warteAufAnfragen(t, weg, ERST_MERKEN_DANN_WECHSELN);
  const ausfall = await nachbau.bestelle({ ...ABO_LISTE, ...FEHLER_VON_STRIPE, anzahl: "alle" });
  await nachbau.nimmZurueck(angehalten);
  const antwort = await auftrag;
  await nachbau.nimmZurueck(ausfall);

  assert.deepEqual(antwort, NICHT_VERFUEGBAR);
  assert.deepEqual(await beauftrage(kunde, angebot), ERLEDIGT);
  assert.deepEqual(await abgebucht("ausfall_danach"), [297]);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
});

test("Hermes kann den Ausgang der Zahlung nicht lesen: 502 billing_unavailable, die Rechnung bleibt offen, derselbe Auftrag bringt danach die Freigabe", async () => {
  const kunde = await starterKunde("nicht_lesbar", "freigabe");
  const angebot = await zeigeVorschau(kunde);
  await nachbau.bestelle({ ...RECHNUNG_LESEN, ...FEHLER_VON_STRIPE });

  assert.deepEqual(await beauftrage(kunde, angebot), NICHT_VERFUEGBAR);
  assert.deepEqual(await rechnungsstatus("nicht_lesbar"), ["open"]);

  await nachbau.schliesseZahlungAb(freigabeAus(await beauftrage(kunde, angebot)));
  assert.deepEqual(await abgebucht("nicht_lesbar"), [297]);
});

for (const { fall, name, stoerung } of [
  { fall: "Stripe führt den Tarifwechsel nicht aus", name: "nicht_ausgefuehrt", stoerung: { ...TARIFWECHSEL, ...FEHLER_VON_STRIPE } },
  { fall: "Stripe merkt sich den Auftrag nicht, ohne den ein zweiter Klick nicht zu erkennen wäre", name: "nicht_gemerkt", stoerung: { ...AUFTRAG_MERKEN, ...FEHLER_VON_STRIPE } },
  { fall: "Stripe sagt ja, aber es entsteht keine Rechnung", name: "ohne_wirkung", stoerung: { ...TARIFWECHSEL, status: 200, inhalt: "{}" } },
]) {
  test(`${fall}: 502 billing_unavailable, keine Abbuchung, Starter bleibt, keine Mail; der nächste Klick gelingt`, async () => {
    const kunde = await angemeldeterKunde(name, { ...starterVorDemWechsel(name), abos: [aboVon(name)] }, kopieVon(name));
    await nachbau.bestelle({ ...aboAendern(name), ...stoerung });

    const { angebot, antwort } = await wechsle(kunde);
    assert.deepEqual(antwort, NICHT_VERFUEGBAR);
    assert.deepEqual(await wechselrechnungen(name), []);
    assert.deepEqual(await standVon(kunde), STARTER_LAEUFT);
    assert.deepEqual(await mailsAn(name), []);

    assert.deepEqual(await beauftrage(kunde, angebot), ERLEDIGT);
    assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  });
}

test("Stripe lehnt den Wechsel als unzulässig ab, etwa wegen der Zahlungsart: 409 upgrade_rejected ohne den Text von Stripe, Starter bleibt", async () => {
  const kunde = await starterKunde("unzulaessig");
  await nachbau.bestelle({ ...aboAendern("unzulaessig"), ...TARIFWECHSEL, ...ABLEHNUNG_VON_STRIPE });

  assert.deepEqual((await wechsle(kunde)).antwort, abgewiesen("upgrade_rejected"));
  assert.deepEqual(await standVon(kunde), STARTER_LAEUFT);
});

test("Stripe beantwortet den Wechsel mit einem Kartenfehler: 402 payment_failed, Starter bleibt, und die Freigabekennung aus dem Fehler steht in keinem Protokoll", async (t) => {
  const kunde = await starterKunde("kartenfehler");
  await nachbau.bestelle({ ...aboAendern("kartenfehler"), ...TARIFWECHSEL, ...KARTENFEHLER_VON_STRIPE });
  const mitgeschrieben = schreibtMit(t);

  assert.deepEqual((await wechsle(kunde)).antwort, KARTE_ABGELEHNT);
  assert.deepEqual(mitgeschrieben().filter((zeile) => zeile.includes(FREIGABE_IM_FEHLER)), []);
  assert.deepEqual(await standVon(kunde), STARTER_LAEUFT);
});

for (const { fall, name, bestand, kopie, vorSekunden = 0, error } of [
  { fall: "die Vorschau ist älter als 15 Minuten", name: "abgelaufen", bestand: ersterStarterMonat("abgelaufen"), vorSekunden: VIERTELSTUNDE_S + 1, error: "preview_expired" },
  { fall: "eine Zahlung ist überfällig", name: "ueberfaellig", bestand: starterBestand("ueberfaellig", { abos: [aboVon("ueberfaellig", { status: "past_due" })], ...vorschauenZu("ueberfaellig") }), kopie: { zustand: "zahlung_offen" }, error: "upgrade_not_possible" },
]) {
  test(`Wechsel zu Pro, ${fall}: 409 ${error}, keine Mail, und bei Stripe bleibt alles, wie es war`, async () => {
    const kunde = await angemeldeterKunde(name, bestand, kopieVon(name, kopie));
    const vorher = await beiStripe(name);

    assert.deepEqual(await beauftrage(kunde, angebotVom(jetztS() - vorSekunden)), abgewiesen(error));
    assert.deepEqual(await beiStripe(name), vorher);
    assert.deepEqual(await mailsAn(name), []);
  });
}

test("Wechsel zu Pro ohne den Zeitpunkt der Vorschau: 400 invalid_body, und auch danach ist bei Stripe alles, wie es war", async () => {
  const kunde = await starterKunde("ungueltig");
  const vorher = await beiStripe("ungueltig");

  assert.deepEqual(await kunde.sende(ZU_PRO), { status: 400, body: { error: "invalid_body" } });
  assert.deepEqual(await kunde.sende(`${STAND}/abort-upgrade`), ERLEDIGT, "ein gültiger Auftrag danach, er läuft hinter allem, was der abgewiesene noch täte");
  assert.deepEqual(await beiStripe("ungueltig"), vorher);
});

import assert from "node:assert/strict";
import { after, test } from "node:test";

import { NUMMER_BESTELLT, mandantVon, starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { OTLP_MESSWERTE_TOKEN, STRIPE_FALSCHES_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { metrikenVon, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { GEKUENDIGT, PRO, aboVon, kopieVon, postenZu, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { offeneKundenAblauf } from "./offene-kunden-ablauf.js";

const STAND = "/api/self-service/billing/status?sprache=de";
const KASSE = "/api/self-service/billing/checkout-session";
const ABO_LISTE = Object.freeze({ methode: "GET", pfad: "/v1/subscriptions" });
const FEHLER_VON_STRIPE = Object.freeze({ status: 500, inhalt: JSON.stringify({ error: { type: "api_error", message: "interner Text von Stripe" } }) });
const ANGENOMMEN = Object.freeze({ status: 200 });
const ABGELEHNT = Object.freeze({ status: 400 });
const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const KNAPP_UEBER_FUENF_MINUTEN_MS = 301_000;
const ALARM = "[Hermes] Aktivierung wartet auf Provisioning: ";
const ABO_KONFLIKT = "hermes.stripe.subscription_conflict";
const EXPORT_INTERVALL_MS = 60_000;

const hermes = await starteHermesMitNachbau({ after });
const { nachbau, angemeldeterKunde, gesperrterKunde, liesBeiStripe, meldetSichNeuAn, meldeAboAenderung, stripeEreignis, stelleZu, weiteresHermes, sql } = hermes;
const { minutenVergehen } = offeneKundenAblauf(hermes);

const FREIGESCHALTET = Object.freeze({ status: "active", planSlug: "starter", zustand: "aktiv", hasCard: true });

const mitAbo = (name, felder) => starterBestand(name, { abos: [aboVon(name, felder)] });
const fruehererKauf = (name) => aboVon(name, { id: `sub_frueher_${name}`, status: "canceled" });

async function allesVon(kunde) {
  const { status, body } = await kunde.hole(STAND);
  assert.equal(status, 200, `GET ${STAND} antwortet dem Kunden, Antwort: ${JSON.stringify(body)}`);
  return body;
}

async function standVon(kunde) {
  const { status, planSlug, zustand, hasCard } = await allesVon(kunde);
  return { status, planSlug, zustand, hasCard };
}

test("Stripe meldet das neue Abo eines Kunden: er ist freigeschaltet und sieht Starter mit seiner Karte", async () => {
  const kunde = await gesperrterKunde("neu", starterBestand("neu"));

  assert.deepEqual(await meldeAboAenderung("neu"), ANGENOMMEN);
  assert.deepEqual(await standVon(kunde), FREIGESCHALTET);
});

test("Eine Meldung nennt das Abo gekündigt, beendet und auf Pro, bei Stripe läuft Starter weiter: es gilt, was bei Stripe steht", async () => {
  const kunde = await angemeldeterKunde("inhalt", starterBestand("inhalt"), kopieVon("inhalt"));
  const veraltet = aboVon("inhalt", { ...GEKUENDIGT, status: "canceled", items: { data: [{ price: PRO, current_period_start: 1, current_period_end: 2 }] } });

  assert.deepEqual(await stelleZu(stripeEreignis("customer.subscription.updated", veraltet)), ANGENOMMEN);
  const { statusLine, ...stand } = await allesVon(kunde);
  assert.deepEqual({ planSlug: stand.planSlug, zustand: stand.zustand, status: stand.status }, { planSlug: "starter", zustand: "aktiv", status: "active" });
  assert.match(statusLine, /^Aktiv ·/);
});

test("Eine Meldung nennt keine Abo-Kennung: sie ist angenommen, und der Kunde ist freigeschaltet, weil sein Abo bei Stripe läuft", async () => {
  const kunde = await gesperrterKunde("ohne_kennung", starterBestand("ohne_kennung"));
  const ohneKennung = aboVon("ohne_kennung", { id: undefined });

  assert.deepEqual(await stelleZu(stripeEreignis("customer.subscription.updated", ohneKennung)), ANGENOMMEN);
  assert.deepEqual(await standVon(kunde), FREIGESCHALTET);
});

test("Stripe stellt dieselbe Meldung zweimal zu: beide sind angenommen, und der Kunde sieht danach dasselbe wie nach der ersten", async () => {
  const kunde = await gesperrterKunde("doppelt", starterBestand("doppelt"));
  const meldung = stripeEreignis("customer.subscription.created", aboVon("doppelt"));

  assert.deepEqual(await stelleZu(meldung), ANGENOMMEN);
  const nachDerErsten = await allesVon(kunde);
  assert.deepEqual(await stelleZu(meldung), ANGENOMMEN);
  assert.deepEqual(await allesVon(kunde), nachDerErsten);
  assert.deepEqual(await standVon(kunde), FREIGESCHALTET);
});

test("Der Kunde hat nach einem beendeten Abo neu gekauft, dann erst meldet Stripe das Ende des alten: er bleibt mit dem neuen freigeschaltet", async () => {
  const altes = fruehererKauf("wechsel");
  const kunde = await angemeldeterKunde("wechsel", starterBestand("wechsel", { abos: [altes, aboVon("wechsel")] }), kopieVon("wechsel", { subscriptionId: altes.id }));

  assert.deepEqual(await stelleZu(stripeEreignis("customer.subscription.deleted", altes)), ANGENOMMEN);
  assert.deepEqual(await standVon(kunde), FREIGESCHALTET);
});

test("Stripe fällt beim Lesen der Abos aus: Die Meldung ist angenommen, für den Kunden ändert sich nichts, und eine Minute später schaltet Hermes ihn selbst frei", async () => {
  const kunde = await gesperrterKunde("stripe_ausfall", starterBestand("stripe_ausfall"));
  const vorher = await allesVon(kunde);
  await nachbau.bestelle({ ...ABO_LISTE, ...FEHLER_VON_STRIPE });

  assert.deepEqual(await stelleZu(stripeEreignis("customer.subscription.created", aboVon("stripe_ausfall"))), ANGENOMMEN);
  assert.deepEqual(await allesVon(kunde), vorher);
  await minutenVergehen(1);
  assert.deepEqual(await standVon(kunde), FREIGESCHALTET);
});

test("Die Datenbank fällt aus, als das Abo schon eingetragen, der Kunde aber noch gesperrt ist: Die Meldung ist angenommen, und eine Minute später schaltet Hermes ihn selbst frei", async (t) => {
  const kunde = await gesperrterKunde("db_ausfall", starterBestand("db_ausfall"));
  const meldung = stripeEreignis("customer.subscription.created", aboVon("db_ausfall"));
  const stoerung = await stoereDatenbank(t, sql, { tabelle: "tenant", bei: "UPDATE", wenn: `NEW.id = '${mandantVon("db_ausfall")}' AND OLD.status = 'suspended' AND NEW.status = 'active'` });

  assert.deepEqual(await stelleZu(meldung), ANGENOMMEN);
  assert.equal((await standVon(kunde)).status, "suspended");
  await stoerung.beheben();
  await minutenVergehen(1);
  assert.deepEqual(await standVon(kunde), FREIGESCHALTET);
});

test("Das Abo läuft bei Stripe zu einem Preis, den Hermes nicht kennt: die Meldung ist angenommen, der Kunde behält seinen Stand", async () => {
  const kunde = await angemeldeterKunde("unklar", mitAbo("unklar", { items: postenZu({ id: "price_unbekannt" }) }), kopieVon("unklar"));
  const vorher = await allesVon(kunde);

  assert.deepEqual(await meldeAboAenderung("unklar"), ANGENOMMEN);
  assert.deepEqual(await allesVon(kunde), vorher);
  assert.deepEqual({ zustand: vorher.zustand, status: vorher.status }, { zustand: "aktiv", status: "active" });
});

test("Das Abo ist bei Stripe beendet: der Kunde ist abgemeldet und gesperrt, sieht nach neuer Anmeldung das beendete Abo, und seine Karte wird nicht übernommen", async () => {
  const kunde = await angemeldeterKunde("beendet", mitAbo("beendet", { status: "canceled" }), kopieVon("beendet"));

  assert.deepEqual(await meldeAboAenderung("beendet"), ANGENOMMEN);
  assert.equal((await kunde.hole(STAND)).status, 401);
  assert.deepEqual(await standVon(await meldetSichNeuAn("beendet")), { status: "suspended", planSlug: "starter", zustand: "beendet", hasCard: false });
});

test("Die Zahlung ist bei Stripe offen: der gesperrte Kunde sieht das, bleibt gesperrt, und seine Karte ist hinterlegt", async () => {
  const kunde = await gesperrterKunde("offen", mitAbo("offen", { status: "past_due" }));

  assert.deepEqual(await meldeAboAenderung("offen"), ANGENOMMEN);
  assert.deepEqual(await standVon(kunde), { status: "suspended", planSlug: "starter", zustand: "zahlung_offen", hasCard: true });
});

test("Stripe meldet eine gescheiterte Zahlung, ohne das Abo zu nennen: der aktive Kunde sieht die offene Zahlung und bleibt aktiv und angemeldet", async () => {
  const kunde = await angemeldeterKunde("zahlung_gescheitert", mitAbo("zahlung_gescheitert", { status: "past_due" }), kopieVon("zahlung_gescheitert"));

  assert.deepEqual(await stelleZu(stripeEreignis("invoice.payment_failed", { customer: "cus_zahlung_gescheitert" })), ANGENOMMEN);
  assert.deepEqual(await standVon(kunde), { status: "active", planSlug: "starter", zustand: "zahlung_offen", hasCard: true });
});

test("Das Abo ist bei Stripe zum 01.01.2030 gekündigt: der Kunde sieht das Ende; nimmt er zurück, sieht er es nicht mehr", async () => {
  const kunde = await angemeldeterKunde("gekuendigt", mitAbo("gekuendigt", GEKUENDIGT), kopieVon("gekuendigt"));

  assert.deepEqual(await meldeAboAenderung("gekuendigt"), ANGENOMMEN);
  assert.match((await allesVon(kunde)).statusLine, /^Aktiv bis 2030-01-01 ·/);

  await nachbau.legeStripeBestandAn({ abos: [aboVon("gekuendigt")] });
  assert.deepEqual(await meldeAboAenderung("gekuendigt"), ANGENOMMEN);
  assert.match((await allesVon(kunde)).statusLine, /^Aktiv ·/);
});

for (const { fall, name, kundeDerMeldung } of [
  { fall: "nennt keinen Stripe-Kunden, nur seinen Mandanten", name: "ohne_kunden", kundeDerMeldung: null },
  { fall: "nennt einen fremden Stripe-Kunden und seinen Mandanten", name: "fremder_kunde", kundeDerMeldung: "cus_gehoert_niemandem" },
]) {
  test(`Eine Meldung ${fall}: sie ist angenommen, für den Kunden ändert sich nichts`, async () => {
    const kunde = await angemeldeterKunde(name, mitAbo(name, { status: "canceled" }), kopieVon(name));
    const vorher = await allesVon(kunde);
    const beendet = aboVon(name, { customer: kundeDerMeldung, status: "canceled", metadata: { tenant_ref: mandantVon(name) } });

    assert.deepEqual(await stelleZu(stripeEreignis("customer.subscription.deleted", beendet)), ANGENOMMEN);
    assert.deepEqual(await allesVon(kunde), vorher);
  });
}

async function starteMessung(t) {
  const { starteTelemetrie } = await import("../../src/utils/telemetrie.ts");
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, token: OTLP_MESSWERTE_TOKEN, intervallMs: EXPORT_INTERVALL_MS });
  t.after(async () => {
    await telemetrie.stoppe();
    await empfaenger.stop();
  });
  return async function konflikte() {
    await telemetrie.spuele();
    const konfliktzaehler = metrikenVon(empfaenger.exporte.at(-1)).filter(({ name }) => name === ABO_KONFLIKT);
    const punkte = konfliktzaehler.flatMap(({ sum }) => sum.dataPoints);
    return punkte.reduce((summe, punkt) => summe + Number(punkt.asInt ?? punkt.asDouble), 0);
  };
}

test("Bei Stripe laufen zwei Abos eines Kunden: er behält seinen Stand, und die Kennzahl für den Alarm steigt um genau 1", ZEITGRENZE, async (t) => {
  const konflikte = await starteMessung(t);
  await angemeldeterKunde("ein_abo", starterBestand("ein_abo"), kopieVon("ein_abo"));
  assert.deepEqual(await meldeAboAenderung("ein_abo"), ANGENOMMEN);
  assert.equal(await konflikte(), 0);

  const zweites = aboVon("zwei_abos", { id: "sub_zweites", status: "past_due", items: postenZu(PRO) });
  const kunde = await angemeldeterKunde("zwei_abos", starterBestand("zwei_abos", { abos: [aboVon("zwei_abos"), zweites] }), kopieVon("zwei_abos"));
  const vorher = await allesVon(kunde);
  assert.deepEqual(await meldeAboAenderung("zwei_abos"), ANGENOMMEN);
  assert.deepEqual(await allesVon(kunde), vorher);
  assert.equal(await konflikte(), 1);
});

test("Drei neue Kunden: einer zahlt noch, einer bekommt eine Nummer, für einen lässt sich keine bestellen: der Betreiber bekommt nur für den letzten einen Alarm", ZEITGRENZE, async (t) => {
  const alarmeingang = await starteBetterStackAttrappe();
  t.after(() => alarmeingang.close());
  const bestelle = async (mandant) => (mandant === mandantVon("mit_nummer") ? NUMMER_BESTELLT : { ok: false, fehler: "tenant_cap" });
  const bei = await weiteresHermes({ betterstackAlertUrl: alarmeingang.url }, bestelle);
  for (const [name, status] of [["zahlt_noch", "past_due"], ["mit_nummer", "active"], ["ohne_nummer", "active"]]) {
    await gesperrterKunde(name, mitAbo(name, { status }));
    assert.deepEqual(await stelleZu(stripeEreignis("customer.subscription.created", aboVon(name)), { bei }), ANGENOMMEN);
  }

  const alarme = (await alarmeingang.aufMeldungen(1)).map(({ text }) => text);
  assert.deepEqual(alarme, [`${ALARM}tenant=${mandantVon("ohne_nummer")} provision=withheld:tenant_cap`]);
});

for (const { fall, name, zustellung } of [
  { fall: "falscher Signatur", name: "falsch_signiert", zustellung: { geheimnis: STRIPE_FALSCHES_GEHEIMNIS } },
  { fall: "einer Signatur, die eine Sekunde älter als fünf Minuten ist", name: "alte_signatur", zustellung: { verspaetungMs: KNAPP_UEBER_FUENF_MINUTEN_MS } },
]) {
  test(`Eine Meldung mit ${fall}: 400, der Kunde wird nicht freigeschaltet`, async () => {
    const kunde = await gesperrterKunde(name, starterBestand(name));
    const vorher = await allesVon(kunde);

    assert.deepEqual(await stelleZu(stripeEreignis("customer.subscription.created", aboVon(name)), zustellung), ABGELEHNT);
    assert.deepEqual(await allesVon(kunde), vorher);
    assert.equal(vorher.status, "suspended");
  });
}

test("Ein Bestandskunde hat ein Abo, dessen Zustand Hermes noch nicht kennt: die Kasse öffnet nicht, 409 subscription_exists", async () => {
  const kunde = await angemeldeterKunde("bestand", starterBestand("bestand"), { subscriptionId: "sub_bestand", planSlug: "starter" });

  assert.deepEqual(await kunde.sende(KASSE, { body: { plan: "starter" } }), { status: 409, body: { error: "subscription_exists", zustand: null } });
  const { data: kassen } = await liesBeiStripe("/v1/checkout/sessions?customer=cus_bestand");
  assert.deepEqual(kassen, []);
});

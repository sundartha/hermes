import assert from "node:assert/strict";
import { after, test } from "node:test";

import { mandantVon } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { PERIODE, aboVon, kennungenVon, proBestand, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { ABOS_AUFLISTEN, BEREIT, FEHLER_VON_STRIPE, KASSEN_AUFLISTEN, KASSE_ABGELAUFEN, NICHT_VERFUEGBAR, starteBezahlseite } from "./bezahlseite-ablauf.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });

const { nachbau, aboLautHermes, angemeldeterBesucher, beiStripe, drueckt, gesperrterKunde, kassenVon, kundeOhneAbo, meldetSichNeuAn, oeffnet, offeneKasse, sql, stelleZu, stripeEreignis } = await starteBezahlseite({ after });

const laeuftSchon = (zustand) => ({ status: 409, body: { error: "subscription_exists", zustand } });
const bezahlt = ({ kasse }) => nachbau.bezahleKasse({ kasse });
const anzahlAbos = async (name) => (await beiStripe(name)).abos.length;

test("Hermes weiß von einem Abo mit offener Zahlung: Öffnen und Knopf antworten 409 subscription_exists, auch wenn Stripe die Abos gerade nicht nennt, und die Kasse bleibt unberührt", async () => {
  const kunde = await kundeOhneAbo("schon_abonniert");
  const offen = await offeneKasse(kunde);
  const abo = aboVon("schon_abonniert", { status: "past_due" });
  await nachbau.legeStripeBestandAn({ abos: [abo] });
  assert.deepEqual(await stelleZu(stripeEreignis("customer.subscription.created", abo)), { status: 200 });
  const ausfall = await nachbau.bestelle({ ...ABOS_AUFLISTEN, ...FEHLER_VON_STRIPE, anzahl: "alle" });

  const antworten = [await oeffnet(kunde, { plan: "business", kauf: offen.kauf }), await drueckt(kunde, offen)];
  await nachbau.nimmZurueck(ausfall);

  assert.deepEqual(antworten, [laeuftSchon("zahlung_offen"), laeuftSchon("zahlung_offen")]);
  assert.deepEqual(await kassenVon("schon_abonniert"), ["open"]);
});

for (const { fall, name, nochEinmal } of [
  { fall: "öffnet im selben Browser noch einmal", name: "bezahlt_selber_browser", nochEinmal: (kunde, { kauf }) => oeffnet(kunde, { kauf }) },
  { fall: "öffnet in einem anderen Browser noch einmal", name: "bezahlt_anderer_browser", nochEinmal: (kunde) => oeffnet(kunde) },
  { fall: "drückt den Knopf noch einmal", name: "bezahlt_knopf", nochEinmal: (kunde, offen) => drueckt(kunde, offen) },
]) {
  test(`Der Kunde hat gerade bezahlt, Hermes weiß es noch nicht, und er ${fall}: 409 subscription_exists statt eines zweiten Kaufs, und Hermes kennt danach sein Abo`, async () => {
    const kunde = await kundeOhneAbo(name);
    const offen = await offeneKasse(kunde, { plan: "business" });
    await bezahlt(offen);

    assert.deepEqual(await nochEinmal(kunde, offen), laeuftSchon("aktiv"));
    assert.deepEqual(await kassenVon(name), ["complete"]);
    assert.deepEqual(await aboLautHermes(kunde), { planSlug: "business", zustand: "aktiv" });
  });
}

test("Bei Stripe laufen zwei Abos, von denen Hermes nichts weiß: 409 subscription_exists ohne Zustand und keine Kasse", async () => {
  const kunde = await gesperrterKunde("zwei_abos", starterBestand("zwei_abos", { abos: [aboVon("zwei_abos"), aboVon("zwei_abos", { id: "sub_zwei_abos_2" })] }));

  assert.deepEqual(await oeffnet(kunde), laeuftSchon(null));
  assert.deepEqual(await kassenVon("zwei_abos"), []);
});

for (const { fall, name, weg } of [
  { fall: "seine offenen Kassen auflistet", name: "zahlt_beim_auflisten", weg: () => KASSEN_AUFLISTEN },
  { fall: "die alte Kasse schließt", name: "zahlt_beim_schliessen", weg: ({ kasse }) => ({ methode: "POST", pfad: `/v1/checkout/sessions/${kasse}/expire` }) },
]) {
  test(`Der Kunde bezahlt genau, während Hermes ${fall}: 409 subscription_exists, und es bleibt bei einem Kauf`, ZEITGRENZE, async (t) => {
    const kunde = await kundeOhneAbo(name);
    const offen = await offeneKasse(kunde);
    const angehalten = weg(offen);
    const bisher = (await nachbau.anfragen(angehalten)).length;
    const bestellung = await nachbau.bestelle({ ...angehalten, ausbleibt: true, wirkt: "beim_zuruecknehmen" });

    const zweiterKlick = oeffnet(kunde, { plan: "business" });
    await nachbau.warteAufAnfragen(t, angehalten, bisher + 1);
    await bezahlt(offen);
    await nachbau.nimmZurueck(bestellung);

    assert.deepEqual(await zweiterKlick, laeuftSchon("aktiv"));
    assert.deepEqual(await kassenVon(name), ["complete"]);
    assert.equal(await anzahlAbos(name), 1);
  });
}

test("Der bezahlte Kauf eines Kunden kommt an, während er die Kasse öffnet und Stripe ihn gerade neu anlegt: 409 subscription_exists statt eines zweiten Abos, und Hermes kennt danach den Kauf", ZEITGRENZE, async (t) => {
  const name = "kauf_kommt_an";
  const kunde = await angemeldeterBesucher(name);
  await nachbau.legeStripeBestandAn(proBestand(name));
  const kundeAnlegen = { methode: "POST", pfad: "/v1/customers" };
  const bisher = (await nachbau.anfragen(kundeAnlegen)).length;
  const bestellung = await nachbau.bestelle({ ...kundeAnlegen, ausbleibt: true, wirkt: "beim_zuruecknehmen" });

  const klick = oeffnet(kunde, { plan: "starter" });
  await nachbau.warteAufAnfragen(t, kundeAnlegen, bisher + 1);
  await sql("UPDATE tenant SET stripe_customer_id = $2 WHERE id = $1", [mandantVon(name), kennungenVon(name).kunde]);
  await nachbau.nimmZurueck(bestellung);

  assert.deepEqual(await klick, laeuftSchon("aktiv"));
  assert.deepEqual(await kassenVon(name), []);
  assert.deepEqual(await aboLautHermes(kunde), { planSlug: "business", zustand: "aktiv" });
});

test("Das gekaufte Abo ist beendet, und der Kunde meldet sich wieder an: der Knopf der alten Kasse antwortet 409 checkout_expired, und der Kunde kann neu kaufen", async () => {
  const kaeufer = await kundeOhneAbo("wieder_da");
  const alte = await offeneKasse(kaeufer);
  const { subscription } = await bezahlt(alte);
  assert.deepEqual(await oeffnet(kaeufer), laeuftSchon("aktiv"), "Hermes kennt das gekaufte Abo");
  const beendet = aboVon("wieder_da", { id: subscription, status: "canceled", ended_at: PERIODE.beginn });
  await nachbau.legeStripeBestandAn({ abos: [beendet] });
  assert.deepEqual(await stelleZu(stripeEreignis("customer.subscription.deleted", beendet)), { status: 200 });
  const kunde = await meldetSichNeuAn("wieder_da");
  assert.equal((await aboLautHermes(kunde)).zustand, "beendet");

  assert.deepEqual(await drueckt(kunde, alte), KASSE_ABGELAUFEN);
  const neue = await offeneKasse(kunde, { kauf: alte.kauf });
  assert.deepEqual(await drueckt(kunde, neue), BEREIT);
});

const UNLESBARE_LISTE = Object.freeze({ status: 200, inhalt: JSON.stringify({ object: "list", data: [{ object: "subscription" }], has_more: false, url: "/v1/subscriptions" }) });

for (const { fall, name, stoerung } of [
  { fall: "nennt die Abos nicht", name: "abos_ausfall", stoerung: FEHLER_VON_STRIPE },
  { fall: "nennt ein Abo, das Hermes nicht lesen kann", name: "abos_unlesbar", stoerung: UNLESBARE_LISTE },
]) {
  test(`Der Kunde hat bezahlt, und Stripe ${fall}: 502 beim Öffnen und am Knopf, statt auf Verdacht ein zweites Mal zu verkaufen`, async () => {
    const kunde = await kundeOhneAbo(name);
    const offen = await offeneKasse(kunde);
    await bezahlt(offen);
    const ausfall = await nachbau.bestelle({ ...ABOS_AUFLISTEN, ...stoerung, anzahl: "alle" });

    const antworten = [await oeffnet(kunde), await drueckt(kunde, offen)];
    await nachbau.nimmZurueck(ausfall);

    assert.deepEqual(antworten, [NICHT_VERFUEGBAR, NICHT_VERFUEGBAR]);
    assert.deepEqual(await kassenVon(name), ["complete"]);
  });
}

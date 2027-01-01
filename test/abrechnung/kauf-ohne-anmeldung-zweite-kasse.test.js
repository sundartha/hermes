import assert from "node:assert/strict";
import { after, test } from "node:test";

import { mailadresseVon, OEFFENTLICHE_ADRESSE } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { PERIODE } from "../gemeinsam/stripe-bestand.js";
import { ABOS_AUFLISTEN, FEHLER_VON_STRIPE, KASSE_OEFFNEN } from "./bezahlseite-ablauf.js";
import { ABGELAUFEN, BEREIT, STRIPE_GESTOERT, kurz, starteKaufOhneAnmeldung } from "./kauf-ohne-anmeldung-ablauf.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });

const { aboWird, angemeldeterBesucher, kasseBeiStripe, kassenZahl, kauft, meldetAn, nachbau, neuerBrowser, zugestimmt } = await starteKaufOhneAnmeldung({ after });

const status = async (kasse) => (await kasseBeiStripe(kasse)).status;
const schliessen = (kasse) => ({ methode: "POST", pfad: `/v1/checkout/sessions/${kasse}/expire` });
const meldeAn = async (browser, name) => browser.setze((await angemeldeterBesucher(name)).cookie);
const schonBezahlt = (kasse) => ({ status: 409, koerper: { error: "already_paid", rueckkehr: `${OEFFENTLICHE_ADRESSE}/api/self-service/billing/return?session_id=${kasse}` } });

for (const { wer, vorher, dazwischen } of [
  { wer: "bleibt Besucher", vorher: () => {}, dazwischen: () => {} },
  { wer: "meldet sich dazwischen an", vorher: () => {}, dazwischen: (browser) => meldeAn(browser, "meldet_sich_an") },
  { wer: "war beim ersten Tarif angemeldet und ist es nicht mehr", vorher: (browser) => meldeAn(browser, "war_angemeldet"), dazwischen: (browser) => browser.verliertAnmeldung() },
]) {
  test(`Jemand öffnet erst Starter, dann Pro, und ${wer}: Nur die Pro-Kasse lässt sich noch bezahlen, und der Knopf gibt sie frei`, async () => {
    const browser = neuerBrowser();
    await vorher(browser);
    const { koerper: starter } = await browser.oeffneKasse("starter");
    await dazwischen(browser);
    const { koerper: pro } = await browser.oeffneKasse("business");

    assert.deepEqual({ starter: await status(starter.kasse), pro: await status(pro.kasse) }, { starter: "expired", pro: "open" });
    assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
    assert.deepEqual({ starter: await zugestimmt(starter.kasse), pro: await zugestimmt(pro.kasse) }, { starter: false, pro: true });
  });
}

test("Stripe kann die erste Kasse nicht schließen: 502, und es entsteht keine zweite daneben", async () => {
  const browser = neuerBrowser();
  const { koerper } = await browser.oeffneKasse("starter");
  const bisher = await kassenZahl();
  await nachbau.bestelle({ ...schliessen(koerper.kasse), ...FEHLER_VON_STRIPE });

  assert.deepEqual(kurz(await browser.oeffne("business")), STRIPE_GESTOERT);
  assert.equal(await kassenZahl(), bisher);
});

async function oeffneInZweiTabsZugleich(t, browser) {
  const bisher = (await nachbau.anfragen(KASSE_OEFFNEN)).length;
  const bestellung = await nachbau.bestelle({ ...KASSE_OEFFNEN, ausbleibt: true, wirkt: "sofort" });
  const langsam = browser.oeffneKasse("starter");
  await nachbau.warteAufAnfragen(t, KASSE_OEFFNEN, bisher + 1);
  const { koerper: verdraengt } = await browser.oeffneKasse("business");
  await nachbau.nimmZurueck(bestellung);
  const { koerper: gemerkt } = await langsam;
  return { verdraengt, gemerkt };
}

for (const { wann, name, vorher } of [
  { wann: "zum ersten Mal", name: "zwei_tabs", vorher: () => {} },
  { wann: "nachdem er schon eine Kasse offen hatte", name: "zwei_tabs_nochmal", vorher: (browser) => browser.oeffneKasse("starter") },
]) {
  test(`Ein Besucher öffnet in zwei Tabs zugleich eine Kasse, ${wann}: Der Knopf gibt nur die frei, mit der er nach dem Bezahlen angemeldet ist, der andere Tab muss neu laden`, ZEITGRENZE, async (t) => {
    const browser = neuerBrowser();
    await vorher(browser);
    const { verdraengt, gemerkt } = await oeffneInZweiTabsZugleich(t, browser);

    assert.deepEqual(kurz(await browser.drueckeKnopf({ kasse: verdraengt.kasse })), ABGELAUFEN);
    assert.deepEqual([await zugestimmt(verdraengt.kasse), await zugestimmt(gemerkt.kasse)], [false, false], "die Zustimmung landet nicht an der Kasse des anderen Tabs");
    assert.deepEqual(kurz(await browser.drueckeKnopf({ kasse: gemerkt.kasse })), BEREIT);
    await nachbau.bezahleKasse({ kasse: gemerkt.kasse, email: mailadresseVon(name) });
    const { return_url: rueckkehr } = await kasseBeiStripe(gemerkt.kasse);
    meldetAn(await browser.folge(rueckkehr.replace("{CHECKOUT_SESSION_ID}", gemerkt.kasse)));
  });
}

test("Der Besucher hat bezahlt, ist aber nicht zurückgekommen, und kauft im selben Browser noch einmal: Knopf und Öffnen antworten 409 already_paid, es gibt keine zweite Kasse, und die genannte Adresse meldet ihn in seinem neuen Konto an", async () => {
  const { browser, kasse } = await kauft("nicht_zurueck");
  const bisher = await kassenZahl();

  assert.deepEqual(kurz(await browser.drueckeKnopf()), schonBezahlt(kasse.id));
  const nochmal = await browser.oeffne("business");
  assert.deepEqual(kurz(nochmal), schonBezahlt(kasse.id));
  assert.equal(await kassenZahl(), bisher);
  const { metadata } = await kasseBeiStripe(kasse.id);
  assert.deepEqual({ ...metadata, ...kasse.metadata }, metadata, "die festgehaltene Zustimmung bleibt");
  meldetAn(await browser.folge(nochmal.koerper.rueckkehr));
});

test("Der Besucher hat bezahlt und ist inzwischen mit einem anderen Konto angemeldet: Knopf und Öffnen führen ihn mit 409 already_paid zu seinem Kauf statt zu einem zweiten", async () => {
  const { browser, kasse } = await kauft("bezahlt_dann_anderes_konto");
  await meldeAn(browser, "anderes_konto");
  const bisher = await kassenZahl();

  assert.deepEqual(kurz(await browser.drueckeKnopf()), schonBezahlt(kasse.id));
  assert.deepEqual(kurz(await browser.oeffne("business")), schonBezahlt(kasse.id));
  assert.equal(await kassenZahl(), bisher);
});

test("Der Besucher hat Pro bezahlt und drückt dann im alten Starter-Tab den Knopf: 409 already_paid mit der Adresse seines Kaufs, statt ihn neu kaufen zu lassen", async () => {
  const browser = neuerBrowser();
  const { koerper: starter } = await browser.oeffneKasse("starter");
  const { koerper: pro } = await browser.oeffneKasse("business");
  assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
  await nachbau.bezahleKasse({ kasse: pro.kasse, email: mailadresseVon("alter_tab") });

  assert.deepEqual(kurz(await browser.drueckeKnopf({ kasse: starter.kasse })), schonBezahlt(pro.kasse));
});

test("Der Besucher bezahlt genau, während Hermes für einen zweiten Tarif die alte Kasse schließt: 409 already_paid, und es bleibt bei einer Kasse", ZEITGRENZE, async (t) => {
  const browser = neuerBrowser();
  const { koerper } = await browser.oeffneKasse("starter");
  const bisher = await kassenZahl();
  const bestellung = await nachbau.bestelle({ ...schliessen(koerper.kasse), ausbleibt: true, wirkt: "beim_zuruecknehmen" });

  const zweiterKlick = browser.oeffne("business");
  await nachbau.warteAufAnfragen(t, schliessen(koerper.kasse));
  await nachbau.bezahleKasse({ kasse: koerper.kasse, email: mailadresseVon("bezahlt_beim_schliessen") });
  await nachbau.nimmZurueck(bestellung);

  assert.deepEqual(kurz(await zweiterKlick), schonBezahlt(koerper.kasse));
  assert.equal(await kassenZahl(), bisher);
});

test("Das Abo aus dem früheren Kauf ist beendet: Der Knopf verlangt mit 409 checkout_expired eine neue Kasse, und die gibt er frei", async () => {
  const { browser, kasse } = await kauft("beendet");
  await aboWird(kasse, { status: "canceled", ended_at: PERIODE.beginn });

  assert.deepEqual(kurz(await browser.drueckeKnopf()), ABGELAUFEN);
  await browser.oeffneKasse("starter");
  assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
});

test("Stripe nennt nach dem Bezahlen die Abos nicht: Öffnen und Knopf antworten 502, statt auf Verdacht ein zweites Mal zu verkaufen", async () => {
  const { browser } = await kauft("abos_ausfall");
  const bisher = await kassenZahl();
  const ausfall = await nachbau.bestelle({ ...ABOS_AUFLISTEN, ...FEHLER_VON_STRIPE, anzahl: "alle" });

  const antworten = [kurz(await browser.oeffne()), kurz(await browser.drueckeKnopf())];
  await nachbau.nimmZurueck(ausfall);

  assert.deepEqual(antworten, [STRIPE_GESTOERT, STRIPE_GESTOERT]);
  assert.equal(await kassenZahl(), bisher);
});

test("Der Besucher hat bezahlt, aber Stripe nennt zu seiner Kasse keinen Kunden: Öffnen und Vorprüfung antworten 502, statt auf Verdacht ein zweites Mal zu verkaufen", async () => {
  const { browser, kasse } = await kauft("kunde_fehlt");
  const bisher = await kassenZahl();
  const ohneKunden = { methode: "GET", pfad: `/v1/checkout/sessions/${kasse.id}`, status: 200, inhalt: JSON.stringify({ ...(await kasseBeiStripe(kasse.id)), customer: null }) };
  const bestellung = await nachbau.bestelle({ ...ohneKunden, anzahl: "alle" });

  const antworten = { vorpruefung: kurz(await browser.pruefeVorab()), oeffnen: kurz(await browser.oeffne("business")) };
  await nachbau.nimmZurueck(bestellung);

  assert.deepEqual({ ...antworten, kassen: await kassenZahl() }, { vorpruefung: STRIPE_GESTOERT, oeffnen: STRIPE_GESTOERT, kassen: bisher });
});

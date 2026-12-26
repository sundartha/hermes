import assert from "node:assert/strict";
import { test } from "node:test";

import { bestehendesKonto, KUNDE } from "../helpers/kauf-ohne-anmeldung-faelle.js";
import { EINRICHTUNG_PREIS, mitHermes, PREIS, VEROEFFENTLICHBARER_SCHLUESSEL } from "../helpers/kauf-ohne-anmeldung.js";
import { NEUE_EMAIL } from "../helpers/kasse-im-browser.js";
import { LAENDER_MIT_EIGENER_NUMMER } from "../helpers/laender-mit-eigener-nummer.js";
import { meldetAn, ZUSTAND } from "../helpers/rueckkehr-nach-kauf.js";

const ZEITGRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_UNGUELTIG = 400;
const HTTP_VERBOTEN = 403;
const HTTP_KONFLIKT = 409;
const HTTP_NICHT_VERFUEGBAR = 503;
const EIN_TAG_S = 86_400;
const ERFUNDEN = { fassung: "0000000000000000" };

const kurz = ({ status, koerper }) => ({ status, koerper });
const BEREIT = { status: HTTP_OK, koerper: { bereit: true } };

const ersteKasse = ({ anbieter }) => anbieter.stripe.sitzungen[0];

const angelegteKassen = ({ anbieter }) =>
  anbieter.aufrufe.filter(({ methode, pfad }) => methode === "POST" && pfad === "/v1/checkout/sessions").map(({ felder }) => felder);

async function nichtsEntstanden(hermes, vorher) {
  assert.deepEqual(await hermes.bestand(), vorher, "vor der Zahlung gibt es weder Konto noch Mandant noch WorkOS-Nutzer");
  assert.deepEqual(hermes.anbieter.stripe.kunden, [], "vor der Zahlung gibt es keinen Stripe-Kunden");
}

for (const [plan, sprache] of [["starter", "de"], ["business", "en"]]) {
  test(`Ein Besucher ohne Konto öffnet ${plan} (${sprache}): Er kann bezahlen, erfährt die Länder mit eigener Landesnummer, und vor der Zahlung entsteht nirgends etwas über ihn`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const vorher = await hermes.bestand();

      const { koerper, setCookie } = await hermes.neuerBrowser().oeffneKasse(plan, { sprache });

      const { zustimmung, nummernlaender, ...rest } = koerper;
      const [kasse] = hermes.anbieter.stripe.sitzungen;
      assert.deepEqual(rest, { kasse: kasse.id, clientSecret: kasse.client_secret, publishableKey: VEROEFFENTLICHBARER_SCHLUESSEL, email: null });
      assert.deepEqual(nummernlaender?.toSorted(), LAENDER_MIT_EIGENER_NUMMER, "er erfährt vor dem Bezahlen genau die Länder, in denen Hermes eine eigene Landesnummer kauft");
      assert.ok(zustimmung.text, "er bekommt den Zustimmungstext");
      const [felder, ...weitere] = angelegteKassen(hermes);
      assert.deepEqual(weitere, [], "genau eine Kasse bei Stripe");
      const namen = [...felder.keys()];
      assert.deepEqual(namen.filter((name) => name.startsWith("customer")), [], "Stripe legt den Kunden erst beim Bezahlen an");
      assert.equal(felder.get("metadata[kauf_ohne_konto]"), "1", "an diesem Merkmal erkennt Hermes später den bezahlten Kauf ohne Konto");
      assert.deepEqual(namen.filter((name) => name.includes("tenant_ref")), [], "es gibt noch keinen Mandanten, den Stripe nennen könnte");
      assert.deepEqual(namen.filter((name) => name.startsWith("metadata[zustimmung")), [], "beim Öffnen hat er noch nicht zugestimmt");
      assert.deepEqual(
        [felder.get("line_items[0][price]"), felder.get("line_items[1][price]"), felder.get("line_items[2][price]")],
        [PREIS[plan], EINRICHTUNG_PREIS, null],
        "dieselben Posten wie für Angemeldete: Tarif und Einrichtung",
      );
      const [, ...schutz] = setCookie.find((zeile) => zeile.startsWith("__Host-kauf=")).split("; ");
      assert.deepEqual(schutz.sort(), ["HttpOnly", `Max-Age=${EIN_TAG_S}`, "Path=/", "SameSite=Lax", "Secure"], "die Kasse ist an diesen Browser gebunden");
      await nichtsEntstanden(hermes, vorher);
    });
  });
}

test("Der Besucher drückt den Knopf mit freier E-Mail: Die Zustimmung steht an seiner Kasse, er darf bezahlen, und nach abgelehnter Karte geht es mit derselben E-Mail sofort noch einmal", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const vorher = await hermes.bestand();
    const browser = hermes.neuerBrowser();
    const { koerper } = await browser.oeffneKasse();

    assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
    const [kasse] = hermes.anbieter.stripe.sitzungen;
    assert.equal(kasse.metadata.zustimmung_wortlaut, koerper.zustimmung.text, "genau der gezeigte Wortlaut");
    assert.ok(Number.isFinite(Date.parse(kasse.metadata.zustimmung_am)), "mit Zeitpunkt");
    await nichtsEntstanden(hermes, vorher);

    assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT, "zweiter Versuch mit derselben E-Mail");
    await nichtsEntstanden(hermes, vorher);
  });
});

for (const [fall, zustimmung, erwartet] of [
  ["ohne Zustimmung,", undefined, { status: HTTP_UNGUELTIG, error: "consent_required" }],
  ["mit einem Wortlaut, den Hermes nicht gezeigt hat,", ERFUNDEN, { status: HTTP_KONFLIKT, error: "consent_outdated" }],
]) {
  test(`Drückt der Besucher den Knopf ${fall} gibt Hermes den Kauf nicht frei`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const browser = hermes.neuerBrowser();
      await browser.oeffneKasse();

      const { status, koerper } = await browser.drueckeKnopf({ zustimmung });
      assert.deepEqual({ status, error: koerper.error }, erwartet);
      assert.equal(koerper.bereit, undefined);
      assert.equal(ersteKasse(hermes).metadata.zustimmung_am, undefined, "an der Kasse steht keine Zustimmung");
    });
  });
}

test("Ohne WorkOS-Schlüssel könnte nach der Zahlung kein Konto entstehen: Besucher bekommen 503 ohne Kasse bei Stripe, Angemeldete kaufen weiter", ZEITGRENZE, async (t) => {
  await mitHermes(
    t,
    async (hermes) => {
      const besucher = await hermes.neuerBrowser().oeffne();
      assert.equal(besucher.status, HTTP_NICHT_VERFUEGBAR, besucher.roh);
      assert.deepEqual(hermes.anbieter.aufrufe.filter(({ pfad }) => pfad.startsWith("/v1/checkout")), [], "Stripe wird nicht gefragt");

      const { nutzer } = await bestehendesKonto(hermes);
      const kunde = hermes.neuerBrowser();
      kunde.setze(await hermes.anmelden(nutzer));
      await kunde.oeffneKasse();
      assert.deepEqual(kurz(await kunde.drueckeKnopf({ email: undefined })), BEREIT);
    },
    { workosSchluessel: "" },
  );
});

test("Preis, Betrag und Merkmale aus der Anfrage haben keine Wirkung: Der Besucher bezahlt den Tarif, den der Server kennt", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const untergeschoben = { price: "price_geschenkt", priceId: "price_geschenkt", amount: 1, betrag: 1, customer: "cus_geschenkt", metadata: { geschenkt: "1" } };
    const browser = hermes.neuerBrowser();
    await browser.oeffneKasse("starter", untergeschoben);
    assert.deepEqual(kurz(await browser.drueckeKnopf(untergeschoben)), BEREIT);

    const [felder] = angelegteKassen(hermes);
    assert.equal(felder.get("line_items[0][price]"), PREIS.starter);
    const { aufrufe } = hermes.anbieter;
    assert.deepEqual(aufrufe.filter(({ felder: gesendet }) => String(gesendet).includes("geschenkt")), [], "nichts davon kommt bei Stripe an");
  });
});

test("Ein angemeldeter Kunde kauft weiter mit seinem eigenen Stripe-Kunden, und seine Kasse gilt nicht als Kauf ohne Konto", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { nutzer } = await bestehendesKonto(hermes, { stripeKunde: KUNDE });
    const kunde = hermes.neuerBrowser();
    kunde.setze(await hermes.anmelden(nutzer));

    const { koerper } = await kunde.oeffneKasse();

    assert.equal(koerper.email, nutzer.email);
    const [felder] = angelegteKassen(hermes);
    assert.equal(felder.get("customer"), KUNDE);
    assert.equal(felder.get("metadata[kauf_ohne_konto]"), null);
    assert.deepEqual(kurz(await kunde.drueckeKnopf({ email: undefined })), BEREIT, "er gibt keine E-Mail ein");
  });
});

test("Ist das Konto eines Angemeldeten geschlossen, bekommt er 403 und wird nicht wie ein neuer Besucher behandelt", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { nutzer, mandant } = await bestehendesKonto(hermes);
    const kunde = hermes.neuerBrowser();
    kunde.setze(await hermes.anmelden(nutzer));
    await hermes.db.query("UPDATE tenant SET status = 'closed' WHERE id = $1", [mandant]);

    assert.equal((await kunde.oeffne()).status, HTTP_VERBOTEN);
    assert.equal((await kunde.drueckeKnopf({ zustimmung: ERFUNDEN })).status, HTTP_VERBOTEN);
    assert.deepEqual(hermes.anbieter.stripe.sitzungen, []);
  });
});

test("Wer nur noch ein ungültiges Sitzungs-Cookie im Browser hat, kauft wie ein Besucher ohne Konto", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { nutzer } = await bestehendesKonto(hermes);
    const browser = hermes.neuerBrowser();
    const sitzung = await hermes.anmelden(nutzer);
    await hermes.abmelden([sitzung]);
    browser.setze(sitzung);

    const { koerper } = await browser.oeffneKasse();
    assert.equal(koerper.email, null);
    assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
  });
});

for (const [plan, sprache] of [["starter", "de"], ["business", "en"]]) {
  test(`Der ganze Kauf ohne Anmeldung (${plan}, ${sprache}): öffnen, zustimmen, bezahlen, zurückkommen. Danach ist der Käufer angemeldet und hat Konto, Abo und Nummer`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const browser = hermes.neuerBrowser();
      await browser.oeffneKasse(plan, { sprache });
      assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
      const { stripe } = hermes.anbieter;
      const [kasse] = stripe.sitzungen;
      stripe.kassen.bezahlen(kasse, { email: NEUE_EMAIL });

      const sitzung = meldetAn(await browser.folge(kasse.return_url.replace("{CHECKOUT_SESSION_ID}", kasse.id)));

      const zustand = await hermes.hole(ZUSTAND, sitzung);
      assert.equal(zustand.status, HTTP_OK, zustand.body);
      const { accountEmail, subscription } = JSON.parse(zustand.body);
      assert.deepEqual({ accountEmail, tarif: subscription.planSlug, zustand: subscription.zustand }, { accountEmail: NEUE_EMAIL, tarif: plan, zustand: "aktiv" });
      const { mandanten, willkommensmails } = await hermes.bestand();
      assert.deepEqual([...new Set(hermes.bestellt)], [mandanten[0].id], "die Nummer ist für sein Konto bestellt");
      assert.deepEqual(willkommensmails.map((mail) => mail.sprache), [sprache], "die Willkommensmail kommt in der Sprache des Kaufs");

      browser.setze(sitzung);
      const nochmal = await browser.oeffne(plan);
      assert.equal(nochmal.status, HTTP_KONFLIKT, "ein zweites Abo verkauft Hermes ihm nicht");
      assert.equal(stripe.sitzungen.length, 1);
    });
  });
}

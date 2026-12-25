import assert from "node:assert/strict";
import { test } from "node:test";

import { bestehendesKonto, KUNDE } from "../helpers/kauf-ohne-anmeldung-faelle.js";
import { mitHermes } from "../helpers/kauf-ohne-anmeldung.js";
import { ABOS_LESEN, HTTP_STOERUNG, KASSE_ANLEGEN, KASSE_SCHLIESSEN, kaufGemeldet } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { NEUE_EMAIL } from "../helpers/kasse-im-browser.js";
import { meldetAn } from "../helpers/rueckkehr-nach-kauf.js";

const ZEITGRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_KONFLIKT = 409;

const kurz = ({ status, koerper }) => ({ status, koerper });
const BEREIT = { status: HTTP_OK, koerper: { bereit: true } };
const ABGELAUFEN = { status: HTTP_KONFLIKT, koerper: { error: "checkout_expired" } };
const STRIPE_GESTOERT = { status: 502, koerper: { error: "billing_unavailable" } };
const gestoert = () => ({ status: HTTP_STOERUNG, koerper: { error: { message: "Stripe gestört" } } });

const kassenVon = ({ anbieter }) => anbieter.stripe.sitzungen;

async function meldeAn(hermes, browser, angaben) {
  const { nutzer } = await bestehendesKonto(hermes, angaben);
  browser.setze(await hermes.anmelden(nutzer));
}

const DAZWISCHEN = [
  ["bleibt Besucher", async () => {}, async () => {}],
  ["meldet sich dazwischen an", async () => {}, (hermes, browser) => meldeAn(hermes, browser)],
  ["war beim ersten Tarif angemeldet und ist es nicht mehr", (hermes, browser) => meldeAn(hermes, browser), async (_hermes, browser) => browser.verliertAnmeldung()],
];

for (const [wer, vorher, dazwischen] of DAZWISCHEN) {
  test(`Jemand öffnet erst Starter, dann Pro, und ${wer}: Starter lässt sich nicht mehr bezahlen, bevor es Pro gibt, nur Pro wird freigegeben`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const browser = hermes.neuerBrowser();
      await vorher(hermes, browser);
      await browser.oeffneKasse("starter");
      await dazwischen(hermes, browser);
      await browser.oeffneKasse("business");

      const [starter, pro, ...weitere] = kassenVon(hermes);
      assert.deepEqual([starter.status, pro.status, weitere.length], ["expired", "open", 0], "nur die Pro-Kasse ist noch offen");
      const { aufrufe } = hermes.anbieter;
      const schreibend = aufrufe.filter(({ methode, pfad }) => methode === "POST" && pfad.startsWith("/v1/checkout/sessions")).map(({ pfad }) => pfad);
      assert.deepEqual(schreibend, ["/v1/checkout/sessions", `/v1/checkout/sessions/${starter.id}/expire`, "/v1/checkout/sessions"], "zu keinem Zeitpunkt sind beide bezahlbar");
      assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
      assert.ok(pro.metadata.zustimmung_am, "die Zustimmung steht an der Pro-Kasse");
    });
  });
}

test("Lässt sich die erste Kasse nicht ungültig machen, weil Stripe gestört ist, entsteht keine zweite daneben", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const browser = hermes.neuerBrowser();
    await browser.oeffneKasse("starter");
    hermes.anbieter.stoere(({ vorgang }) => (vorgang === KASSE_SCHLIESSEN ? gestoert() : null));

    assert.deepEqual(kurz(await browser.oeffne("business")), STRIPE_GESTOERT);
    assert.equal(kassenVon(hermes).length, 1);
  });
});

const zugestimmt = (hermes) => kassenVon(hermes).filter(({ metadata }) => metadata.zustimmung_am).map(({ id }) => id);
const kasseMitKennung = (hermes, kennung) => kassenVon(hermes).find(({ id }) => id === kennung);

function bezahle({ anbieter }, kasse) {
  const { kassen } = anbieter.stripe;
  kassen.bezahlen(kasse, { email: NEUE_EMAIL });
}

async function oeffneInZweiTabsZugleich(hermes, browser) {
  const halt = hermes.anbieter.anhalten(KASSE_ANLEGEN, { nachAusfuehrung: true });
  const langsam = browser.oeffneKasse("starter");
  await halt.angekommen;
  const schnell = await browser.oeffneKasse("business");
  halt.weiter();
  return { verdraengt: schnell.koerper, gemerkt: (await langsam).koerper };
}

for (const [wann, vorher] of [
  ["zum ersten Mal", async () => {}],
  ["nachdem er schon eine Kasse offen hatte", (browser) => browser.oeffneKasse("starter")],
]) {
  test(`Ein Besucher öffnet in zwei Tabs zugleich eine Kasse, ${wann}: Freigegeben wird nur die, mit der er nach dem Bezahlen angemeldet ist, der andere Tab muss neu laden`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const browser = hermes.neuerBrowser();
      await vorher(browser);
      const { verdraengt, gemerkt } = await oeffneInZweiTabsZugleich(hermes, browser);

      assert.deepEqual(kurz(await browser.drueckeKnopf({ kasse: verdraengt.kasse })), ABGELAUFEN, "diese Kasse kennt der Browser nicht mehr");
      assert.deepEqual(zugestimmt(hermes), [], "seine Zustimmung landet nicht an der Kasse des anderen Tabs");

      assert.deepEqual(kurz(await browser.drueckeKnopf({ kasse: gemerkt.kasse })), BEREIT);
      assert.deepEqual(zugestimmt(hermes), [gemerkt.kasse], "die Zustimmung steht an der Kasse, die er vor sich hat");
      const kasse = kasseMitKennung(hermes, gemerkt.kasse);
      bezahle(hermes, kasse);
      meldetAn(await browser.folge(kasse.return_url.replace("{CHECKOUT_SESSION_ID}", kasse.id)));
    });
  });
}

const KAEUFER = [
  ["ein Besucher", async () => {}],
  ["ein angemeldeter Kunde", (hermes, browser) => meldeAn(hermes, browser, { stripeKunde: KUNDE })],
];

for (const [wer, vorbereiten] of KAEUFER) {
  test(`Hat ${wer} nach Starter in einem zweiten Tab Pro geöffnet, gibt der alte Starter-Tab nicht unbemerkt Pro frei`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const browser = hermes.neuerBrowser();
      await vorbereiten(hermes, browser);
      const starter = await browser.oeffneKasse("starter");
      const pro = await browser.oeffneKasse("business");

      assert.deepEqual(kurz(await browser.drueckeKnopf({ kasse: starter.koerper.kasse })), ABGELAUFEN);
      assert.deepEqual(zugestimmt(hermes), []);
      assert.deepEqual(kurz(await browser.drueckeKnopf({ kasse: pro.koerper.kasse })), BEREIT);
    });
  });

  test(`Nennt der Knopf nicht die Kasse, die ${wer} in diesem Browser geöffnet hat, gibt Hermes nichts frei`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const fremd = await hermes.neuerBrowser().oeffneKasse();
      const browser = hermes.neuerBrowser();
      await vorbereiten(hermes, browser);
      await browser.oeffneKasse();
      const vorher = structuredClone(kassenVon(hermes));

      for (const kasse of [undefined, null, "", 42, fremd.koerper.kasse]) {
        assert.deepEqual(kurz(await browser.drueckeKnopf({ kasse })), ABGELAUFEN, `genannte Kasse: ${kasse}`);
      }
      assert.deepEqual(kassenVon(hermes), vorher, "an keiner Kasse ändert sich etwas");
    });
  });
}

async function bezahlt(hermes, { aboStatus } = {}) {
  const browser = hermes.neuerBrowser();
  await browser.oeffneKasse("starter");
  assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
  const { kassen } = hermes.anbieter.stripe;
  const kauf = kassen.bezahlen(kassenVon(hermes)[0], { email: NEUE_EMAIL, aboStatus });
  return { browser, kauf };
}

function verweistAufRueckkehr({ status, koerper, roh }, kasse) {
  assert.deepEqual({ status, error: koerper.error }, { status: HTTP_KONFLIKT, error: "already_paid" }, roh);
  assert.ok(koerper.rueckkehr, "die Antwort nennt die Rückkehr-Adresse");
  const { searchParams } = new URL(koerper.rueckkehr, "https://hermes.ohne-anmeldung.test");
  assert.equal(searchParams.get("session_id"), kasse.id);
  return koerper.rueckkehr;
}

const NACH_DER_ZAHLUNG = [
  ["bevor Stripe den Kauf gemeldet hat", {}, async () => {}],
  ["während die Zahlung noch läuft", { aboStatus: "past_due" }, async () => {}],
  ["nachdem Stripe den Kauf gemeldet hat", {}, (hermes, { kauf }) => hermes.stripeMeldet(kaufGemeldet(kauf))],
  ["und ist inzwischen mit einem anderen Konto angemeldet", {}, (hermes, { browser }) => meldeAn(hermes, browser)],
];

for (const [wann, angaben, danach] of NACH_DER_ZAHLUNG) {
  test(`Der Besucher hat bezahlt, ist aber nicht zurückgekommen, und kauft im selben Browser noch einmal, ${wann}: Beide Wege führen ihn zu seinem Kauf statt zu einem zweiten`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const { browser, kauf } = await bezahlt(hermes, angaben);
      await danach(hermes, { browser, kauf });
      const zustimmung = { ...kauf.sitzung.metadata };

      verweistAufRueckkehr(await browser.drueckeKnopf(), kauf.sitzung);
      verweistAufRueckkehr(await browser.oeffne("business"), kauf.sitzung);
      assert.equal(kassenVon(hermes).length, 1, "keine zweite Kasse");
      assert.equal(kauf.sitzung.metadata.zustimmung_am, zustimmung.zustimmung_am, "die festgehaltene Zustimmung bleibt");
    });
  });
}

async function zahltProUndDruecktImStarterTab(hermes, browser) {
  const starter = await browser.oeffneKasse("starter");
  await browser.oeffneKasse("business");
  assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
  const pro = kassenVon(hermes)[1];
  bezahle(hermes, pro);
  return { pro, antwort: await browser.drueckeKnopf({ kasse: starter.koerper.kasse }) };
}

test("Der Besucher hat Pro bezahlt und drückt dann im alten Starter-Tab den Knopf: Hermes führt ihn zu seinem Kauf, statt ihn neu kaufen zu lassen", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { pro, antwort } = await zahltProUndDruecktImStarterTab(hermes, hermes.neuerBrowser());

    verweistAufRueckkehr(antwort, pro);
  });
});

test("Ein angemeldeter Kunde hat Pro bezahlt und drückt dann im alten Starter-Tab den Knopf: Hermes sagt ihm, dass sein Abo läuft", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const browser = hermes.neuerBrowser();
    await meldeAn(hermes, browser, { stripeKunde: KUNDE });
    const { antwort } = await zahltProUndDruecktImStarterTab(hermes, browser);

    assert.deepEqual(kurz(antwort), { status: HTTP_KONFLIKT, koerper: { error: "subscription_exists", zustand: "aktiv" } });
  });
});

test("Die genannte Rückkehr-Adresse meldet den Käufer in seinem neuen Konto an", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { browser, kauf } = await bezahlt(hermes);
    const adresse = verweistAufRueckkehr(await browser.oeffne(), kauf.sitzung);

    meldetAn(await browser.folge(adresse));
  });
});

test("Bezahlt der Besucher genau in dem Moment, in dem er einen zweiten Tarif öffnet, führt Hermes ihn zu seinem Kauf", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const browser = hermes.neuerBrowser();
    await browser.oeffneKasse("starter");
    const [kasse] = kassenVon(hermes);
    const { kassen } = hermes.anbieter.stripe;
    hermes.anbieter.stoere(({ vorgang }) => {
      if (vorgang === KASSE_SCHLIESSEN && kasse.status === "open") kassen.bezahlen(kasse, { email: NEUE_EMAIL });
      return null;
    });

    verweistAufRueckkehr(await browser.oeffne("business"), kasse);
    assert.equal(kassenVon(hermes).length, 1, "keine zweite Kasse neben der bezahlten");
  });
});

test("Ist das Abo aus dem früheren Kauf beendet, sperrt die alte Kasse nicht mehr: Der Knopf verlangt eine neue, und die lässt sich bezahlen", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { browser } = await bezahlt(hermes, { aboStatus: "canceled" });

    assert.deepEqual(kurz(await browser.drueckeKnopf()), ABGELAUFEN);
    await browser.oeffneKasse("starter");
    assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
  });
});

test("Zeigt Stripe nicht, ob das bezahlte Abo läuft, verkauft Hermes nicht auf Verdacht ein zweites", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { browser } = await bezahlt(hermes);
    hermes.anbieter.stoere(({ vorgang }) => (vorgang === ABOS_LESEN ? gestoert() : null));

    assert.deepEqual(kurz(await browser.oeffne()), STRIPE_GESTOERT);
    assert.deepEqual(kurz(await browser.drueckeKnopf()), STRIPE_GESTOERT);
    assert.equal(kassenVon(hermes).length, 1);
  });
});

for (const [fall, angaben] of [["noch ohne Stripe-Kunden", {}], ["mit eigenem Stripe-Kunden", { stripeKunde: KUNDE }]]) {
  test(`Meldet sich der Besucher nach dem Öffnen mit einem Konto an, ${fall}, gibt Hermes die Kasse ohne Kunden nicht frei, sonst hinge das Abo nicht an seinem Konto`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const browser = hermes.neuerBrowser();
      await browser.oeffneKasse();
      const vorher = structuredClone(kassenVon(hermes));
      await meldeAn(hermes, browser, angaben);

      assert.deepEqual(kurz(await browser.drueckeKnopf()), ABGELAUFEN);
      assert.deepEqual(kassenVon(hermes), vorher, "an der Kasse ändert sich nichts");
    });
  });
}

test("Läuft die Anmeldung eines Kunden nach dem Öffnen ab, gibt Hermes seine Kasse nicht als Kauf ohne Konto frei", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const browser = hermes.neuerBrowser();
    await meldeAn(hermes, browser, { stripeKunde: KUNDE });
    await browser.oeffneKasse();
    const vorher = structuredClone(kassenVon(hermes));
    assert.equal(vorher[0].customer, KUNDE, "Testaufbau: die Kasse gehört dem Kunden");
    browser.verliertAnmeldung();

    assert.deepEqual(kurz(await browser.drueckeKnopf()), ABGELAUFEN);
    assert.deepEqual(kassenVon(hermes), vorher, "an der Kasse ändert sich nichts");
  });
});

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { BUY_WITH_APPLE_PAY, applePayIsShown, nextTabStop } from "./apple-pay-im-browser.js";
import { DESKTOP, EMAIL, ENDED_SUBSCRIPTION, NAME, SKIP, VOUCHER, buy, checkoutReady, clickOnControl, confirmedPurchases, field, fill, paymentPage, shownOrder, visibleControl } from "./bezahlseite.js";
import { LONGER_THAN_THE_WAY_BACK_MS, SMALL_DESKTOP, WIDEST_STACKED, assertCentredBeside, assertHidesNothing, assertNeverLeftLogo, flightSoFar, ofWing, orderingWithWing, untilAt, untilInLogo } from "./fluegel-beim-bezahlen.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";
import { SAFARI_GIVES_CLICKED_BUTTONS_NO_FOCUS } from "./startseite-im-browser.js";
import { applePayAtStripe } from "./stripe-attrappe.js";
import { FIELDS, LANGUAGES, REFUSED_FIELDS, clickInto, enterIsRefused, focusOn, leaveForm, nameOfSize, tabTo } from "./telefonat-im-browser.js";

const LARGE_DESKTOP = Object.freeze({ width: 1920, height: 1080 });
const COMMON_PHONE = Object.freeze({ width: 390, height: 844 });
const FEWEST_PLACES_IN_FLIGHT = 3;
const NOT_YET_BACK_MS = 1000;
const REST_OF_THE_WAY_BACK_MS = 4000;

const inItsOwnBox = (control) => ({ control, box: control });
const BOXES = Object.freeze({
  name: inItsOwnBox(FIELDS.name),
  email: inItsOwnBox(FIELDS.email),
  payment: { control: FIELDS.payment, box: `${FIELDS.payment}.parentElement` },
  voucher: inItsOwnBox(field("voucher")),
  consent: inItsOwnBox(FIELDS.consent),
  buy: inItsOwnBox(FIELDS.buy),
});

const visit = paymentPage();
const ordering = orderingWithWing(visit);

async function throughTheForm(tab, use) {
  for (const which of Object.keys(FIELDS)) {
    await use(tab, which);
    await untilAt(tab, which, FIELDS[which]);
    await assertHidesNothing(tab, which);
  }
}

describe("/app/bezahlen: Beim Buchen fliegt der Flügel aus dem Logo mit", { skip: SKIP }, () => {
  for (const size of [DESKTOP, SMALL_DESKTOP, LARGE_DESKTOP]) {
    for (const [lang, browserLanguage] of Object.entries(LANGUAGES)) {
      test(`${nameOfSize(size)} (${lang}), mit der Tastatur: Er landet nacheinander an jedem Feld, am Zahlungsfeld und am Kaufknopf und verdeckt dort nichts`, async () => {
        await ordering({ size, browserLanguage }, async ({ tab }) => {
          await throughTheForm(tab, tabTo);
          const places = await flightSoFar(tab);
          const takeOff = places.findIndex(({ inLogo }) => !inLogo);
          assert.ok(places.slice(takeOff).every(({ inLogo }) => !inLogo), "Zwischen zwei Feldern kehrt er ins Logo zurück");
        });
      });
    }
  }

  test("Mit der Maus, auch wenn der Kaufknopf dabei wie in Safari keinen Fokus bekommt: Er landet an denselben Stellen", async () => {
    await ordering({ beforeScripts: [SAFARI_GIVES_CLICKED_BUTTONS_NO_FOCUS] }, async ({ tab }) => {
      await tab.evaluate(`Object.assign(${FIELDS.name}, { value: ${JSON.stringify(NAME)} }), Object.assign(${FIELDS.email}, { value: ${JSON.stringify(EMAIL)} }), true`);
      await throughTheForm(tab, clickInto);
      await flightSoFar(tab);
    });
  });

  test("Er springt nicht, sondern fliegt sichtbar vom Logo zum Feld", async () => {
    await ordering({}, async ({ tab }) => {
      await focusOn(tab, "name");
      await untilAt(tab, "name", FIELDS.name);
      const places = await flightSoFar(tab);
      const end = places.at(-1);
      const FAR_FROM_BOTH_PX = 20;
      const isFar = (one, other) => Math.hypot(one.left - other.left, one.top - other.top) > FAR_FROM_BOTH_PX;
      const between = places.filter((place) => isFar(place, places[0]) && isFar(place, end));
      assert.ok(between.length >= FEWEST_PLACES_IN_FLIGHT, `Unterwegs war er nur an ${between.length} Stellen zu sehen`);
    });
  });

  test("Fehlen Name, E-Mail und Haken beim Absenden, landet er am ersten Feld und verdeckt keine der Meldungen", async () => {
    for (const size of [DESKTOP, SMALL_DESKTOP]) {
      await ordering({ size }, async ({ tab }) => {
        await buy(tab);
        await untilAt(tab, "name", FIELDS.name);
        for (const which of ["name", "email", "payment", "consent"]) {
          await focusOn(tab, which);
          await untilAt(tab, which, FIELDS[which]);
          await assertHidesNothing(tab, `${which} mit Fehlermeldungen, ${nameOfSize(size)}`);
        }
      });
    }
  });

  for (const refused of REFUSED_FIELDS) {
    test(`Drückt der Kunde ${refused.what} Enter, bleibt er an diesem Feld und fliegt nicht zum Kaufknopf`, { timeout: ZEITGRENZE_MS }, async () => {
      await ordering({ testuhr: true }, async ({ tab }) => {
        const { which } = refused;
        await enterIsRefused(tab, refused, () => untilAt(tab, which, FIELDS[which]));
        await uhrVorstellen(tab, LONGER_THAN_THE_WAY_BACK_MS);
        await untilAt(tab, `${which}, nach Enter`, FIELDS[which]);
        await flightSoFar(tab);
      });
    });
  }

  for (const which of ["name", "payment"]) {
    test(`Etwa zwei Sekunden nach dem Verlassen des Formulars (${which}) fliegt er ins Logo zurück`, { timeout: ZEITGRENZE_MS }, async () => {
      await ordering({ testuhr: true }, async ({ tab }) => {
        await clickInto(tab, which);
        await untilAt(tab, which, FIELDS[which]);
        await leaveForm(tab);
        await uhrVorstellen(tab, NOT_YET_BACK_MS);
        await tab.settle();
        assert.equal(await tab.evaluate(ofWing(`isAt(${FIELDS[which]})`)), true, "Eine Sekunde nach dem Verlassen ist er nicht mehr am Feld");
        await uhrVorstellen(tab, REST_OF_THE_WAY_BACK_MS);
        await tab.settle();
        assert.equal(await tab.evaluate(ofWing("onlyWingInLogo()")), true, "Fünf Sekunden nach dem Verlassen ist er nicht im Logo");
        await flightSoFar(tab);
      });
    });
  }

  test("Geht der Kunde mit der Tabulatortaste vom Kaufknopf weiter zu Apple Pay, fliegt er nicht dorthin, sondern ins Logo zurück", { timeout: ZEITGRENZE_MS }, async () => {
    await ordering({ testuhr: true }, async ({ tab }) => {
      await applePayAtStripe(tab, { available: true });
      await applePayIsShown(tab);
      await focusOn(tab, "buy");
      await untilAt(tab, "buy", FIELDS.buy);
      assert.equal(await nextTabStop(tab), BUY_WITH_APPLE_PAY.de, "Halt nach dem Kaufknopf");
      await uhrVorstellen(tab, LONGER_THAN_THE_WAY_BACK_MS);
      await untilInLogo(tab);
    });
  });

  test("Im Logo bleibt der Flügel Teil des Verweises zur Startseite", async () => {
    await ordering({}, async ({ tab }) => {
      const leadsHome = `(({ left, top }) => logo().contains(document.elementFromPoint(left, top)))(middleOf(wings()[0].getBoundingClientRect()))`;
      assert.equal(await tab.evaluate(ofWing(leadsHome)), true, "Ein Klick auf den Flügel im Logo führt nicht zur Startseite");
    });
  });
});

describe("/app/bezahlen: Der Flügel sitzt sauber neben dem Kasten, den der Kunde gerade benutzt", { skip: SKIP }, () => {
  for (const size of [SMALL_DESKTOP, DESKTOP, LARGE_DESKTOP]) {
    test(`${nameOfSize(size)}: An jedem Feld, auch am Gutscheincode, sitzt er mit Abstand daneben und auf halber Höhe des Kastens`, async () => {
      await ordering({ size }, async ({ tab }) => {
        await clickOnControl(tab, VOUCHER.de.open);
        for (const [what, { control, box }] of Object.entries(BOXES)) {
          await tab.evaluate(`${control}.focus()`);
          await untilAt(tab, what, control);
          await assertCentredBeside(tab, what, box);
          await assertHidesNothing(tab, what);
        }
      });
    });
  }

  for (const size of [COMMON_PHONE, DESKTOP]) {
    test(`${nameOfSize(size)}: Das Kästchen der Zustimmung steht auf halber Höhe seines Textes`, async () => {
      await visit({ size }, async ({ tab }) => {
        await shownOrder(tab);
        const offMiddle = await tab.evaluate(`(() => {
          const middle = (element) => { const { top, bottom } = element.getBoundingClientRect(); return (top + bottom) / 2; };
          const box = ${FIELDS.consent};
          return Math.abs(middle(box) - middle(box.labels[0].querySelector("span")));
        })()`);
        assert.ok(offMiddle <= 1, `Das Kästchen ist ${offMiddle} px von der Mitte des Textes entfernt, erwartet höchstens 1 px`);
      });
    });
  }

  test("Ist der Kunde schon angemeldet, verdeckt er an „Anderes Konto“ die E-Mail-Adresse daneben nicht", async () => {
    await ordering({ subscription: ENDED_SUBSCRIPTION, checkout: checkoutReady(EMAIL) }, async ({ tab }) => {
      const otherAccount = visibleControl(/^Anderes Konto$/);
      await tab.evaluate(`${otherAccount}.focus()`);
      await untilAt(tab, "Anderes Konto", otherAccount);
      await assertHidesNothing(tab, "Anderes Konto");
    });
  });
});

describe("/app/bezahlen: Bis 1000 px Breite und bei abgeschalteten Bewegungen bleibt der Flügel im Logo", { skip: SKIP }, () => {
  for (const { what, given } of [
    { what: nameOfSize(WIDEST_STACKED), given: { size: WIDEST_STACKED } },
    { what: nameOfSize(COMMON_PHONE), given: { size: COMMON_PHONE } },
    { what: "Bewegungen abgeschaltet", given: { reducedMotion: true } },
  ]) {
    test(`${what}: Beim Buchen verlässt er das Logo nicht`, async () => {
      await ordering(given, async ({ tab }) => {
        for (const which of Object.keys(FIELDS)) {
          await focusOn(tab, which);
          await tab.settle();
        }
        await assertNeverLeftLogo(tab);
      });
    });
  }
});

describe("/app/bezahlen: Fällt der Flügel aus, geht das Bezahlen trotzdem", { skip: SKIP }, () => {
  const REMOVE_WING = `window.__fluegelEntfernt = 0;
  new MutationObserver(() => {
    for (const image of document.querySelectorAll('main img[src*="fluegel"]')) {
      image.remove();
      window.__fluegelEntfernt += 1;
    }
  }).observe(document, { childList: true, subtree: true });`;

  test("Sein Bild fehlt: Der Kauf wird bei Stripe bestätigt", async () => {
    await visit({ beforeScripts: [REMOVE_WING] }, async ({ tab }) => {
      await shownOrder(tab);
      assert.ok((await tab.evaluate("window.__fluegelEntfernt")) > 0, "Der Flügel war gar nicht auf der Seite, der Test misst nichts");
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      await buy(tab);
      assert.equal((await confirmedPurchases(tab)).length, 1);
    });
  });
});

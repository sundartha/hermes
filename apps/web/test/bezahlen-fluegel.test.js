import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DESKTOP, EMAIL, ENDED_SUBSCRIPTION, NAME, SKIP, VOUCHER, buy, checkoutReady, clickOnControl, confirmedPurchases, field, fill, paymentPage, shownOrder, visibleControl } from "./bezahlseite.js";
import { SMALL_DESKTOP, assertCentredBeside, assertHidesNothing, assertNeverLeftLogo, ofWing, orderingWithWing, untilAt } from "./fluegel-beim-bezahlen.js";
import { FIELDS, focusOn, nameOfSize } from "./telefonat-im-browser.js";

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

describe("/app/bezahlen: Beim Buchen fliegt der Flügel aus dem Logo mit", { skip: SKIP }, () => {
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

  test("Im Logo bleibt der Flügel Teil des Verweises zur Startseite", async () => {
    await ordering({}, async ({ tab }) => {
      const leadsHome = `(({ left, top }) => logo().contains(document.elementFromPoint(left, top)))(middleOf(wings()[0].getBoundingClientRect()))`;
      assert.equal(await tab.evaluate(ofWing(leadsHome)), true, "Ein Klick auf den Flügel im Logo führt nicht zur Startseite");
    });
  });
});

describe("/app/bezahlen: Der Flügel sitzt sauber neben dem Kasten, den der Kunde gerade benutzt", { skip: SKIP }, () => {
  test(`${nameOfSize(SMALL_DESKTOP)}: An jedem Feld, auch am Gutscheincode, sitzt er mit Abstand daneben und auf halber Höhe des Kastens`, async () => {
    await ordering({ size: SMALL_DESKTOP }, async ({ tab }) => {
      await clickOnControl(tab, VOUCHER.de.open);
      for (const [what, { control, box }] of Object.entries(BOXES)) {
        await tab.evaluate(`${control}.focus()`);
        await untilAt(tab, what, control);
        await assertCentredBeside(tab, what, box);
        await assertHidesNothing(tab, what);
      }
    });
  });

  test("Ist der Kunde schon angemeldet, verdeckt er an „Anderes Konto“ die E-Mail-Adresse daneben nicht", async () => {
    await ordering({ subscription: ENDED_SUBSCRIPTION, checkout: checkoutReady(EMAIL) }, async ({ tab }) => {
      const otherAccount = visibleControl(/^Anderes Konto$/);
      await tab.evaluate(`${otherAccount}.focus()`);
      await untilAt(tab, "Anderes Konto", otherAccount);
      await assertHidesNothing(tab, "Anderes Konto");
    });
  });
});

describe("/app/bezahlen: Bei abgeschalteten Bewegungen bleibt der Flügel im Logo", { skip: SKIP }, () => {
  test("Bewegungen abgeschaltet: Beim Buchen verlässt er das Logo nicht", async () => {
    await ordering({ reducedMotion: true }, async ({ tab }) => {
      for (const which of Object.keys(FIELDS)) {
        await focusOn(tab, which);
        await tab.settle();
      }
      await assertNeverLeftLogo(tab);
    });
  });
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

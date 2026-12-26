import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { EMAIL, HTTP, NAME, PAID_INVOICES, SHOWN, SKIP, WITHOUT_SUBSCRIPTION, checkoutReady, json, paymentPage, runningSubscription, shownManagement, shownMessage, visibleControl } from "./bezahlseite.js";
import { SAFARI_GIVES_CLICKED_BUTTONS_NO_FOCUS } from "./startseite-im-browser.js";
import { failPaymentField } from "./stripe-attrappe.js";
import { CALL, FIELDS, LANGUAGES, REFUSED_FIELDS, SIGN, assertWholeCall, clickInto, enterIsRefused, focusOn, inCall, leaveForm, nameOfSize, orderingOn, shownInOrder, shownNow, tabTo, throughTheCall, untilShows } from "./telefonat-im-browser.js";

const WIDEST_STACKED = Object.freeze({ width: 1000, height: 800 });
const COMMON_PHONE = Object.freeze({ width: 390, height: 844 });
const NOTHING = "nichts";
const LONGER_THAN_ONE_SENTENCE_MS = 4000;
const EARLIEST_WAY_BACK_MS = 1000;
const LATEST_WAY_BACK_MS = 5000;
const CHANGE = /^Ändern$/i;

const visit = paymentPage("bezahlen-telefonat-");
const ordering = orderingOn(visit);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("/neu/app/bezahlen: Beim Ausfüllen telefoniert Hermes für König Midas mit der Bank", { skip: SKIP }, () => {
  for (const [lang, browserLanguage] of Object.entries(LANGUAGES)) {
    test(`Mit der Tastatur (${lang}): Name und E-Mail zeigen Satz 1, das Zahlungsfeld 2 und 3, der Haken 4 und 5, der Kaufknopf 6, mit Sprecher und passendem Stück auf der Säule`, async () => {
      await ordering({ browserLanguage }, async ({ tab }) => {
        await throughTheCall(tab, tabTo, async (number) => {
          const [{ speaker }] = await tab.evaluate(inCall("sentencePlaces()"));
          assert.match(speaker, CALL[number].speaker, `Satz ${number}: falscher Sprecher`);
          assert.equal(await tab.evaluate(inCall("pieceOnColumn()")), CALL[number].piece, `Satz ${number}: Auf der Säule liegt das falsche Stück`);
          assert.match((await tab.evaluate(SHOWN)).text, CALL[number][lang], `Satz ${number} steht nicht in der gewählten Sprache da`);
        });
        await assertWholeCall(tab);
      });
    });
  }

  test("Mit der Maus, auch wenn der Kaufknopf dabei wie in Safari keinen Fokus bekommt: dieselben Sätze in derselben Reihenfolge", async () => {
    await ordering({ beforeScripts: [SAFARI_GIVES_CLICKED_BUTTONS_NO_FOCUS] }, async ({ tab }) => {
      await tab.evaluate(`Object.assign(${FIELDS.name}, { value: ${JSON.stringify(NAME)} }), Object.assign(${FIELDS.email}, { value: ${JSON.stringify(EMAIL)} }), true`);
      await throughTheCall(tab, clickInto);
      await assertWholeCall(tab);
    });
  });

  for (const { what, given } of [
    { what: "Besucher", given: {} },
    { what: "Angemeldete, die Name und E-Mail nicht eingeben", given: { subscription: WITHOUT_SUBSCRIPTION, checkout: checkoutReady(EMAIL) } },
  ]) {
    test(`${what}: Wer zuerst ins Zahlungsfeld klickt, sieht nacheinander Satz 1, 2 und 3, und Satz 3 bleibt stehen`, async () => {
      await ordering(given, async ({ tab }) => {
        await clickInto(tab, "payment");
        await untilShows(tab, "3");
        await wait(LONGER_THAN_ONE_SENTENCE_MS);
        assert.deepEqual((await shownInOrder(tab)).order, [SIGN, "1", "2", "3"]);
      });
    });
  }

  for (const refused of REFUSED_FIELDS) {
    test(`Wer ${refused.what} Enter drückt, sieht weiter Satz 1, und die Bank verspricht nie, die Karte zu schicken`, async () => {
      await ordering({}, async ({ tab }) => {
        await enterIsRefused(tab, refused, () => untilShows(tab, "1"));
        await wait(LONGER_THAN_ONE_SENTENCE_MS);
        assert.deepEqual((await shownInOrder(tab)).order, [SIGN, "1"]);
      });
    });
  }

  test("Wer das Zahlungsfeld verlässt und zurückkommt, sieht Satz 3 und nicht wieder den Anfang, auch wenn dazwischen schon das Schild zurück war", async () => {
    await ordering({}, async ({ tab }) => {
      await clickInto(tab, "name");
      await untilShows(tab, "1");
      await clickInto(tab, "payment");
      await untilShows(tab, "2");
      await clickInto(tab, "email");
      await untilShows(tab, "1");
      await wait(LONGER_THAN_ONE_SENTENCE_MS);
      await clickInto(tab, "payment");
      await untilShows(tab, "3");
      await leaveForm(tab);
      await untilShows(tab, SIGN);
      await clickInto(tab, "payment");
      await untilShows(tab, "3");
      assert.deepEqual((await shownInOrder(tab)).order, [SIGN, "1", "2", "1", "3", SIGN, "3"]);
    });
  });

  for (const which of ["name", "payment", "consent"]) {
    test(`Etwa zwei Sekunden nach dem Verlassen (${which}) sind Schild und Hörer zurück, und das Gespräch läuft nicht weiter`, async () => {
      await ordering({}, async ({ tab }) => {
        await clickInto(tab, which);
        await tab.until("Ein Satz steht da", inCall("shownSentences().length === 1"));
        await tab.evaluate(`addEventListener("mousedown", () => { window.leftAt = performance.now(); }, true)`);
        await leaveForm(tab);
        await untilShows(tab, SIGN);
        const { order } = await shownInOrder(tab);
        const back = await tab.evaluate("window.shownSoFar.at(-1).since - window.leftAt");
        assert.ok(back >= EARLIEST_WAY_BACK_MS && back <= LATEST_WAY_BACK_MS, `Das Schild kommt nach ${Math.round(back)} ms zurück`);
        assert.equal(await tab.evaluate(inCall("pieceOnColumn()")), "hoerer");
        await wait(LONGER_THAN_ONE_SENTENCE_MS);
        assert.deepEqual((await shownInOrder(tab)).order, order, "Nach dem Verlassen kommt noch ein Satz");
      });
    });
  }

  test("Kein Satz wird von selbst vorgelesen, der Fokus bleibt im Feld, und die späte Meldung von Stripe über das Verlassen stört den nächsten Satz nicht", async () => {
    await ordering({}, async ({ tab }) => {
      await throughTheCall(tab, focusOn, async (number) => {
        assert.deepEqual(await tab.evaluate(inCall("announcers()")), [], `Satz ${number} unterbricht das Vorleseprogramm`);
      });
      assert.equal(await tab.evaluate(`document.activeElement === ${FIELDS.buy}`), true, "Der Fokus ist nicht mehr am Kaufknopf");
      await assertWholeCall(tab);
    });
  });

  test("Bei abgeschalteten Bewegungen wechseln die Sätze ohne Animation", async () => {
    await ordering({ reducedMotion: true }, async ({ tab }) => {
      await throughTheCall(tab, focusOn);
      await leaveForm(tab);
      await untilShows(tab, SIGN);
      assert.deepEqual(await tab.motions(), [], "Trotz abgeschalteter Bewegungen läuft eine Animation");
    });
  });
});

describe("/neu/app/bezahlen: Das Telefonat gibt es nur beim Buchen und nur am Rechner", { skip: SKIP }, () => {
  for (const size of [WIDEST_STACKED, COMMON_PHONE]) {
    test(`${nameOfSize(size)}: Beim Ausfüllen erscheint kein Satz, das Schild bleibt`, async () => {
      await ordering({ size }, async ({ tab }) => {
        for (const which of Object.keys(FIELDS)) {
          await focusOn(tab, which);
          await tab.settle();
        }
        await clickInto(tab, "payment");
        await wait(LONGER_THAN_ONE_SENTENCE_MS);
        assert.deepEqual((await shownInOrder(tab)).order, [SIGN]);
      });
    });
  }

  test("Wird das Fenster während des Gesprächs schmal, verschwindet der Satz, das Schild ist zurück und kein weiterer Satz folgt", async () => {
    await ordering({}, async ({ tab }) => {
      await clickInto(tab, "payment");
      await untilShows(tab, "1");
      await tab.resize(WIDEST_STACKED);
      await untilShows(tab, SIGN);
      await wait(LONGER_THAN_ONE_SENTENCE_MS);
      assert.equal(await shownNow(tab), SIGN);
    });
  });

  test("Lädt das Zahlungsfeld während des Gesprächs nicht mehr, stehen neben der Störung weder Satz noch Schild", async () => {
    await ordering({}, async ({ tab }) => {
      await clickInto(tab, "payment");
      await untilShows(tab, "1");
      await failPaymentField(tab);
      await shownMessage(tab);
      await untilShows(tab, NOTHING);
      await wait(LONGER_THAN_ONE_SENTENCE_MS);
      assert.equal(await shownNow(tab), NOTHING);
    });
  });

  test("In „Dein Abo“ erscheint beim Ändern des Zahlungsmittels kein Satz, auch nicht im Zahlungsfeld", async () => {
    const managed = { subscription: runningSubscription({ invoices: PAID_INVOICES }), setup: json(HTTP.ok, { clientSecret: "seti_attrappe_secret_attrappe" }) };
    await visit(managed, async ({ tab }) => {
      await shownManagement(tab);
      await untilShows(tab, SIGN);
      await tab.evaluate(inCall("record()"));
      await tab.evaluate(`${visibleControl(CHANGE)}.click()`);
      await tab.until("Das Zahlungsfeld steht da", `${SHOWN}.paymentFields === 1`);
      await tab.clickOn("Zahlungsfeld", `document.querySelector("main iframe")`);
      await wait(LONGER_THAN_ONE_SENTENCE_MS);
      assert.deepEqual((await shownInOrder(tab)).order, [SIGN]);
      assert.equal(await tab.evaluate(inCall("pieceOnColumn()")), "karte", "Auf der Säule liegt nicht die Karte");
    });
  });
});

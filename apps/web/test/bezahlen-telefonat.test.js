import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { EMAIL, HALF_OFF_FOR_THREE_MONTHS, NAME, SHOWN, SKIP, STARTER, WITHOUT_SUBSCRIPTION, checkoutReady, discountedSession, paymentPage, sessionOf, shownMessage } from "./bezahlseite.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";
import { SAFARI_GIVES_CLICKED_BUTTONS_NO_FOCUS } from "./startseite-im-browser.js";
import { changeAtStripe, failPaymentField } from "./stripe-attrappe.js";
import { CALL, FIELDS, LANGUAGES, REFUSED_FIELDS, SIGN, assertWholeCall, clickInto, enterIsRefused, focusOn, inCall, leaveForm, nameOfSize, orderingOn, shownInOrder, shownNow, tabTo, throughTheCall, untilShows } from "./telefonat-im-browser.js";

const WIDEST_STACKED = Object.freeze({ width: 1000, height: 800 });
const COMMON_PHONE = Object.freeze({ width: 390, height: 844 });
const NOTHING = "nichts";
const LONGER_THAN_ONE_SENTENCE_MS = 4000;
const UNTIL_THE_LAST_SENTENCE_MS = 8000;
const ONE_PICTURE_MS = 100;
const NOT_YET_BACK_MS = 1000;
const REST_OF_THE_WAY_BACK_MS = 4000;
const FOCUSED_AND_CLICKED = 2;

const A_SENTENCE_IS_THERE = Object.freeze(["Ein Satz steht da", inCall("shownSentences().length === 1")]);

const visit = paymentPage();
const ordering = orderingOn(visit);
const COUNT_FOCUS_REPORTS = `window.focusReports = 0, addEventListener("message", ({ data }) => { if (data?.fieldEvent === "focus") window.focusReports += 1; }), true`;

async function untilRecorded(tab, wanted) {
  await untilShows(tab, wanted);
  await uhrVorstellen(tab, ONE_PICTURE_MS);
}

async function useEveryField(tab) {
  await tab.evaluate(COUNT_FOCUS_REPORTS);
  for (const which of Object.keys(FIELDS)) {
    await focusOn(tab, which);
    await uhrVorstellen(tab, ONE_PICTURE_MS);
  }
  await clickInto(tab, "payment");
  await tab.until("Das Zahlungsfeld hat beide Male gemeldet, dass der Cursor darin steht", `window.focusReports === ${FOCUSED_AND_CLICKED}`);
  await uhrVorstellen(tab, LONGER_THAN_ONE_SENTENCE_MS);
}

const PICTURE_IN_WORDS = `document.querySelector('main [role="img"][aria-label]').ariaLabel`;

async function assertSignAndReceiver(tab) {
  assert.equal(await shownNow(tab), SIGN);
  assert.equal(await tab.evaluate(inCall("pieceOnColumn()")), "hoerer");
  assert.match(await tab.evaluate(PICTURE_IN_WORDS), /Telefonhörer/, "Die Bildbeschreibung nennt nicht den Hörer");
}

describe("/app/bezahlen: Beim Ausfüllen telefoniert Hermes für König Midas mit der Bank", { skip: SKIP }, () => {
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
    test(`${what}: Wer zuerst ins Zahlungsfeld klickt, sieht nacheinander Satz 1, 2 und 3, und Satz 3 bleibt stehen`, { timeout: ZEITGRENZE_MS }, async () => {
      await ordering({ ...given, testuhr: true }, async ({ tab }) => {
        await clickInto(tab, "payment");
        await untilShows(tab, "1");
        await uhrVorstellen(tab, UNTIL_THE_LAST_SENTENCE_MS);
        assert.equal(await shownNow(tab), "3");
        await uhrVorstellen(tab, LONGER_THAN_ONE_SENTENCE_MS);
        assert.deepEqual((await shownInOrder(tab)).order, [SIGN, "1", "2", "3"]);
      });
    });
  }

  for (const refused of REFUSED_FIELDS) {
    test(`Wer ${refused.what} Enter drückt, sieht weiter Satz 1, und die Bank verspricht nie, die Karte zu schicken`, { timeout: ZEITGRENZE_MS }, async () => {
      await ordering({ testuhr: true }, async ({ tab }) => {
        await enterIsRefused(tab, refused, () => untilShows(tab, "1"));
        await uhrVorstellen(tab, LONGER_THAN_ONE_SENTENCE_MS);
        assert.deepEqual((await shownInOrder(tab)).order, [SIGN, "1"]);
      });
    });
  }

  test("Wer das Zahlungsfeld verlässt und zurückkommt, sieht Satz 3 und nicht wieder den Anfang, auch wenn dazwischen schon das Schild zurück war", { timeout: ZEITGRENZE_MS }, async () => {
    await ordering({ testuhr: true }, async ({ tab }) => {
      await clickInto(tab, "name");
      await untilRecorded(tab, "1");
      await clickInto(tab, "payment");
      await untilRecorded(tab, "2");
      await clickInto(tab, "email");
      await untilRecorded(tab, "1");
      await uhrVorstellen(tab, LONGER_THAN_ONE_SENTENCE_MS);
      await clickInto(tab, "payment");
      await untilRecorded(tab, "3");
      await leaveForm(tab);
      await uhrVorstellen(tab, NOT_YET_BACK_MS + REST_OF_THE_WAY_BACK_MS);
      assert.equal(await shownNow(tab), SIGN);
      await clickInto(tab, "payment");
      await tab.until(...A_SENTENCE_IS_THERE);
      await uhrVorstellen(tab, ONE_PICTURE_MS);
      assert.deepEqual((await shownInOrder(tab)).order, [SIGN, "1", "2", "1", "3", SIGN, "3"]);
    });
  });

  for (const which of ["name", "payment", "consent"]) {
    test(`Etwa zwei Sekunden nach dem Verlassen (${which}) sind Schild und Hörer zurück, und das Gespräch läuft nicht weiter`, { timeout: ZEITGRENZE_MS }, async () => {
      await ordering({ testuhr: true }, async ({ tab }) => {
        await clickInto(tab, which);
        await tab.until(...A_SENTENCE_IS_THERE);
        const sentence = await shownNow(tab);
        await leaveForm(tab);
        await uhrVorstellen(tab, NOT_YET_BACK_MS);
        assert.equal(await shownNow(tab), sentence, "Eine Sekunde nach dem Verlassen steht der Satz nicht mehr da");
        await uhrVorstellen(tab, REST_OF_THE_WAY_BACK_MS);
        assert.equal(await shownNow(tab), SIGN, "Fünf Sekunden nach dem Verlassen steht das Schild nicht da");
        assert.equal(await tab.evaluate(inCall("pieceOnColumn()")), "hoerer");
        await uhrVorstellen(tab, LONGER_THAN_ONE_SENTENCE_MS);
        assert.deepEqual((await shownInOrder(tab)).order, [SIGN, sentence, SIGN], "Nach dem Verlassen kommt noch ein Satz");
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

describe("/app/bezahlen: Das Telefonat gibt es nur beim Buchen und nur am Rechner", { skip: SKIP }, () => {
  for (const size of [WIDEST_STACKED, COMMON_PHONE]) {
    test(`${nameOfSize(size)}: Beim Ausfüllen erscheint kein Satz, das Schild bleibt`, { timeout: ZEITGRENZE_MS }, async () => {
      await ordering({ size, testuhr: true }, async ({ tab }) => {
        await useEveryField(tab);
        assert.deepEqual((await shownInOrder(tab)).order, [SIGN]);
      });
    });
  }

  test("Wird das Fenster während des Gesprächs schmal, verschwindet der Satz, das Schild ist zurück und kein weiterer Satz folgt", { timeout: ZEITGRENZE_MS }, async () => {
    await ordering({ testuhr: true }, async ({ tab }) => {
      await clickInto(tab, "payment");
      await untilShows(tab, "1");
      await tab.resize(WIDEST_STACKED);
      assert.equal(await shownNow(tab), SIGN);
      await uhrVorstellen(tab, LONGER_THAN_ONE_SENTENCE_MS);
      assert.equal(await shownNow(tab), SIGN);
    });
  });

  test("Lädt das Zahlungsfeld während des Gesprächs nicht mehr, stehen neben der Störung weder Satz noch Schild", { timeout: ZEITGRENZE_MS }, async () => {
    await ordering({ testuhr: true }, async ({ tab }) => {
      await clickInto(tab, "payment");
      await untilShows(tab, "1");
      await failPaymentField(tab);
      await shownMessage(tab);
      assert.equal(await shownNow(tab), NOTHING);
      await uhrVorstellen(tab, LONGER_THAN_ONE_SENTENCE_MS);
      assert.equal(await shownNow(tab), NOTHING);
    });
  });
});

describe("/app/bezahlen: Neben dem Preis nach dem Rabatt ist am Rechner kein Platz für das Telefonat", { skip: SKIP }, () => {
  const WITH_DISCOUNT = discountedSession(HALF_OFF_FOR_THREE_MONTHS);

  test("Die Bestellung nennt einen Preis nach dem Rabatt: Beim Ausfüllen erscheint kein Satz, Schild und Hörer bleiben", { timeout: ZEITGRENZE_MS }, async () => {
    await ordering({ session: WITH_DISCOUNT, testuhr: true }, async ({ tab }) => {
      await useEveryField(tab);
      assert.deepEqual((await shownInOrder(tab)).order, [SIGN]);
      await assertSignAndReceiver(tab);
    });
  });

  test("Kommt der Rabatt mitten im Gespräch dazu, verschwindet der Satz, Schild und Hörer sind zurück, und kein weiterer Satz folgt", { timeout: ZEITGRENZE_MS }, async () => {
    await ordering({ testuhr: true }, async ({ tab }) => {
      await clickInto(tab, "payment");
      await untilShows(tab, "1");
      await uhrVorstellen(tab, LONGER_THAN_ONE_SENTENCE_MS);
      await untilShows(tab, "2");
      await changeAtStripe(tab, WITH_DISCOUNT);
      await assertSignAndReceiver(tab);
      await uhrVorstellen(tab, LONGER_THAN_ONE_SENTENCE_MS);
      await assertSignAndReceiver(tab);
    });
  });

  test("Fällt der Rabatt weg, beginnt das Telefonat beim nächsten benutzten Feld", { timeout: ZEITGRENZE_MS }, async () => {
    await ordering({ session: WITH_DISCOUNT, testuhr: true }, async ({ tab }) => {
      await clickInto(tab, "name");
      await tab.settle();
      assert.equal(await shownNow(tab), SIGN, "Mit Rabatt steht schon ein Satz da");
      await changeAtStripe(tab, sessionOf(STARTER));
      await clickInto(tab, "email");
      await untilShows(tab, "1");
    });
  });

  test("Ohne Rabatt unterbricht eine Änderung von Stripe das Gespräch nicht", { timeout: ZEITGRENZE_MS }, async () => {
    await ordering({ testuhr: true }, async ({ tab }) => {
      await clickInto(tab, "payment");
      await untilRecorded(tab, "1");
      await changeAtStripe(tab, sessionOf(STARTER));
      await uhrVorstellen(tab, UNTIL_THE_LAST_SENTENCE_MS);
      assert.deepEqual((await shownInOrder(tab)).order, [SIGN, "1", "2", "3"]);
    });
  });
});

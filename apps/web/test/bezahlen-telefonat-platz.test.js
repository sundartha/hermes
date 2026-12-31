import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { DESKTOP, EMAIL, NAME, SKIP, fill, paymentPage } from "./bezahlseite.js";
import { assertContrast, tooSmall } from "./lesbarkeit.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";
import { assertReadable } from "./startseite-im-browser.js";
import { CARD_INCOMPLETE, cardAtStripe, declineAtStripe } from "./stripe-attrappe.js";
import { LANGUAGES, clickInto, focusOn, inCall, nameOfSize, orderingOn, shownNow, throughTheCall, untilShows } from "./telefonat-im-browser.js";

const SMALL_DESKTOP = Object.freeze({ width: 1001, height: 640 });
const LAPTOP = Object.freeze({ width: 1366, height: 650 });
const LARGE_DESKTOP = Object.freeze({ width: 1920, height: 1080 });
const LOWEST_WINDOW_PX = 360;
const HIGHEST_WINDOW_PX = 840;
const WINDOW_STEP_PX = 40;
const LONGER_THAN_ONE_SENTENCE_MS = 4000;
const DECLINED = "Deine Karte wurde abgelehnt.";

const ordering = orderingOn(paymentPage());

describe("/app/bezahlen: Die Sätze des Telefonats verdecken nichts", { skip: SKIP }, () => {
  for (const size of [DESKTOP, SMALL_DESKTOP, LAPTOP, LARGE_DESKTOP]) {
    for (const [lang, browserLanguage] of Object.entries(LANGUAGES)) {
      test(`${nameOfSize(size)} (${lang}): Kein Satz liegt auf der Bestellkarte, jeder ist ganz zu sehen und lesbar`, { timeout: ZEITGRENZE_MS }, async () => {
        await ordering({ size, browserLanguage, testuhr: true }, async ({ tab }) => {
          await throughTheCall(tab, focusOn, async (number) => {
            const where = `Satz ${number}`;
            const [place] = await tab.evaluate(inCall("sentencePlaces()"));
            assert.ok(place.top >= place.cardBottom, `${where} liegt auf der Bestellkarte: ${JSON.stringify(place)}`);
            assert.ok(place.inWindow && !place.covered, `${where} ist verdeckt oder ragt aus dem Fenster: ${JSON.stringify(place)}`);
            await uhrVorstellen(tab, LONGER_THAN_ONE_SENTENCE_MS);
          });
          const seen = await tab.evaluate(inCall("whatIsShown()"));
          assertReadable(seen, "Satz 6");
          assert.deepEqual(tooSmall(seen.texts), [], "Satz 6: Diese Texte sind zu klein");
          assertContrast(await tab.evaluate(inCall("textLooks()")), "Satz 6");
          await focusOn(tab, "name");
          await untilShows(tab, "1");
          assertContrast(await tab.evaluate(inCall("textLooks()")), "Satz 1");
        });
      });
    }
  }

  for (const [lang, browserLanguage] of Object.entries(LANGUAGES)) {
    test(`Wird das Fenster niedriger gezogen (${lang}), liegt nie ein Satz auf der Bestellkarte, eher fehlt er`, async () => {
      await ordering({ browserLanguage }, async ({ tab }) => {
        await focusOn(tab, "name");
        await untilShows(tab, "1");
        const onCard = [];
        for (const { width } of [SMALL_DESKTOP, DESKTOP, LARGE_DESKTOP]) {
          for (let height = LOWEST_WINDOW_PX; height <= HIGHEST_WINDOW_PX; height += WINDOW_STEP_PX) {
            await tab.resize({ width, height });
            const places = await tab.evaluate(inCall("sentencePlaces()"));
            if (places.some(({ top, cardBottom }) => top < cardBottom)) onCard.push(nameOfSize({ width, height }));
          }
        }
        assert.deepEqual(onCard, [], "Bei diesen Fenstern liegt der Satz auf der Bestellkarte");
      });
    });
  }

  for (const { what, filled, atStripe = async () => {}, message, sentence } of [
    { what: "Der Name fehlt", filled: {}, message: /Name/i, sentence: "1" },
    { what: "Der Haken fehlt", filled: { name: NAME, email: EMAIL }, message: /./, sentence: "4" },
    { what: "Die Kartennummer ist unvollständig", filled: { name: NAME, email: EMAIL, consent: true }, atStripe: (tab) => cardAtStripe(tab, { complete: false }), message: new RegExp(CARD_INCOMPLETE), sentence: "6" },
    { what: "Die Karte wird abgelehnt", filled: { name: NAME, email: EMAIL, consent: true }, atStripe: (tab) => declineAtStripe(tab, DECLINED), message: new RegExp(DECLINED), sentence: "6" },
  ]) {
    test(`${what}: Die Fehlermeldung ist im Fenster zu sehen, während Satz ${sentence} da steht`, async () => {
      for (const size of [DESKTOP, SMALL_DESKTOP]) {
        await ordering({ size }, async ({ tab }) => {
          await atStripe(tab);
          await fill(tab, filled);
          await clickInto(tab, "buy");
          await untilShows(tab, sentence);
          await tab.until("Das Formular zeigt eine Fehlermeldung", inCall("hintsInForm().shown.length > 0"));
          await tab.settle();
          const { shown, hidden } = await tab.evaluate(inCall("hintsInForm()"));
          assert.match(shown.join(" "), message, `${nameOfSize(size)}: falsche Fehlermeldung`);
          assert.deepEqual(hidden, [], `${nameOfSize(size)}: Diese Fehlermeldungen sind verdeckt oder nicht im Fenster`);
          assert.equal(await shownNow(tab), sentence, `${nameOfSize(size)}: Während der Fehlermeldung steht der Satz nicht mehr da`);
        });
      }
    });
  }
});

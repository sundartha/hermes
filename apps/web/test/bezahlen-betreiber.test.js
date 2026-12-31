import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { DESKTOP, HTTP, PHONE, SHOWN, SKIP, WITHOUT_SUBSCRIPTION, json, paymentPage, shownOrder } from "./bezahlseite.js";

const HALF_WINDOW = Object.freeze({ width: 900, height: 1043 });
const OPERATOR = json(HTTP.ok, { ...JSON.parse(WITHOUT_SUBSCRIPTION.body), betreiber: true });
const visit = paymentPage();

const wishLinks = ({ links }) => links.filter(({ href }) => new URL(href).pathname === "/app/wuensche").map(({ text }) => text);

describe("/app/bezahlen: der Weg zu den Kundenwünschen", { skip: SKIP }, () => {
  for (const { lang, browserLanguage, size, label } of [
    { lang: "Deutsch, Vollbild", browserLanguage: "de-DE", size: DESKTOP, label: "Kundenwünsche ansehen" },
    { lang: "Deutsch, halber Bildschirm", browserLanguage: "de-DE", size: HALF_WINDOW, label: "Kundenwünsche ansehen" },
    { lang: "Englisch, Handy", browserLanguage: "en-US", size: PHONE, label: "View customer wishes" },
  ]) {
    test(`${lang}: Ein Betreiber ohne laufendes Abo landet hier und findet die Kundenwünsche`, () =>
      visit({ subscription: OPERATOR, browserLanguage, size }, async ({ tab }) => {
        await shownOrder(tab);
        const seen = await tab.evaluate(SHOWN);
        assert.deepEqual({ links: wishLinks(seen), overflow: seen.overflow }, { links: [label], overflow: 0 });
      }));
  }

  for (const { who, subscription } of [
    { who: "Ein Kunde ohne Abo", subscription: WITHOUT_SUBSCRIPTION },
    { who: "Ein Besucher ohne Anmeldung", subscription: undefined },
  ]) {
    test(`${who} sieht keinen Verweis auf die Kundenwünsche`, () =>
      visit(subscription ? { subscription } : {}, async ({ tab }) => {
        assert.deepEqual(wishLinks(await shownOrder(tab)), []);
      }));
  }
});

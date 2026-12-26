import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ANONYMOUS, DESKTOP, EMAIL, HTTP, NAME, PAYMENT_PAGE_AT_GATEWAY, PRO, RETURN_URL, SHOWN, SKIP, assertAmounts, buy, confirmedPurchases, fill, json, paymentPage, sessionOf, shownOrder, visibleControl } from "./bezahlseite.js";
import { NUMBER_SHOWN, PHONE, account } from "./neuer-kundenbereich-im-browser.js";

const GATEWAY = new URL(RETURN_URL).origin;
const NUMBER_PAGE = `${GATEWAY}/app/nummer`;
const SERVER_LEADS_TO_NUMBER = { status: 302, headers: { Location: `${NUMBER_PAGE}?sub=ok&tarif=business` } };
const CHOOSE_PRO = visibleControl(/^Pro wählen$/);
const SIGNED_IN_CUSTOMER = {
  state: (language) => json(HTTP.ok, JSON.parse(account({ language, planSlug: "business" }).body)),
  billingStatus: json(HTTP.ok, { planSlug: "business", hasCard: true, status: "active" }),
};

const visit = paymentPage("startseite-bis-nummer-");

describe("Von der Startseite bis zur eigenen Nummer", { skip: SKIP }, () => {
  for (const [device, size, touch] of [["Rechner", DESKTOP, false], ["Handy", PHONE, true]]) {
    test(`${device}: „Pro wählen“ öffnet die Bezahlseite mit Pro, nach dem Bezahlen steht der Besucher bei seiner Nummer`, () =>
      visit({ page: "/", size: { ...size, touch }, gatewayServesWebsite: true, state: ANONYMOUS, billingStatus: ANONYMOUS, session: sessionOf(PRO), returnPage: SERVER_LEADS_TO_NUMBER }, async ({ tab, orders, answerWith }) => {
        await tab.until("Die Startseite zeigt den Knopf „Pro wählen“", `Boolean(${CHOOSE_PRO})`);
        await tab.evaluate(`void ${CHOOSE_PRO}.click()`);
        await tab.until("„Pro wählen“ führt auf die Bezahlseite mit dem Tarif Pro", `location.href === "${PAYMENT_PAGE_AT_GATEWAY}?tarif=business"`);
        const order = await shownOrder(tab);
        assertAmounts(order, PRO);
        assert.match(order.text, /\bPro\b/, "Die Bestellung nennt den gewählten Tarif nicht");
        assert.deepEqual(orders.map(({ body }) => body.plan), ["business"], "Beim Server wird ein anderer Tarif bestellt als gewählt");

        await fill(tab, { name: NAME, email: EMAIL, consent: true });
        await buy(tab);
        assert.equal((await confirmedPurchases(tab)).length, 1, "Bei Stripe wird nicht genau einmal bezahlt");

        answerWith(SIGNED_IN_CUSTOMER);
        await tab.cdp("Page.navigate", { url: RETURN_URL });
        await tab.until("Nach dem Bezahlen steht die Nummer da", `location.href.startsWith("${NUMBER_PAGE}") && ${SHOWN}.text.includes("${NUMBER_SHOWN}")`);
      }));
  }
});

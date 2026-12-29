import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ACCOUNT_PAGE, ANONYMOUS, DESKTOP, EMAIL, HTTP, NAME, PAYMENT_PAGE_AT_GATEWAY, PRO, RETURN_URL, SHOWN, SKIP, assertAmounts, buy, confirmedPurchases, fill, json, paymentPage, sessionOf, shownOrder, visibleControl } from "./bezahlseite.js";
import { CONNECT_TITLE, NUMBER_SHOWN, PHONE, account, cardSays } from "./neuer-kundenbereich-im-browser.js";

const GATEWAY = new URL(RETURN_URL).origin;
const ACCOUNT_AT_GATEWAY = `${GATEWAY}${ACCOUNT_PAGE}`;
const SERVER_LEADS_TO_ACCOUNT = { status: 302, headers: { Location: `${ACCOUNT_AT_GATEWAY}?sub=ok&tarif=business` } };
const AT_ACCOUNT = `(location.origin + location.pathname).replace(/\\/$/, "") === "${ACCOUNT_AT_GATEWAY}"`;
const HOURGLASS_OF_PRO = `document.querySelector('#preise label:has([value="business"])')`;
const CHOOSE_PRO = visibleControl(/^Pro wählen$/);
const SIGNED_IN_CUSTOMER = {
  state: (language) => json(HTTP.ok, JSON.parse(account({ language, planSlug: "business" }).body)),
  billingStatus: json(HTTP.ok, { planSlug: "business", hasCard: true, status: "active" }),
};

const visit = paymentPage("startseite-bis-nummer-");

describe("Von der Startseite bis zur eigenen Nummer", { skip: SKIP }, () => {
  for (const [device, size, touch] of [["Rechner", DESKTOP, false], ["Handy", PHONE, true]]) {
    test(`${device}: Wer die Sanduhr von Pro antippt und „Pro wählen“ drückt, kommt auf die Bezahlseite mit Pro und sieht nach dem Bezahlen auf /app seine Nummer und die Wahl des Assistenten`, () =>
      visit({ page: "/", size: { ...size, touch }, gatewayServesWebsite: true, state: ANONYMOUS, billingStatus: ANONYMOUS, session: sessionOf(PRO), returnPage: SERVER_LEADS_TO_ACCOUNT }, async ({ tab, orders, answerWith }) => {
        await tab.until("Die Startseite zeigt die Sanduhr von Pro", `Boolean(${HOURGLASS_OF_PRO})`);
        await tab.evaluate(`void ${HOURGLASS_OF_PRO}.click()`);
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
        await tab.until("Nach dem Bezahlen steht auf /app die Nummer in der Karte", `${AT_ACCOUNT} && ${cardSays(NUMBER_SHOWN)}`);
        const { text, choices } = await tab.evaluate(SHOWN);
        assert.ok(text.includes(CONNECT_TITLE), `Die Wahl des Assistenten fehlt (gesehen: ${text})`);
        for (const assistant of ["Claude", "Andere KI"]) assert.ok(choices.some((choice) => choice.includes(assistant)), `„${assistant}“ steht nicht zur Wahl`);
      }));
  }
});

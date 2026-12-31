import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  ANONYMOUS,
  CLIENT_SECRET,
  EMAIL,
  ENDED_SUBSCRIPTION,
  HTTP,
  NAME,
  OTHER_ACCOUNT,
  RUNNING_SUBSCRIPTION,
  SHOWN,
  SIGNED_OUT_VIA_WORKOS,
  SKIP,
  SUBSCRIPTION_ENDED,
  WITHOUT_SUBSCRIPTION,
  WORKOS_LOGOUT,
  assertNoOrder,
  buy,
  buyButton,
  checkoutReady,
  clickOnControl,
  confirmedPurchases,
  field,
  fill,
  json,
  paymentPage,
  pressWithKeyboard,
  shownManagement,
  shownOrder,
  withoutSubscription,
} from "./bezahlseite.js";
import { NO_ANSWER } from "./neue-seite-im-browser.js";
import { RESTORED_FROM_CACHE } from "./neuer-kundenbereich-im-browser.js";
import { seenByStripe } from "./stripe-attrappe.js";

const OTHER_EMAIL = "firma@kunde.example";
const SECOND_KASSE = "cs_test_zweite";
const SECOND_ORDER = Object.freeze({ kasse: SECOND_KASSE });
const VISITOR = Object.freeze({ search: "?tarif=starter", reducedMotion: true });
const SIGNED_IN = Object.freeze({ ...VISITOR, subscription: WITHOUT_SUBSCRIPTION, checkout: checkoutReady(EMAIL) });
const NOW_SIGNED_OUT = Object.freeze({ subscription: ANONYMOUS, checkout: checkoutReady(null, SECOND_ORDER) });
const NOW_OTHER_ACCOUNT = Object.freeze({ subscription: withoutSubscription(OTHER_EMAIL), checkout: checkoutReady(OTHER_EMAIL, SECOND_ORDER) });
const SIGN_IN_OFFER = "Schon ein Konto? Anmelden";
const BROWSER_STAYS = Object.freeze({ status: HTTP.noContent });
const MOST_TRIES = 100;

const visit = paymentPage();
const whenSignedIn = (given, check) =>
  visit({ ...SIGNED_IN, ...given }, async (visitor) => {
    await shownOrder(visitor.tab);
    await untilShown(visitor.tab, `Angemeldet als ${EMAIL}`);
    await check(visitor);
  });

const pageShows = (words) => `document.body.innerText.replace(/\\s+/g, " ").includes(${JSON.stringify(words)})`;
const untilShown = (tab, words) => tab.until(`„${words}“ steht da`, pageShows(words));
const untilGone = (tab, words) => tab.until(`„${words}“ steht nicht mehr da`, `!(${pageShows(words)})`);
const comeBack = (tab) => tab.evaluate(RESTORED_FROM_CACHE);
const consentGiven = (tab) => tab.evaluate(`${field("consent")}.checked`);

async function signOutAndStay({ tab }) {
  await clickOnControl(tab, OTHER_ACCOUNT.de);
  for (let tries = 0; !tab.requests.includes(WORKOS_LOGOUT) && tries < MOST_TRIES; tries += 1) await tab.settle();
  assert.ok(tab.requests.includes(WORKOS_LOGOUT), "Der Browser ruft die Abmeldung von WorkOS nicht auf");
}

describe("/app/bezahlen: Mit „Zurück“ aus dem Zwischenspeicher des Browsers auf die offene Bestellung", { skip: SKIP }, () => {
  test("Noch mit demselben Konto angemeldet: Die Adresse ist verborgen, bis der Server antwortet, dann stehen Konto, Haken und Zahlungsfeld wieder da, ohne zweite Kasse", async () => {
    const reply = Promise.withResolvers();
    await whenSignedIn({}, async ({ tab, orders, answerWith }) => {
      await fill(tab, { consent: true });
      answerWith({ subscription: reply.promise });
      await comeBack(tab);
      await untilGone(tab, EMAIL);
      await tab.settle();
      assert.equal(await tab.evaluate(pageShows(EMAIL)), false, "Die Adresse steht da, bevor der Server die Anmeldung bestätigt hat");

      reply.resolve(WITHOUT_SUBSCRIPTION);
      await untilShown(tab, `Angemeldet als ${EMAIL}`);
      await shownOrder(tab);
      assert.equal(await consentGiven(tab), true, "Der Haken ist weg");
      assert.equal(orders.length, 1, "Es entsteht eine zweite Kasse");
      await buy(tab);
      await confirmedPurchases(tab);
      assert.deepEqual((await seenByStripe(tab)).confirmedSecrets, [CLIENT_SECRET]);
    });
  });

  test("Inzwischen abgemeldet: Die alte Adresse ist weg, „Schon ein Konto? Anmelden“ steht da, und eine neue Bestellung lässt sich ohne Konto kaufen", async () => {
    await whenSignedIn({}, async ({ tab, answerWith }) => {
      answerWith(NOW_SIGNED_OUT);
      await comeBack(tab);
      await untilGone(tab, EMAIL);
      await untilShown(tab, SIGN_IN_OFFER);
      await shownOrder(tab);
      await fill(tab, { name: NAME, email: OTHER_EMAIL, consent: true });
      await buy(tab);
      assert.deepEqual((await confirmedPurchases(tab)).map(({ email }) => email), [OTHER_EMAIL]);
      assert.deepEqual((await seenByStripe(tab)).confirmedSecrets, [`${SECOND_KASSE}_secret_attrappe`]);
    });
  });

  test("Inzwischen mit einem anderen Konto angemeldet: Dessen Adresse steht da, die alte nicht, der Haken ist leer, und die neue Bestellung läuft auf das neue Konto", async () => {
    await whenSignedIn({}, async ({ tab, answerWith }) => {
      await fill(tab, { consent: true });
      answerWith(NOW_OTHER_ACCOUNT);
      await comeBack(tab);
      await untilGone(tab, EMAIL);
      await untilShown(tab, `Angemeldet als ${OTHER_EMAIL}`);
      await shownOrder(tab);
      assert.equal(await tab.evaluate(pageShows(EMAIL)), false, "Die alte Adresse steht wieder da");
      assert.equal(await consentGiven(tab), false, "Die Zustimmung des alten Kontos gilt für das neue");
      await fill(tab, { consent: true });
      await buy(tab);
      assert.deepEqual((await confirmedPurchases(tab)).map(({ email }) => email), [OTHER_EMAIL]);
      assert.deepEqual((await seenByStripe(tab)).confirmedSecrets, [`${SECOND_KASSE}_secret_attrappe`]);
    });
  });

  test("Das Abo des alten Kontos ist beendet, das neue Konto hatte nie eines: Beim neuen Konto steht nichts mehr von einem beendeten Abo", async () => {
    await whenSignedIn({ subscription: ENDED_SUBSCRIPTION }, async ({ tab, answerWith }) => {
      await untilShown(tab, SUBSCRIPTION_ENDED.de);
      answerWith(NOW_OTHER_ACCOUNT);
      await comeBack(tab);
      await untilShown(tab, `Angemeldet als ${OTHER_EMAIL}`);
      await shownOrder(tab);
      assert.equal(await tab.evaluate(pageShows(SUBSCRIPTION_ENDED.de)), false, "Der Satz zum Abo des alten Kontos steht noch da");
    });
  });

  for (const { what, subscription } of [
    { what: "Der Server meldet einen Fehler", subscription: json(HTTP.serverError, {}) },
    { what: "Es gibt kein Netz", subscription: NO_ANSWER },
  ]) {
    test(`${what}: Statt Adresse und Bestellung steht da, dass sich das Abo nicht laden ließ; „Erneut versuchen“ bringt beides zurück`, async () => {
      await whenSignedIn({}, async ({ tab, answerWith }) => {
        answerWith({ subscription });
        await comeBack(tab);
        await untilShown(tab, "Wir konnten dein Abo nicht laden.");
        assertNoOrder(await tab.evaluate(SHOWN));
        assert.equal(await tab.evaluate(pageShows(EMAIL)), false, "Die Adresse steht da, obwohl die Anmeldung ungewiss ist");

        answerWith({ subscription: WITHOUT_SUBSCRIPTION });
        await pressWithKeyboard(tab, /^Erneut versuchen$/);
        await untilShown(tab, `Angemeldet als ${EMAIL}`);
        await shownOrder(tab);
      });
    });
  }

  test("Inzwischen läuft ein Abo: Die Seite führt zum Abo im Kundenbereich, statt noch einmal zu verkaufen", async () => {
    await whenSignedIn({}, async ({ tab, answerWith }) => {
      answerWith({ subscription: RUNNING_SUBSCRIPTION });
      await comeBack(tab);
      await shownManagement(tab);
    });
  });

  test("Nicht angemeldet: Name, E-Mail und Haken bleiben stehen, ohne zweite Kasse", async () => {
    await visit(VISITOR, async ({ tab, orders }) => {
      await shownOrder(tab);
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      await comeBack(tab);
      await tab.settle();
      await shownOrder(tab);
      assert.deepEqual(await tab.evaluate(`({ name: ${field("name")}.value, email: ${field("email")}.value })`), { name: NAME, email: EMAIL });
      assert.equal(await consentGiven(tab), true, "Der Haken ist weg");
      assert.equal(orders.length, 1, "Es entsteht eine zweite Kasse");
    });
  });
});

describe("/app/bezahlen: Mit „Zurück“ auf die Bezahlseite, nachdem „Anderes Konto“ abgemeldet hat", { skip: SKIP }, () => {
  for (const { who, now, email } of [
    { who: "einem anderen Konto", now: NOW_OTHER_ACCOUNT, email: OTHER_EMAIL },
    { who: "demselben Konto", now: { subscription: WITHOUT_SUBSCRIPTION, checkout: checkoutReady(EMAIL, SECOND_ORDER) }, email: EMAIL },
  ]) {
    test(`Wieder angemeldet mit ${who}: Der Kauf ist nicht mehr gesperrt und läuft auf dieses Konto`, async () => {
      await whenSignedIn({ logout: SIGNED_OUT_VIA_WORKOS, workosLogout: BROWSER_STAYS }, async (visitor) => {
        const { tab, answerWith } = visitor;
        await signOutAndStay(visitor);
        answerWith(now);
        await comeBack(tab);
        await untilShown(tab, `Angemeldet als ${email}`);
        await shownOrder(tab);
        await tab.until("Der Kaufknopf ist nicht mehr gesperrt", `${buyButton("de")}?.matches(":enabled") === true`);
        await fill(tab, { consent: true });
        await buy(tab);
        assert.deepEqual((await confirmedPurchases(tab)).map((purchase) => purchase.email), [email]);
      });
    });
  }
});

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import {
  ACCOUNT_EXISTS,
  EMAIL,
  HALF_OFF_FOR_THREE_MONTHS,
  HALF_OFF_FOR_THREE_MONTHS_EN,
  HTTP,
  KASSE,
  NAME,
  PHONE,
  READY_TO_PAY,
  SHOWN,
  SKIP,
  STARTER,
  STARTER_EN,
  VOUCHER,
  assertNoOrder,
  buy,
  buyButton,
  checkoutReady,
  clickOnControl,
  confirmedPurchases,
  discountedSession,
  field,
  fill,
  json,
  orderIn,
  paymentPage,
  pressWithKeyboard,
  redeemVoucher,
  sessionOf,
  shownOrder,
  typeVoucher,
  visibleControl,
} from "./bezahlseite.js";
import { NO_ANSWER } from "./neue-seite-im-browser.js";
import { PROMOTION_REFUSAL, amount, endSessionAtStripe, promotionAccepted, promotionRefused, seenByStripe } from "./stripe-attrappe.js";

const STARTER_SEARCH = "?tarif=starter";
const STARTER_WITH_CODE = "?tarif=starter&gutschein=MIDAS";
const COMPLETE = { name: NAME, email: EMAIL, consent: true };
const JUST_BEFORE_THE_LIMIT_MS = 9_000;
const REST_OF_THE_LIMIT_MS = 1_000;
const WITH_THE_NEW_SESSION = 2;
const REDEEMED_AND_REMOVED = 2;
const SECOND_KASSE = "cs_test_zweite";
const SECOND_SECRET = `${SECOND_KASSE}_secret_attrappe`;
const NEW_SESSION = checkoutReady(null, { kasse: SECOND_KASSE });
const FIRST_SESSION_EXPIRED = ({ kasse }) => (kasse === KASSE ? json(HTTP.conflict, { error: "checkout_expired" }) : READY_TO_PAY);

const HALF_OFF = discountedSession(HALF_OFF_FOR_THREE_MONTHS);
const ALL_FREE_FOREVER = discountedSession({
  first: { month: amount("0,00 €"), setup: amount("0,00 €"), today: amount("0,00 €") },
  off: { month: amount("5,11 €"), setup: amount("2,22 €"), today: amount("7,33 €") },
  next: amount("0,00 €"),
  recurring: { type: "forever" },
});
const REGULAR_CARD = ["Jeden Monat 5,11 €", "Setup-Gebühr, einmalig 2,22 €", "Heute 7,33 €"];
const HALF_OFF_CARD = ["Erster Monat 2,55 €", "Ab dem 4. Monat 5,11 €", "Setup-Gebühr, einmalig 2,22 €", "Heute 4,77 €"];
const HALF_OFF_CARD_EN = ["First month €2.55", "From the 4th month €5.11", "Setup fee, one-time €2.22", "Today €4.77"];

const NOT_VALID = /Dieser Gutscheincode gilt nicht/;
const NOT_CHECKED = /Wir konnten den Gutschein gerade nicht prüfen/;
const NOT_REMOVED = /Gutschein[^.]*nicht entfernen/;
const ENTER_PAYMENT_AGAIN = /Zahlungsmittel[^.]*noch einmal/;
const AMOUNT_CHANGED = /Der Betrag hat sich geändert/;

const visit = paymentPage();
const atOrder = (given, check) =>
  visit({ search: STARTER_SEARCH, promotionCodes: { MIDAS: HALF_OFF }, ...given }, async (visitor) => {
    await shownOrder(visitor.tab);
    await check(visitor);
  });

const inputs = (tab) => tab.evaluate(`({ name: ${field("name")}?.value, email: ${field("email")}?.value, consent: ${field("consent")}?.checked })`);
const typedCode = (tab) => tab.evaluate(`${field("voucher")}?.value ?? "kein Gutscheinfeld zu sehen"`);
const cardOf = async (tab) => orderIn(await tab.evaluate(SHOWN)).card;
const paidTotals = async (tab) => (await confirmedPurchases(tab)).map(({ total }) => total);

async function controlsShown(tab, lang = "de") {
  const { open, redeem, remove } = VOUCHER[lang];
  return tab.evaluate(`({ open: Boolean(${visibleControl(open)}), field: Boolean(${field("voucher")}), redeem: Boolean(${visibleControl(redeem)}), remove: Boolean(${visibleControl(remove)}) })`);
}

async function messageLike(tab, pattern) {
  await tab.until(`Eine Meldung wie ${pattern} steht da und wird angesagt`, `${SHOWN}.messages.some((message) => ${pattern}.test(message))`);
  return tab.evaluate(SHOWN);
}

async function voucherIsRedeemed(tab, lang = "de") {
  await tab.until("Der Code ist eingelöst, daneben steht „Entfernen“", `Boolean(${visibleControl(VOUCHER[lang].remove)})`);
  await tab.settle();
}

async function voucherIsRemoved(tab) {
  await tab.until("Die Zeile „Gutschein einlösen“ steht wieder da", `Boolean(${visibleControl(VOUCHER.de.open)})`);
  await tab.settle();
}

async function newSessionIsShown(tab) {
  await tab.until("Die Seite zeigt das Zahlungsfeld einer zweiten Sitzung", "window.__stripeAttrappe.paymentElements.length === 2");
  await shownOrder(tab);
}

const removeVoucher = (tab) => clickOnControl(tab, VOUCHER.de.remove);

async function stripeIsAsked(tab, times = 1) {
  await tab.until("Stripe prüft den Gutschein", `window.__stripeAttrappe.promotionRequests.length === ${times}`);
}

async function assertFocusIsVisible(tab) {
  const focused = await tab.evaluate(`(({ tagName, innerText }) => ({ tagName, innerText, shown: document.activeElement.checkVisibility() }))(document.activeElement)`);
  assert.ok(focused.shown && focused.tagName !== "BODY", `Der Fokus ist verloren, die Tastatur fängt oben auf der Seite neu an (Fokus auf: ${JSON.stringify(focused)})`);
}

describe("/app/bezahlen: Einen Gutscheincode eingeben", { skip: SKIP }, () => {
  test("Ohne Code steht nur die Zeile „Gutschein einlösen“ da, und die Eingabetaste öffnet das Feld mit dem Fokus darin", async () => {
    await atOrder({}, async ({ tab }) => {
      assert.deepEqual(await controlsShown(tab), { open: true, field: false, redeem: false, remove: false });
      await pressWithKeyboard(tab, VOUCHER.de.open);
      await tab.until("Der Fokus steht im Gutscheinfeld", `Boolean(${field("voucher")}) && document.activeElement === ${field("voucher")}`);
    });
  });

  for (const { what, given, lang, regular, code, card, today } of [
    { what: "Deutsch am Rechner", given: {}, lang: "de", regular: STARTER, code: HALF_OFF, card: HALF_OFF_CARD, today: /Heute 4,77 €/ },
    { what: "Englisch auf dem Handy (320 px)", given: { browserLanguage: "en-US", size: PHONE }, lang: "en", regular: STARTER_EN, code: discountedSession(HALF_OFF_FOR_THREE_MONTHS_EN), card: HALF_OFF_CARD_EN, today: /Today €4\.77/ },
  ]) {
    test(`${what}: Ein gültiger Code ändert alle Beträge ohne neue Sitzung, die Angaben bleiben, und statt des Feldes stehen der Code von Stripe und „Entfernen“ da`, async () => {
      await atOrder({ ...given, session: sessionOf(regular), promotionCodes: { MIDAS: code } }, async ({ tab, orders }) => {
        await fill(tab, COMPLETE);
        await tab.evaluate(`void (window.paymentFieldBefore = document.querySelector("main iframe"))`);
        await redeemVoucher(tab, "midas", lang);
        await voucherIsRedeemed(tab, lang);

        const seen = await tab.evaluate(SHOWN);
        assert.deepEqual(orderIn(seen).card, card);
        assert.match(orderIn(seen).sentence, today);
        assert.deepEqual(await controlsShown(tab, lang), { open: false, field: false, redeem: false, remove: true });
        assert.match(seen.messages.join(" "), /\bMIDAS\b/, "Der eingelöste Code wird nicht angesagt");
        assert.deepEqual(await inputs(tab), COMPLETE);
        assert.equal(await tab.evaluate("window.paymentFieldBefore.isConnected"), true, "Das Zahlungsfeld mit den Eingaben ist weg");
        assert.equal(orders.length, 1, "Der Server legt eine zweite Sitzung an");
        assert.ok(seen.overflow <= 0, `waagrechter Überlauf von ${seen.overflow} px`);
        await assertFocusIsVisible(tab);
      });
    });
  }

  test("Mit einem Code für dauerhaft 100 % steht überall 0,00 €, das Zahlungsfeld bleibt, und der Kauf geht durch", async () => {
    await atOrder({ promotionCodes: { MIDAS: ALL_FREE_FOREVER } }, async ({ tab }) => {
      await fill(tab, COMPLETE);
      await redeemVoucher(tab, "MIDAS");
      await voucherIsRedeemed(tab);
      const seen = await tab.evaluate(SHOWN);
      assert.deepEqual(orderIn(seen).card, ["Jeden Monat 0,00 €", "Setup-Gebühr, einmalig 0,00 €", "Heute 0,00 €"]);
      assert.equal(seen.paymentFields, 1);
      await buy(tab);
      assert.deepEqual(await paidTotals(tab), [amount("0,00 €").amount]);
    });
  });

  test("Die Eingabetaste im Gutscheinfeld löst nur den Code ein: Sie kauft nicht und bemängelt keine leeren Angaben", async () => {
    await atOrder({}, async ({ tab, readyRequests }) => {
      await typeVoucher(tab, "MIDAS");
      await tab.press("Enter");
      await voucherIsRedeemed(tab);
      assert.deepEqual(readyRequests, [], "Die Eingabetaste löst den Kauf aus");
      const marked = await tab.evaluate(`[...document.querySelectorAll('main [aria-invalid="true"]')].map(({ id }) => id)`);
      assert.deepEqual(marked, [], "Leere Angaben sind als Fehler markiert, obwohl niemand kaufen wollte");
    });
  });

  for (const { what, typed } of [
    { what: "Ein leeres Feld", typed: "" },
    { what: "Ein Feld nur mit Leerzeichen", typed: "   " },
  ]) {
    test(`${what} wird nicht bei Stripe geprüft`, async () => {
      await atOrder({}, async ({ tab }) => {
        await redeemVoucher(tab, typed);
        await tab.settle();
        assert.deepEqual((await seenByStripe(tab)).promotionRequests, []);
        assert.deepEqual(tab.scriptErrors, []);
      });
    });
  }

  test("Leerzeichen vor und nach dem Code stören nicht", async () => {
    await atOrder({}, async ({ tab }) => {
      await redeemVoucher(tab, "  MIDAS ");
      await voucherIsRedeemed(tab);
      assert.deepEqual(await cardOf(tab), HALF_OFF_CARD);
    });
  });
});

describe("/app/bezahlen: Einen Gutscheincode entfernen", { skip: SKIP }, () => {
  test("„Entfernen“ stellt die normalen Beträge und die Zeile „Gutschein einlösen“ wieder her, und gekauft wird zum normalen Preis", async () => {
    await atOrder({}, async ({ tab }) => {
      const before = orderIn(await tab.evaluate(SHOWN));
      await fill(tab, COMPLETE);
      await redeemVoucher(tab, "MIDAS");
      await voucherIsRedeemed(tab);
      await pressWithKeyboard(tab, VOUCHER.de.remove);
      await tab.until("Die Zeile „Gutschein einlösen“ steht wieder da", `Boolean(${visibleControl(VOUCHER.de.open)})`);
      await tab.settle();
      assert.deepEqual(orderIn(await tab.evaluate(SHOWN)), before);
      assert.deepEqual(await controlsShown(tab), { open: true, field: false, redeem: false, remove: false });
      await assertFocusIsVisible(tab);
      await buy(tab);
      assert.deepEqual(await paidTotals(tab), [STARTER.today.amount]);
    });
  });

  for (const { what, reply } of [
    { what: "Stripe meldet einen Fehler", reply: promotionRefused(null) },
    { what: "Die Verbindung zu Stripe bricht ab", reply: NO_ANSWER },
  ]) {
    test(`${what} beim Entfernen: Code und Rabatt bleiben, eine Meldung sagt es, und der nächste Versuch klappt`, async () => {
      await atOrder({}, async ({ tab, answerWith }) => {
        await redeemVoucher(tab, "MIDAS");
        await voucherIsRedeemed(tab);
        answerWith({ promotionReply: reply });
        await removeVoucher(tab);
        const seen = await messageLike(tab, NOT_REMOVED);
        assert.match(seen.text, /\bMIDAS\b/);
        assert.deepEqual(orderIn(seen).card, HALF_OFF_CARD);

        answerWith({ promotionReply: null });
        await removeVoucher(tab);
        await tab.until("Die Zeile „Gutschein einlösen“ steht wieder da", `Boolean(${visibleControl(VOUCHER.de.open)})`);
        assert.deepEqual(await cardOf(tab), REGULAR_CARD);
        assert.doesNotMatch((await tab.evaluate(SHOWN)).messages.join(" "), NOT_REMOVED, "Die alte Meldung steht noch da");
      });
    });
  }
});

describe("/app/bezahlen: Der Gutscheincode lässt sich nicht einlösen", { skip: SKIP }, () => {
  for (const { what, reply, browserLanguage, lang, regular, message } of [
    { what: "Stripe kennt den Code nicht (Deutsch)", reply: promotionRefused("invalidCode"), browserLanguage: "de-DE", lang: "de", regular: STARTER, message: NOT_VALID },
    { what: "Der Code gilt nicht für diesen Betrag (Englisch)", reply: promotionRefused("promotionCodeAmountInsufficient"), browserLanguage: "en-US", lang: "en", regular: STARTER_EN, message: /This voucher code is not valid/ },
  ]) {
    test(`${what}: Die Seite sagt in der Sprache des Kunden, dass er nicht gilt, der Code bleibt als fehlerhaft markiert stehen, und der Kauf zum normalen Preis geht`, async () => {
      await atOrder({ browserLanguage, session: sessionOf(regular), promotionReply: reply }, async ({ tab }) => {
        await fill(tab, COMPLETE);
        await redeemVoucher(tab, "MIDSA", lang);
        const { text } = await messageLike(tab, message);
        assert.ok(!text.includes(PROMOTION_REFUSAL), "Statt unserer Meldung steht der Text von Stripe da");
        assert.equal(await typedCode(tab), "MIDSA");
        assert.equal(await tab.evaluate(`${field("voucher")}.getAttribute("aria-invalid")`), "true");
        await buy(tab, lang);
        assert.deepEqual(await paidTotals(tab), [regular.today.amount]);
      });
    });
  }

  test("Nach einem Tippfehler lässt sich der Code berichtigen, und die Meldung verschwindet", async () => {
    await atOrder({}, async ({ tab }) => {
      await redeemVoucher(tab, "MIDSA");
      await messageLike(tab, NOT_VALID);
      await redeemVoucher(tab, "MIDAS");
      await voucherIsRedeemed(tab);
      const seen = await tab.evaluate(SHOWN);
      assert.deepEqual(orderIn(seen).card, HALF_OFF_CARD);
      assert.doesNotMatch(seen.text, NOT_VALID);
    });
  });

  for (const { what, reply } of [
    { what: "Stripe meldet einen Fehler ohne Aussage zum Code", reply: promotionRefused(null) },
    { what: "Die Verbindung zu Stripe bricht ab", reply: NO_ANSWER },
  ]) {
    test(`${what}: Die Seite sagt, dass sie nicht prüfen konnte, statt „gilt nicht“, und der Kauf zum normalen Preis geht`, async () => {
      await atOrder({ promotionReply: reply }, async ({ tab }) => {
        await fill(tab, COMPLETE);
        await redeemVoucher(tab, "MIDAS");
        const { text } = await messageLike(tab, NOT_CHECKED);
        assert.doesNotMatch(text, /gilt nicht/);
        assert.ok(!text.includes(PROMOTION_REFUSAL), "Statt unserer Meldung steht der Text von Stripe da");
        assert.equal(await typedCode(tab), "MIDAS");
        await buy(tab);
        assert.deepEqual(await paidTotals(tab), [STARTER.today.amount]);
      });
    });
  }
});

describe("/app/bezahlen: Stripe antwortet 10 Sekunden nicht auf den Gutschein", { skip: SKIP }, () => {
  test("Beim Einlösen: Es geht mit einer neuen Sitzung zum normalen Preis weiter, alle Angaben und der Code bleiben, und eine späte Antwort ändert nichts mehr", async () => {
    const late = Promise.withResolvers();
    await atOrder({ testuhr: true, promotionReply: late.promise }, async ({ tab, orders, answerWith }) => {
      await fill(tab, COMPLETE);
      answerWith({ checkout: NEW_SESSION });
      await redeemVoucher(tab, "MIDAS");
      await stripeIsAsked(tab);
      await uhrVorstellen(tab, JUST_BEFORE_THE_LIMIT_MS);
      assert.equal(orders.length, 1, "Die Seite gibt schon nach 9 Sekunden auf");
      await uhrVorstellen(tab, REST_OF_THE_LIMIT_MS);

      const { messages } = await tab.evaluate(SHOWN);
      assert.match(messages.join(" "), NOT_CHECKED);
      assert.match(messages.join(" "), ENTER_PAYMENT_AGAIN);
      assert.equal(orders.length, WITH_THE_NEW_SESSION, "Es gibt nicht genau eine neue Sitzung");
      assert.deepEqual(orderIn(await shownOrder(tab)).card, REGULAR_CARD);
      assert.deepEqual(await inputs(tab), COMPLETE);
      assert.equal(await typedCode(tab), "MIDAS");

      late.resolve(promotionAccepted(HALF_OFF));
      await tab.ruhe();
      assert.deepEqual(await cardOf(tab), REGULAR_CARD, "Die späte Antwort ändert den Betrag");
      await buy(tab);
      assert.deepEqual(await paidTotals(tab), [STARTER.today.amount]);
      assert.deepEqual((await seenByStripe(tab)).confirmedSecrets, [SECOND_SECRET]);
    });
  });

  test("Beim Entfernen: Eine neue Sitzung ohne Code zum normalen Preis steht da, mit der Bitte, das Zahlungsmittel noch einmal einzugeben", async () => {
    await atOrder({ testuhr: true }, async ({ tab, orders, answerWith }) => {
      await redeemVoucher(tab, "MIDAS");
      await voucherIsRedeemed(tab);
      answerWith({ promotionReply: new Promise(() => {}) });
      await removeVoucher(tab);
      await stripeIsAsked(tab, REDEEMED_AND_REMOVED);
      await uhrVorstellen(tab, JUST_BEFORE_THE_LIMIT_MS + REST_OF_THE_LIMIT_MS);

      assert.match((await tab.evaluate(SHOWN)).messages.join(" "), ENTER_PAYMENT_AGAIN);
      assert.equal(orders.length, WITH_THE_NEW_SESSION, "Es gibt nicht genau eine neue Sitzung");
      assert.deepEqual(orderIn(await shownOrder(tab)).card, REGULAR_CARD);
      assert.equal((await controlsShown(tab)).remove, false, "Der Code steht noch als eingelöst da");
    });
  });
});

describe("/app/bezahlen: Kaufen und Gutschein gleichzeitig", { skip: SKIP }, () => {
  async function buyWhileChecking(tab) {
    await fill(tab, COMPLETE);
    await redeemVoucher(tab, "MIDAS");
    await stripeIsAsked(tab);
    await buy(tab);
    await tab.settle();
    assert.deepEqual((await seenByStripe(tab)).confirmations, [], "Der Kauf wartet nicht, bis der Gutschein geprüft ist");
  }

  test("Der Code gilt, während der Kauf auf die Prüfung wartet: Es wird nicht bezahlt, eine Meldung sagt es, und der zweite Klick bezahlt den neuen Betrag", async () => {
    const check = Promise.withResolvers();
    await atOrder({ promotionReply: check.promise }, async ({ tab }) => {
      await buyWhileChecking(tab);
      check.resolve(promotionAccepted(HALF_OFF));
      const seen = await messageLike(tab, AMOUNT_CHANGED);
      assert.deepEqual((await seenByStripe(tab)).confirmations, [], "Bezahlt wird ein Betrag, den der Käufer beim Klick nicht gesehen hat");
      assert.deepEqual(orderIn(seen).card, HALF_OFF_CARD);
      await buy(tab);
      assert.deepEqual(await paidTotals(tab), [HALF_OFF_FOR_THREE_MONTHS.first.today.amount]);
    });
  });

  test("Der Code gilt nicht, während der Kauf auf die Prüfung wartet: Der Kauf geht mit dem ersten Klick zum gezeigten Preis durch", async () => {
    const check = Promise.withResolvers();
    await atOrder({ promotionReply: check.promise }, async ({ tab }) => {
      await buyWhileChecking(tab);
      check.resolve(promotionRefused("invalidCode"));
      assert.deepEqual(await paidTotals(tab), [STARTER.today.amount]);
    });
  });

  test("Stripe antwortet 10 Sekunden nicht, während der Kauf auf die Prüfung wartet: Es wird nicht bezahlt, eine Meldung sagt es, und der nächste Klick kauft zum normalen Preis", async () => {
    await atOrder({ testuhr: true, promotionReply: new Promise(() => {}) }, async ({ tab }) => {
      await buyWhileChecking(tab);
      await uhrVorstellen(tab, JUST_BEFORE_THE_LIMIT_MS + REST_OF_THE_LIMIT_MS);
      const { messages } = await tab.evaluate(SHOWN);
      assert.match(messages.join(" "), NOT_CHECKED);
      assert.match(messages.join(" "), ENTER_PAYMENT_AGAIN);
      assert.deepEqual((await seenByStripe(tab)).confirmations, [], "Gekauft wird, obwohl das Zahlungsmittel neu einzugeben ist");
      assert.equal(await tab.evaluate(`${buyButton("de")}?.disabled`), false, "Der Kaufknopf bleibt gesperrt");
      await buy(tab);
      assert.deepEqual(await paidTotals(tab), [STARTER.today.amount]);
    });
  });

  async function whilePurchaseRuns({ tab, answerWith }, attempt) {
    const { promotionRequests: before } = await seenByStripe(tab);
    const purchase = Promise.withResolvers();
    answerWith({ ready: purchase.promise });
    await buy(tab);
    await tab.until("Der Kaufknopf ist gesperrt, der Kauf läuft", `${buyButton("de")}?.disabled === true`);
    await attempt();
    await tab.settle();
    assert.deepEqual((await seenByStripe(tab)).promotionRequests, before, "Während der Kauf läuft, geht ein Gutschein an Stripe");
    purchase.resolve(json(HTTP.unavailable, {}));
    await tab.until("Der Kauf ist gescheitert, der Kaufknopf ist wieder frei", `${buyButton("de")}?.disabled === false`);
  }

  test("Während ein Kauf läuft, lässt sich kein Code einlösen, weder mit Klick noch mit Eingabetaste; scheitert der Kauf, geht es wieder", async () => {
    await atOrder({}, async ({ tab, answerWith }) => {
      await fill(tab, COMPLETE);
      await typeVoucher(tab, "MIDAS");
      await whilePurchaseRuns({ tab, answerWith }, async () => {
        await tab.evaluate(`${field("voucher")}?.focus()`);
        await tab.press("Enter");
        await tab.evaluate(`${visibleControl(VOUCHER.de.redeem)}?.click()`);
      });
      await redeemVoucher(tab, "MIDAS");
      await voucherIsRedeemed(tab);
      assert.deepEqual(await cardOf(tab), HALF_OFF_CARD);
    });
  });

  test("Während ein Kauf läuft, lässt sich der Code nicht entfernen; scheitert der Kauf, geht es wieder", async () => {
    await atOrder({}, async ({ tab, answerWith }) => {
      await fill(tab, COMPLETE);
      await redeemVoucher(tab, "MIDAS");
      await voucherIsRedeemed(tab);
      await whilePurchaseRuns({ tab, answerWith }, () => tab.evaluate(`${visibleControl(VOUCHER.de.remove)}?.click()`));
      await removeVoucher(tab);
      await tab.until("Die Zeile „Gutschein einlösen“ steht wieder da", `Boolean(${visibleControl(VOUCHER.de.open)})`);
      assert.deepEqual(await cardOf(tab), REGULAR_CARD);
    });
  });
});

describe("/app/bezahlen: Der Gutscheincode steht im Link", { skip: SKIP }, () => {
  test("Ein gültiger Code ist beim Öffnen eingelöst: Bis Stripe ihn geprüft hat, steht „Einen Moment …“ da, und der erste gezeigte Preis ist schon der mit Rabatt", async () => {
    const check = Promise.withResolvers();
    await visit({ search: STARTER_WITH_CODE, promotionCodes: { MIDAS: HALF_OFF }, promotionReply: check.promise }, async ({ tab, orders }) => {
      await stripeIsAsked(tab);
      await tab.settle();
      const waiting = await tab.evaluate(SHOWN);
      assert.match(waiting.text, /Einen Moment/);
      assertNoOrder(waiting);

      check.resolve(promotionAccepted(HALF_OFF));
      const seen = await shownOrder(tab);
      assert.deepEqual(orderIn(seen).card, HALF_OFF_CARD);
      assert.match(seen.messages.join(" "), /\bMIDAS\b/, "Der eingelöste Code steht nicht da");
      assert.deepEqual(await controlsShown(tab), { open: false, field: false, redeem: false, remove: true });
      assert.equal(orders.length, 1, "Der Server legt eine zweite Sitzung an");
      await fill(tab, COMPLETE);
      await buy(tab);
      assert.deepEqual(await paidTotals(tab), [HALF_OFF_FOR_THREE_MONTHS.first.today.amount]);
    });
  });

  for (const { what, reply, message, marked } of [
    { what: "Stripe kennt den Code nicht", reply: promotionRefused("invalidCode"), message: NOT_VALID, marked: "true" },
    { what: "Stripe kann den Code gerade nicht prüfen", reply: promotionRefused(null), message: NOT_CHECKED, marked: "false" },
  ]) {
    test(`${what}: Der normale Preis und die passende Meldung stehen da, das Feld ist mit dem Code offen, und der Kauf geht`, async () => {
      await visit({ search: STARTER_WITH_CODE, promotionReply: reply }, async ({ tab }) => {
        await shownOrder(tab);
        const seen = await messageLike(tab, message);
        assert.deepEqual(orderIn(seen).card, REGULAR_CARD);
        assert.equal(await typedCode(tab), "MIDAS");
        assert.equal(await tab.evaluate(`${field("voucher")}.getAttribute("aria-invalid")`), marked);
        await fill(tab, COMPLETE);
        await buy(tab);
        assert.deepEqual(await paidTotals(tab), [STARTER.today.amount]);
      });
    });
  }

  test("Ein leerer Code im Link stört nicht: Der normale Preis steht da, ohne Meldung und ohne offenes Feld", async () => {
    await visit({ search: "?tarif=starter&gutschein=%20" }, async ({ tab }) => {
      const seen = await shownOrder(tab);
      assert.deepEqual(orderIn(seen).card, REGULAR_CARD);
      assert.deepEqual(seen.messages, []);
      assert.deepEqual(await controlsShown(tab), { open: true, field: false, redeem: false, remove: false });
      assert.deepEqual((await seenByStripe(tab)).promotionRequests, []);
    });
  });

  test("Stripe antwortet 10 Sekunden nicht: Mit genau einer neuen Sitzung geht es zum normalen Preis weiter, der Code bleibt im Feld, und eine späte Antwort ändert nichts mehr", async () => {
    const late = Promise.withResolvers();
    await visit({ search: STARTER_WITH_CODE, testuhr: true, promotionReply: late.promise }, async ({ tab, orders, answerWith }) => {
      await tab.ruhe();
      assert.deepEqual((await seenByStripe(tab)).promotionRequests, ["MIDAS"], "Der Code aus dem Link wird beim Öffnen nicht bei Stripe geprüft");
      answerWith({ checkout: NEW_SESSION });
      await uhrVorstellen(tab, JUST_BEFORE_THE_LIMIT_MS);
      assertNoOrder(await tab.evaluate(SHOWN));
      await uhrVorstellen(tab, REST_OF_THE_LIMIT_MS);

      const seen = await shownOrder(tab);
      assert.deepEqual(orderIn(seen).card, REGULAR_CARD);
      assert.match(seen.messages.join(" "), NOT_CHECKED);
      assert.equal(await typedCode(tab), "MIDAS");

      late.resolve(promotionAccepted(HALF_OFF));
      await uhrVorstellen(tab, JUST_BEFORE_THE_LIMIT_MS + REST_OF_THE_LIMIT_MS);
      assert.deepEqual(await cardOf(tab), REGULAR_CARD, "Die späte Antwort ändert den Betrag");
      assert.equal(orders.length, WITH_THE_NEW_SESSION, "Es gibt nicht genau eine neue Sitzung");
      await fill(tab, COMPLETE);
      await buy(tab);
      assert.deepEqual(await paidTotals(tab), [STARTER.today.amount]);
      assert.deepEqual((await seenByStripe(tab)).confirmedSecrets, [SECOND_SECRET]);
    });
  });
});

describe("/app/bezahlen: Der Gutschein beim Neuladen der Seite", { skip: SKIP }, () => {
  test("Ein im Feld eingelöster Code ist nach dem Neuladen weiter eingelöst, und der gewählte Tarif bleibt", async () => {
    await atOrder({}, async ({ tab, orders }) => {
      await redeemVoucher(tab, "MIDAS");
      await voucherIsRedeemed(tab);
      await tab.reload();
      assert.deepEqual(orderIn(await shownOrder(tab)).card, HALF_OFF_CARD);
      assert.deepEqual(orders.map(({ body }) => body.plan), ["starter", "starter"]);
    });
  });

  test("Ein entfernter Code aus dem Link bleibt nach dem Neuladen weg", async () => {
    await atOrder({ search: STARTER_WITH_CODE }, async ({ tab }) => {
      await voucherIsRedeemed(tab);
      await removeVoucher(tab);
      await voucherIsRemoved(tab);
      await tab.reload();
      assert.deepEqual(orderIn(await shownOrder(tab)).card, REGULAR_CARD);
      assert.deepEqual(await controlsShown(tab), { open: true, field: false, redeem: false, remove: false });
    });
  });
});

describe("/app/bezahlen: Die Sitzung ist beim Kaufen abgelaufen, ein Gutschein war eingelöst", { skip: SKIP }, () => {
  async function buyInExpiredSession({ tab, answerWith }) {
    await fill(tab, COMPLETE);
    answerWith({ checkout: NEW_SESSION });
    await endSessionAtStripe(tab);
    await buy(tab);
    await newSessionIsShown(tab);
    const seen = await messageLike(tab, ENTER_PAYMENT_AGAIN);
    assert.deepEqual((await seenByStripe(tab)).confirmations, [], "Ohne neuen Klick wird bezahlt");
    return seen;
  }

  async function assertNextClickPays(tab, total) {
    await buy(tab);
    assert.deepEqual(await paidTotals(tab), [total.amount]);
    assert.deepEqual((await seenByStripe(tab)).confirmedSecrets, [SECOND_SECRET]);
  }

  for (const { what, search, redeem } of [
    { what: "aus dem Link", search: STARTER_WITH_CODE, redeem: () => {} },
    { what: "aus dem Feld", search: STARTER_SEARCH, redeem: (tab) => redeemVoucher(tab, "MIDAS") },
  ]) {
    test(`Ein Code ${what} ist in der neuen Sitzung wieder eingelöst, und der nächste Klick bezahlt den Preis mit Rabatt`, async () => {
      await atOrder({ search, ready: FIRST_SESSION_EXPIRED }, async (visitor) => {
        const { tab } = visitor;
        await redeem(tab);
        await voucherIsRedeemed(tab);
        assert.deepEqual(orderIn(await buyInExpiredSession(visitor)).card, HALF_OFF_CARD);
        await assertNextClickPays(tab, HALF_OFF_FOR_THREE_MONTHS.first.today);
      });
    });
  }

  test("Ein entfernter Code kommt in der neuen Sitzung nicht wieder", async () => {
    await atOrder({ search: STARTER_WITH_CODE, ready: FIRST_SESSION_EXPIRED }, async (visitor) => {
      const { tab } = visitor;
      await voucherIsRedeemed(tab);
      await removeVoucher(tab);
      await voucherIsRemoved(tab);
      assert.deepEqual(orderIn(await buyInExpiredSession(visitor)).card, REGULAR_CARD);
      await assertNextClickPays(tab, STARTER.today);
    });
  });

  test("Der Code gilt in der neuen Sitzung nicht mehr: Der normale Preis steht da, eine Meldung nennt den Gutschein, und erst ein neuer Klick kauft", async () => {
    await atOrder({ ready: FIRST_SESSION_EXPIRED }, async (visitor) => {
      const { tab, answerWith } = visitor;
      await redeemVoucher(tab, "MIDAS");
      await voucherIsRedeemed(tab);
      answerWith({ promotionReply: promotionRefused("invalidCode") });
      const seen = await buyInExpiredSession(visitor);
      assert.deepEqual(orderIn(seen).card, REGULAR_CARD);
      assert.match(seen.messages.join(" "), NOT_VALID);
      assert.equal(await typedCode(tab), "MIDAS");
      await assertNextClickPays(tab, STARTER.today);
    });
  });
});

describe("/app/bezahlen: Die Sitzung ist beim Einlösen oder Entfernen schon beendet", { skip: SKIP }, () => {
  test("Beim Einlösen: In einer neuen Sitzung ist der Code eingelöst, die Angaben bleiben, und der Kauf geht mit Rabatt durch", async () => {
    await atOrder({}, async ({ tab, orders, answerWith }) => {
      await fill(tab, COMPLETE);
      answerWith({ checkout: NEW_SESSION });
      await endSessionAtStripe(tab);
      await redeemVoucher(tab, "MIDAS");
      await newSessionIsShown(tab);
      const seen = await messageLike(tab, ENTER_PAYMENT_AGAIN);
      assert.deepEqual(orderIn(seen).card, HALF_OFF_CARD);
      assert.doesNotMatch(seen.text, NOT_CHECKED);
      assert.deepEqual(await inputs(tab), COMPLETE);
      await assertFocusIsVisible(tab);
      assert.equal(orders.length, WITH_THE_NEW_SESSION, "Es gibt nicht genau eine neue Sitzung");
      await buy(tab);
      assert.deepEqual(await paidTotals(tab), [HALF_OFF_FOR_THREE_MONTHS.first.today.amount]);
      assert.deepEqual((await seenByStripe(tab)).confirmedSecrets, [SECOND_SECRET]);
    });
  });

  test("Beim Entfernen: Eine neue Sitzung ohne Code zum normalen Preis steht da", async () => {
    await atOrder({}, async ({ tab, orders, answerWith }) => {
      await redeemVoucher(tab, "MIDAS");
      await voucherIsRedeemed(tab);
      answerWith({ checkout: NEW_SESSION });
      await endSessionAtStripe(tab);
      await removeVoucher(tab);
      await newSessionIsShown(tab);
      const seen = await messageLike(tab, ENTER_PAYMENT_AGAIN);
      assert.deepEqual(orderIn(seen).card, REGULAR_CARD);
      assert.doesNotMatch(seen.text, NOT_REMOVED);
      assert.equal((await controlsShown(tab)).remove, false, "Der Code steht noch als eingelöst da");
      await assertFocusIsVisible(tab);
      assert.equal(orders.length, WITH_THE_NEW_SESSION, "Es gibt nicht genau eine neue Sitzung");
    });
  });

  test("Ist auch die neue Sitzung schon beendet, hört die Seite nach einem Versuch auf und sagt, dass sie den Gutschein nicht prüfen konnte", async () => {
    await atOrder({}, async ({ tab, orders }) => {
      await endSessionAtStripe(tab);
      await redeemVoucher(tab, "MIDAS");
      await newSessionIsShown(tab);
      const seen = await messageLike(tab, NOT_CHECKED);
      assert.deepEqual(orderIn(seen).card, REGULAR_CARD);
      assert.equal(await typedCode(tab), "MIDAS");
      assert.equal(orders.length, WITH_THE_NEW_SESSION, "Je Klick darf es höchstens eine neue Sitzung geben");
    });
  });

  test("Bei einem gewöhnlichen Fehler von Stripe bleibt die Sitzung, und das Zahlungsmittel muss nicht noch einmal eingegeben werden", async () => {
    await atOrder({ promotionReply: promotionRefused(null) }, async ({ tab, orders }) => {
      await tab.evaluate(`void (window.paymentFieldBefore = document.querySelector("main iframe"))`);
      await redeemVoucher(tab, "MIDAS");
      const { text } = await messageLike(tab, NOT_CHECKED);
      await tab.settle();
      assert.doesNotMatch(text, ENTER_PAYMENT_AGAIN);
      assert.equal(await tab.evaluate("window.paymentFieldBefore.isConnected"), true, "Das Zahlungsfeld mit den Eingaben ist weg");
      assert.equal(orders.length, 1, "Der Server legt eine zweite Sitzung an");
    });
  });
});

describe("/app/bezahlen: Der Gutschein beim Anmelden", { skip: SKIP }, () => {
  async function signInTargets(tab) {
    const { links } = await tab.evaluate(SHOWN);
    const targets = links.map(({ href }) => new URL(href));
    return targets.filter(({ pathname }) => pathname === "/auth/login").map(({ pathname, search }) => pathname + search);
  }

  test("Ein im Feld eingelöster Code steht im Verweis „Anmelden“, nach „Entfernen“ nicht mehr", async () => {
    await atOrder({}, async ({ tab }) => {
      assert.deepEqual(await signInTargets(tab), ["/auth/login?tarif=starter"]);
      await redeemVoucher(tab, "MIDAS");
      await voucherIsRedeemed(tab);
      assert.deepEqual(await signInTargets(tab), ["/auth/login?tarif=starter&gutschein=MIDAS"]);
      await removeVoucher(tab);
      await voucherIsRemoved(tab);
      assert.deepEqual(await signInTargets(tab), ["/auth/login?tarif=starter"]);
    });
  });

  test("Zur E-Mail gibt es schon ein Konto: „Anmelden und weiter“ nimmt Tarif und Code aus dem Link mit", async () => {
    await atOrder({ search: STARTER_WITH_CODE, ready: ACCOUNT_EXISTS }, async ({ tab }) => {
      await fill(tab, COMPLETE);
      await buy(tab);
      await messageLike(tab, /schon ein Konto/);
      await pressWithKeyboard(tab, /^Anmelden und weiter$/);
      await tab.until("Der Browser geht zur Anmeldung", `location.pathname === "/auth/login"`);
      assert.equal(await tab.evaluate("location.search"), "?tarif=starter&gutschein=MIDAS");
    });
  });

  test("Ein Code aus dem Link, der nicht gilt, steht nicht im Verweis „Anmelden“", async () => {
    await atOrder({ search: STARTER_WITH_CODE, promotionReply: promotionRefused("invalidCode") }, async ({ tab }) => {
      await messageLike(tab, NOT_VALID);
      assert.deepEqual(await signInTargets(tab), ["/auth/login?tarif=starter"]);
    });
  });
});

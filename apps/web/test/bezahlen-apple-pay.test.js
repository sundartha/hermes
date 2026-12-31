import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import {
  ACCOUNT_EXISTS,
  BUY,
  CONSENT,
  DESKTOP,
  EMAIL,
  HALF_OFF_FOR_THREE_MONTHS,
  HTTP,
  KASSE,
  NAME,
  OTHER_ACCOUNT,
  PHONE,
  READY_TO_PAY,
  RETURN_URL,
  RUNNING_SUBSCRIPTION,
  SHOWN,
  SKIP,
  STARTER,
  STARTER_EN,
  VOUCHER,
  WITHOUT_SUBSCRIPTION,
  assertAmounts,
  assertNothingSent,
  buy,
  buyButton,
  checkoutReady,
  clickOnControl,
  confirmedPurchases,
  discountedSession,
  field,
  fill,
  json,
  paymentPage,
  redeemVoucher,
  sessionOf,
  shownManagement,
  shownOrder,
  visibleControl,
  wordsAtField,
} from "./bezahlseite.js";
import { RESTORED_FROM_CACHE } from "./neuer-kundenbereich-im-browser.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";
import {
  APPLE_PAY_BUTTONS,
  STRIPE_CONFIRMATION,
  amount,
  applePayAtStripe,
  applePaySheet,
  applePaySheetIs,
  cancelApplePay,
  cardAtStripe,
  changeAtStripe,
  clickApplePay,
  confirmInApplePay,
  declineAtStripe,
  endSessionAtStripe,
  failApplePayButton,
  noExpressPaymentAtStripe,
  promotionAccepted,
  seenByStripe,
} from "./stripe-attrappe.js";

const COMPLETE = { name: NAME, email: EMAIL, consent: true };
const ACCOUNT_EMAIL = "konto@kunde.example";
const SIGNED_IN = Object.freeze({ subscription: WITHOUT_SUBSCRIPTION, checkout: checkoutReady(ACCOUNT_EMAIL) });
const HALF_WINDOW = Object.freeze({ width: 800, height: 900 });
const OR = Object.freeze({ de: "oder", en: "or" });
const MIN_TOUCH_PX = 44;
const STRIPE_SHADOW_PX = 4;
const VOUCHER_LIMIT_MS = 10_000;
const MOST_TRIES = 100;
const DECLINED = "Deine Karte wurde abgelehnt (Wortlaut von Stripe).";
const AMOUNT_CHANGED = "Der Betrag hat sich geändert. Bitte prüf ihn und klick noch einmal.";
const NOT_WORKED = "Das hat nicht geklappt. Bitte versuch es noch einmal.";
const SECOND_KASSE = "cs_test_zweite";
const SECOND_SECRET = `${SECOND_KASSE}_secret_attrappe`;
const NEW_SESSION = checkoutReady(null, { kasse: SECOND_KASSE });
const CHECKOUT_EXPIRED = json(HTTP.conflict, { error: "checkout_expired" });
const NEW_AMOUNTS = { month: amount("5,15 €"), setup: amount("2,24 €"), today: amount("7,39 €") };
const HALF_OFF = discountedSession(HALF_OFF_FOR_THREE_MONTHS);

const visit = paymentPage();

function applePayArea({ buttons, word, shadowPx }) {
  const BOTH_SIDES = 2;
  const isShown = (element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && element.getBoundingClientRect().height > 0;
  const button = buttons.filter(isShown).map((frame) => {
    const box = frame.getBoundingClientRect();
    return { left: Math.round(box.left + shadowPx), right: Math.round(box.right - shadowPx), top: Math.round(box.top + shadowPx), height: Math.round(box.height - BOTH_SIDES * shadowPx) };
  });
  const words = [...document.querySelectorAll("main *")]
    .filter((element) => element.children.length === 0 && element.textContent.trim() === word && isShown(element))
    .map((element) => Math.round(element.getBoundingClientRect().top));
  return { buttons: button, words };
}
const areaOf = (lang) => `(${applePayArea})({ buttons: ${APPLE_PAY_BUTTONS}, word: ${JSON.stringify(OR[lang])}, shadowPx: ${STRIPE_SHADOW_PX} })`;

const applePayIsShown = (tab, lang = "de") => tab.until(`Unter dem Kaufknopf stehen „${OR[lang]}“ und genau ein Apple-Pay-Knopf`, `(({ buttons, words }) => buttons.length === 1 && words.length === 1)(${areaOf(lang)})`);
const applePayIsGone = (tab) => tab.until("Apple-Pay-Knopf und „oder“ sind weg", `(({ buttons, words }) => buttons.length === 0 && words.length === 0)(${areaOf("de")})`);

const withApplePay = ({ lang = "de", ...given }, check) =>
  visit({ search: "?tarif=starter", reducedMotion: true, ...given }, async (visitor) => {
    await shownOrder(visitor.tab);
    await visitor.tab.settle();
    const { expressElements } = await seenByStripe(visitor.tab);
    assert.equal(expressElements.length, 1, "Anzahl der Apple-Pay-Knöpfe, die die Seite bei Stripe anlegt");
    await applePayAtStripe(visitor.tab, { available: true });
    await applePayIsShown(visitor.tab, lang);
    await check(visitor);
  });

async function openApplePay(tab) {
  assert.equal(await clickApplePay(tab), "open", "Apple Pay öffnet sich trotz vollständiger Angaben nicht");
}

async function payWithApplePay(tab) {
  await openApplePay(tab);
  await confirmInApplePay(tab);
}

const messagesInclude = (tab, message) => tab.until(`„${message}“ steht da`, `${SHOWN}.text.includes(${JSON.stringify(message)})`);

async function arrivesAtServer(tab, requests) {
  for (let tries = 0; requests.length === 0 && tries < MOST_TRIES; tries += 1) await tab.settle();
  assert.equal(requests.length, 1, "Der Kauf kommt nicht genau einmal beim Server an");
}

const reachableByMouse = (element) => `((element) => {
  element?.scrollIntoView({ block: "center", behavior: "instant" });
  const { left, top, width, height } = element?.getBoundingClientRect() ?? {};
  return Boolean(element) && document.elementFromPoint(left + width / 2, top + height / 2) === element;
})(${element})`;

const usableControls = `({
  buy: ${buyButton("de")}?.matches(":enabled") ?? false,
  applePay: ${reachableByMouse(`${APPLE_PAY_BUTTONS}[0]`)},
  voucher: ${visibleControl(VOUCHER.de.open)}?.matches(":enabled") ?? false,
  otherAccount: ${visibleControl(OTHER_ACCOUNT.de)}?.matches(":enabled") ?? false,
})`;
const ALL_FREE = { buy: true, applePay: true, voucher: true, otherAccount: true };
const ALL_LOCKED = { buy: false, applePay: false, voucher: false, otherAccount: false };

async function becomeFree(tab) {
  await tab.until("Der Kaufknopf ist wieder frei", `${buyButton("de")}?.disabled === false`);
  await tab.settle();
}

const byCard = (more) => ({ email: EMAIL, name: NAME, billingAddress: null, total: STARTER.today.amount, serverUpdates: ["success"], ...more });
const byApplePay = (more) => byCard({ paidWith: "apple_pay", ...more });

async function assertNotPaid(tab) {
  await tab.settle();
  assert.deepEqual((await seenByStripe(tab)).confirmations, [], "Bei Stripe wird trotzdem bezahlt");
}

describe("/app/bezahlen mit Apple Pay: Der Knopf steht da, wenn das Gerät Apple Pay kann", { skip: SKIP }, () => {
  for (const { what, lang, given } of [
    { what: "Deutsch am Rechner", lang: "de", given: { size: DESKTOP } },
    { what: "Englisch am Rechner", lang: "en", given: { size: DESKTOP, browserLanguage: "en-US" } },
    { what: "Deutsch im halben Fenster (800 px)", lang: "de", given: { size: HALF_WINDOW } },
    { what: "Englisch auf dem Handy (320 px)", lang: "en", given: { size: PHONE, browserLanguage: "en-US" } },
    { what: "Deutsch auf dem Handy (320 px)", lang: "de", given: { size: PHONE } },
  ]) {
    test(`${what}: Unter „${BUY[lang]}“ stehen „${OR[lang]}“ und ein Apple-Pay-Knopf, so breit wie der Kaufknopf, hoch genug für den Finger, und nichts ragt über den Rand`, async () => {
      await withApplePay({ lang, ...given }, async ({ tab }) => {
        await tab.settle();
        const { buttons: [applePay], words: [word] } = await tab.evaluate(areaOf(lang));
        const kaufknopf = await tab.evaluate(`(({ left, right, bottom }) => ({ left: Math.round(left), right: Math.round(right), bottom: Math.round(bottom) }))(${buyButton(lang)}.getBoundingClientRect())`);
        assert.ok(word >= kaufknopf.bottom, `„${OR[lang]}“ (oben bei ${word} px) steht nicht unter dem Kaufknopf (unten bei ${kaufknopf.bottom} px)`);
        assert.ok(applePay.top > word, `Apple Pay (oben bei ${applePay.top} px) steht nicht unter „${OR[lang]}“ (oben bei ${word} px)`);
        assert.deepEqual({ left: applePay.left, right: applePay.right }, { left: kaufknopf.left, right: kaufknopf.right }, "Apple Pay ist nicht so breit wie der Kaufknopf");
        assert.ok(applePay.height >= MIN_TOUCH_PX, `Apple Pay ist nur ${applePay.height} px hoch, nötig sind ${MIN_TOUCH_PX} px`);
        const { overflow } = await tab.evaluate(SHOWN);
        assert.ok(overflow <= 0, `waagrechter Überlauf von ${overflow} px`);
      });
    });
  }

  for (const { what, report } of [
    { what: "Stripe hat für dieses Gerät gar keinen Knopf", report: noExpressPaymentAtStripe },
    { what: "Das Gerät kann kein Apple Pay", report: (tab) => applePayAtStripe(tab, { available: false }) },
    { what: "Der Apple-Pay-Knopf lädt nicht", report: failApplePayButton },
  ]) {
    test(`${what}: Knopf und „oder“ verschwinden, unter dem Kaufknopf bleibt keine Lücke, und der Kauf mit Karte geht`, async () => {
      await withApplePay({}, async ({ tab }) => {
        await report(tab);
        await applePayIsGone(tab);
        const gap = await tab.evaluate(`Math.round(${buyButton("de")}.form.getBoundingClientRect().bottom - ${buyButton("de")}.getBoundingClientRect().bottom)`);
        assert.equal(gap, 0, "Unter dem Kaufknopf bleibt eine Lücke");
        await fill(tab, COMPLETE);
        await buy(tab);
        assert.deepEqual(await confirmedPurchases(tab), [byCard()]);
      });
    });
  }

  test("Kann das Gerät Apple Pay erst wieder, während die Seite offen ist, erscheint der Knopf wieder", async () => {
    await withApplePay({}, async ({ tab }) => {
      await applePayAtStripe(tab, { available: false });
      await applePayIsGone(tab);
      await applePayAtStripe(tab, { available: true });
      await applePayIsShown(tab);
    });
  });

  test("Der eigene Knopf bietet nur Apple Pay zum Kaufen an, und im Zahlungsfeld erscheinen weder Apple Pay noch Google Pay noch Link", async () => {
    await withApplePay({}, async ({ tab }) => {
      const { expressElements, paymentElements } = await seenByStripe(tab);
      assert.deepEqual(
        expressElements.map(({ paymentMethods, buttonType }) => ({ paymentMethods, applePayButton: buttonType?.applePay })),
        [{ paymentMethods: { applePay: "always", amazonPay: "never", googlePay: "never", klarna: "never", link: "never", paypal: "never" }, applePayButton: "buy" }],
      );
      assert.deepEqual(paymentElements.map(({ wallets }) => wallets), [{ applePay: "never", googlePay: "never", link: "never" }]);
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Es fehlen noch Angaben", { skip: SKIP }, () => {
  for (const { what, given, missing } of [
    { what: "Alles fehlt", given: {}, missing: "name" },
    { what: "Der Name besteht nur aus Leerzeichen", given: { name: "   ", email: EMAIL, consent: true }, missing: "name" },
    { what: "Die E-Mail fehlt", given: { name: NAME, consent: true }, missing: "email" },
    { what: "Die E-Mail ist ungültig", given: { name: NAME, email: "max.kunde.example", consent: true }, missing: "email" },
    { what: "Der Haken fehlt", given: { name: NAME, email: EMAIL }, missing: "consent" },
  ]) {
    test(`${what}: Apple Pay öffnet nicht, Fokus und Hinweis stehen wie beim Kaufknopf am ersten fehlenden Feld, nichts geht hinaus, und nichts bleibt gesperrt`, async () => {
      await withApplePay({}, async ({ tab, readyRequests }) => {
        await fill(tab, given);
        const before = await tab.evaluate(wordsAtField(missing));
        assert.equal(await clickApplePay(tab), "rejected", "Apple Pay öffnet sich, obwohl Angaben fehlen");
        assert.equal(await tab.evaluate(`document.activeElement === ${field(missing)}`), true, `Das Feld ${missing} hat nicht den Fokus`);
        const afterApplePay = await tab.evaluate(wordsAtField(missing));
        assert.ok(afterApplePay.length > before.length, `Am Feld ${missing} steht kein Hinweis (gesehen: „${afterApplePay}“)`);
        await assertNothingSent({ tab, readyRequests });
        assert.equal(await tab.evaluate(`${buyButton("de")}.disabled`), false, "Der Kaufknopf bleibt gesperrt");

        await buy(tab);
        assert.equal(await tab.evaluate(wordsAtField(missing)), afterApplePay, "Der Kaufknopf gibt einen anderen Hinweis als Apple Pay");
      });
    });
  }

  test("Nach dem Ausfüllen öffnet derselbe Knopf Apple Pay", async () => {
    await withApplePay({}, async ({ tab }) => {
      assert.equal(await clickApplePay(tab), "rejected");
      await fill(tab, COMPLETE);
      await openApplePay(tab);
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Kaufen", { skip: SKIP }, () => {
  test("Ein Klick mit vollständigen Angaben öffnet Apple Pay, und bis zur Bestätigung geht keine einzige Anfrage hinaus", async () => {
    await withApplePay({}, async ({ tab }) => {
      await fill(tab, COMPLETE);
      await tab.settle();
      const before = [...tab.requests];
      await tab.clickOn("Apple-Pay-Knopf", `${APPLE_PAY_BUTTONS}[0]`);
      await applePaySheetIs(tab, "open");
      await tab.settle();
      assert.deepEqual(tab.requests.slice(before.length), [], "Vor der Bestätigung geht schon etwas hinaus");
    });
  });

  test("Mit der Tastatur: Nach dem Kaufknopf kommt mit der Tabulatortaste der Apple-Pay-Knopf, und die Eingabetaste öffnet Apple Pay", async () => {
    await withApplePay({}, async ({ tab }) => {
      await fill(tab, COMPLETE);
      await tab.evaluate(`${buyButton("de")}.focus()`);
      await tab.press("Tab");
      assert.equal(await tab.evaluate(`document.activeElement === ${APPLE_PAY_BUTTONS}[0]`), true, "Nach dem Kaufknopf hat nicht Apple Pay den Fokus");
      await tab.press("Enter");
      await applePaySheetIs(tab, "open");
    });
  });

  for (const { who, given, lang, filled, email, purchase } of [
    { who: "Besucher ohne Konto (de)", given: {}, lang: "de", filled: COMPLETE, email: EMAIL, purchase: byApplePay() },
    {
      who: "Besucher ohne Konto (en)",
      given: { browserLanguage: "en-US", session: sessionOf(STARTER_EN) },
      lang: "en",
      filled: COMPLETE,
      email: EMAIL,
      purchase: byApplePay({ total: STARTER_EN.today.amount }),
    },
    { who: "Angemeldeter Kunde ohne Abo", given: SIGNED_IN, lang: "de", filled: { consent: true }, email: ACCOUNT_EMAIL, purchase: byApplePay({ email: ACCOUNT_EMAIL, name: null }) },
  ]) {
    test(`${who}: Bei leerem Kartenfeld hält der Server erst die Zustimmung fest, dann bekommt Stripe genau eine Bestätigung über den gezeigten Betrag`, async () => {
      await withApplePay({ lang, ...given }, async ({ tab, readyRequests }) => {
        await cardAtStripe(tab, { complete: false });
        await fill(tab, filled);
        await payWithApplePay(tab);
        assert.deepEqual(await confirmedPurchases(tab), [purchase]);
        assert.deepEqual(readyRequests, [{ method: "POST", body: { kasse: KASSE, email, sprache: lang, zustimmung: { fassung: CONSENT.fassung } } }]);
        assert.equal(await applePaySheet(tab), "processing", "Die Seite meldet Apple Pay einen Fehler, obwohl die Zahlung läuft");
        assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
      });
    });
  }
});

describe("/app/bezahlen mit Apple Pay: Der Server lehnt vor dem Bezahlen ab", { skip: SKIP }, () => {
  for (const { what, ready, message } of [
    { what: "Zur E-Mail gibt es schon ein Konto", ready: ACCOUNT_EXISTS, message: "Zu dieser E-Mail gibt es schon ein Konto. Abgebucht wurde nichts." },
    {
      what: "Der Zustimmungstext ist veraltet",
      ready: json(HTTP.conflict, { error: "consent_outdated", zustimmung: { text: "Neuer Wortlaut der Zustimmung vom Server.", fassung: "fedcba9876543210" } }),
      message: "Der Zustimmungstext hat sich geändert. Bitte lies ihn und setz den Haken neu.",
    },
    { what: "Der Server hält die E-Mail für ungültig", ready: json(HTTP.badRequest, { error: "email_invalid" }), message: "Bitte prüf deine E-Mail-Adresse." },
    { what: "Die Sitzung ist abgelaufen", ready: CHECKOUT_EXPIRED, message: "Deine Sitzung war abgelaufen. Bitte gib dein Zahlungsmittel noch einmal ein." },
    { what: "Der Server ist gestört", ready: json(HTTP.serverError, {}), message: NOT_WORKED },
  ]) {
    test(`${what}: Es wird nichts abgebucht, das Apple-Pay-Fenster schließt als gescheitert, und die Seite sagt „${message}“`, async () => {
      await withApplePay({ ready }, async ({ tab }) => {
        await fill(tab, COMPLETE);
        await payWithApplePay(tab);
        await messagesInclude(tab, message);
        await applePaySheetIs(tab, "failed");
        await becomeFree(tab);
        await assertNotPaid(tab);
      });
    });
  }

  test("Es ist schon bezahlt: Der Browser geht zur Rückkehr-Adresse, ohne neue Zahlung", async () => {
    await withApplePay({ ready: json(HTTP.conflict, { error: "already_paid", rueckkehr: RETURN_URL }) }, async ({ tab }) => {
      await fill(tab, COMPLETE);
      await payWithApplePay(tab);
      await tab.until("Der Browser ist auf der Rückkehr-Adresse vom Server", `location.href === ${JSON.stringify(RETURN_URL)}`);
      assert.ok(!tab.requests.includes(STRIPE_CONFIRMATION), "Bei Stripe wird noch einmal bezahlt");
    });
  });

  test("Es gibt inzwischen ein Abo: Das Abo steht da, ohne neue Zahlung", async () => {
    await withApplePay({ ...SIGNED_IN, ready: json(HTTP.conflict, { error: "subscription_exists", zustand: "aktiv" }) }, async ({ tab, answerWith }) => {
      await fill(tab, { consent: true });
      answerWith({ subscription: RUNNING_SUBSCRIPTION });
      await payWithApplePay(tab);
      await shownManagement(tab);
      assert.ok(!tab.requests.includes(STRIPE_CONFIRMATION), "Bei Stripe wird noch einmal bezahlt");
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Der Betrag ändert sich nach dem Klick", { skip: SKIP }, () => {
  async function assertNewAmountNeedsNewClick(tab, amounts) {
    await messagesInclude(tab, AMOUNT_CHANGED);
    await applePaySheetIs(tab, "failed");
    await becomeFree(tab);
    await assertNotPaid(tab);
    assertAmounts(await tab.evaluate(SHOWN), { today: amounts.today });

    await payWithApplePay(tab);
    const purchases = await confirmedPurchases(tab);
    assert.deepEqual(purchases.map(({ total, paidWith }) => ({ total, paidWith })), [{ total: amounts.today.amount, paidWith: "apple_pay" }]);
  }

  test("Durch den Server beim Bestätigen: Es wird nicht bezahlt, der neue Betrag und eine Meldung stehen da, und erst der nächste Klick bezahlt ihn", async () => {
    await withApplePay({}, async ({ tab, answerWith }) => {
      await fill(tab, COMPLETE);
      await openApplePay(tab);
      answerWith({ session: sessionOf(NEW_AMOUNTS) });
      await confirmInApplePay(tab);
      await assertNewAmountNeedsNewClick(tab, NEW_AMOUNTS);
    });
  });

  test("Durch Stripe bei offenem Apple-Pay-Fenster: Obwohl die Seite den neuen Betrag schon zeigt, wird er erst nach dem nächsten Klick bezahlt", async () => {
    await withApplePay({}, async ({ tab, answerWith }) => {
      await fill(tab, COMPLETE);
      await openApplePay(tab);
      answerWith({ session: sessionOf(NEW_AMOUNTS) });
      await changeAtStripe(tab, sessionOf(NEW_AMOUNTS));
      await confirmInApplePay(tab);
      await assertNewAmountNeedsNewClick(tab, NEW_AMOUNTS);
    });
  });

  test("Durch einen Gutschein, der beim Klick noch geprüft wurde und dann gilt: Erst der nächste Klick bezahlt den Betrag mit Rabatt", async () => {
    const check = Promise.withResolvers();
    await withApplePay({ promotionReply: check.promise, promotionCodes: { MIDAS: HALF_OFF } }, async ({ tab }) => {
      await fill(tab, COMPLETE);
      await redeemVoucher(tab, "MIDAS");
      await payWithApplePay(tab);
      await assertNotPaid(tab);
      check.resolve(promotionAccepted(HALF_OFF));
      await assertNewAmountNeedsNewClick(tab, HALF_OFF_FOR_THREE_MONTHS.first);
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Abbruch und Ablehnung", { skip: SKIP }, () => {
  const ENDINGS = [
    {
      what: "Der Kunde schließt Apple Pay",
      earlier: [],
      async end(tab) {
        await openApplePay(tab);
        await cancelApplePay(tab);
      },
    },
    {
      what: "Stripe lehnt die Zahlung ab",
      earlier: ["apple_pay"],
      async end(tab) {
        await declineAtStripe(tab, DECLINED);
        await payWithApplePay(tab);
        await messagesInclude(tab, DECLINED);
        await applePaySheetIs(tab, "failed");
        await declineAtStripe(tab, null);
      },
    },
  ];
  const NEXT = [
    { how: "mit der Karte", pay: buy, paidWith: "card" },
    { how: "mit Apple Pay", pay: payWithApplePay, paidWith: "apple_pay" },
  ];
  for (const { what, earlier, end } of ENDINGS) {
    for (const { how, pay, paidWith } of NEXT) {
      test(`${what}: Kaufknopf, Apple Pay, Gutschein und „Anderes Konto“ gehen sofort wieder, und der nächste Kauf klappt ${how}`, async () => {
        await withApplePay(SIGNED_IN, async ({ tab }) => {
          await fill(tab, { consent: true });
          await end(tab);
          await becomeFree(tab);
          assert.deepEqual(await tab.evaluate(usableControls), ALL_FREE);

          await pay(tab);
          await tab.until("Stripe bekommt den nächsten Kauf", `window.__stripeAttrappe.confirmations.length === ${earlier.length + 1}`);
          const { confirmations } = await seenByStripe(tab);
          assert.deepEqual(confirmations.map((purchase) => purchase.paidWith ?? "card"), [...earlier, paidWith]);
        });
      });
    }
  }

  test("Lehnt Stripe ab, steht der Text von Stripe wie bei der Karte direkt unter dem Zahlungsfeld", async () => {
    await withApplePay({}, async ({ tab }) => {
      await fill(tab, COMPLETE);
      await declineAtStripe(tab, DECLINED);
      const place = `(() => {
        const alert = [...document.querySelectorAll('main [role="alert"]')].find((element) => element.innerText.includes(${JSON.stringify(DECLINED)}));
        return alert ? Math.round(alert.getBoundingClientRect().top - document.querySelector("main iframe").getBoundingClientRect().bottom) : null;
      })()`;
      await buy(tab);
      await messagesInclude(tab, DECLINED);
      await becomeFree(tab);
      const withCard = await tab.evaluate(place);

      await payWithApplePay(tab);
      await applePaySheetIs(tab, "failed");
      await messagesInclude(tab, DECLINED);
      assert.equal(await tab.evaluate(place), withCard, "Abstand der Meldung zum Zahlungsfeld in Pixeln");
    });
  });

  test("Der Kunde bricht nach der Bestätigung ab, während der Server noch antwortet: Es wird nicht mehr bezahlt, und danach klappt ein neuer Kauf", async () => {
    const consent = Promise.withResolvers();
    await withApplePay({ ...SIGNED_IN, ready: consent.promise }, async ({ tab, readyRequests, answerWith }) => {
      await fill(tab, { consent: true });
      await payWithApplePay(tab);
      await arrivesAtServer(tab, readyRequests);
      await cancelApplePay(tab);
      consent.resolve(READY_TO_PAY);
      await tab.until("Die Antwort des Servers ist da", "window.__stripeAttrappe.serverUpdates.length === 1");
      await becomeFree(tab);
      await assertNotPaid(tab);
      assert.deepEqual(await tab.evaluate(usableControls), ALL_FREE);

      answerWith({ ready: READY_TO_PAY });
      await payWithApplePay(tab);
      assert.equal((await confirmedPurchases(tab)).length, 1);
    });
  });

  test("Der Kunde bricht ab, während Stripe schon abbucht: Alles bleibt gesperrt, bis Stripe geantwortet hat, und erst nach einer Ablehnung geht es weiter", async () => {
    const charge = Promise.withResolvers();
    await withApplePay({ ...SIGNED_IN, confirmationReply: charge.promise }, async ({ tab }) => {
      await fill(tab, { consent: true });
      await declineAtStripe(tab, DECLINED);
      await payWithApplePay(tab);
      await confirmedPurchases(tab);
      await cancelApplePay(tab);
      await tab.settle();
      assert.deepEqual(await tab.evaluate(usableControls), ALL_LOCKED);
      await buy(tab);
      assert.equal(await clickApplePay(tab), "rejected", "Während der Abbuchung öffnet sich Apple Pay ein zweites Mal");
      assert.equal((await confirmedPurchases(tab)).length, 1, "Der Kunde zahlt doppelt");

      charge.resolve({ headers: { "Access-Control-Allow-Origin": "*" } });
      await messagesInclude(tab, DECLINED);
      await becomeFree(tab);
      assert.deepEqual(await tab.evaluate(usableControls), ALL_FREE);
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Niemand zahlt doppelt", { skip: SKIP }, () => {
  async function pressEnterInForm(tab) {
    await tab.evaluate(`${field("consent")}.focus()`);
    await tab.press("Enter");
  }

  test("Solange das Apple-Pay-Fenster offen ist, startet weder der Kaufknopf noch die Eingabetaste noch ein zweiter Klick auf Apple Pay einen Kauf", async () => {
    await withApplePay(SIGNED_IN, async ({ tab, readyRequests }) => {
      await fill(tab, { consent: true });
      await openApplePay(tab);
      assert.deepEqual(await tab.evaluate(usableControls), ALL_LOCKED);
      await buy(tab);
      await pressEnterInForm(tab);
      assert.equal(await clickApplePay(tab), "rejected", "Apple Pay öffnet sich ein zweites Mal");
      await assertNothingSent({ tab, readyRequests });

      await confirmInApplePay(tab);
      assert.deepEqual((await confirmedPurchases(tab)).map(({ paidWith }) => paidWith), ["apple_pay"]);
    });
  });

  test("Solange ein Kauf mit Karte läuft, öffnet Apple Pay nicht und ist weder mit der Maus noch mit der Tastatur noch für das Vorleseprogramm erreichbar", async () => {
    const consent = Promise.withResolvers();
    await withApplePay({ ready: consent.promise }, async ({ tab, readyRequests }) => {
      await fill(tab, COMPLETE);
      const button = `${APPLE_PAY_BUTTONS}[0]`;
      assert.notDeepEqual(await tab.readAloud(button), [], "Auch der freie Knopf wird nicht vorgelesen, der Test misst nichts");
      await buy(tab);
      await arrivesAtServer(tab, readyRequests);
      assert.equal(await clickApplePay(tab), "rejected", "Während des Kaufs mit Karte öffnet sich Apple Pay");
      assert.equal(await tab.evaluate(reachableByMouse(button)), false, "Die Maus trifft den gesperrten Knopf");
      assert.deepEqual(await tab.readAloud(button), [], "Das Vorleseprogramm bietet den gesperrten Knopf an");
      await tab.evaluate(`${field("consent")}.focus()`);
      await tab.press("Tab");
      assert.equal(await tab.evaluate(`document.activeElement === ${button}`), false, "Die Tabulatortaste erreicht den gesperrten Knopf");

      consent.resolve(READY_TO_PAY);
      assert.deepEqual(await confirmedPurchases(tab), [byCard()]);
    });
  });

  test("Während des Abmeldens öffnet Apple Pay nicht; scheitert das Abmelden, geht es wieder", async () => {
    const signingOut = Promise.withResolvers();
    await withApplePay({ ...SIGNED_IN, logout: signingOut.promise }, async ({ tab, logoutRequests }) => {
      await fill(tab, { consent: true });
      await clickOnControl(tab, OTHER_ACCOUNT.de);
      await arrivesAtServer(tab, logoutRequests);
      assert.equal(await clickApplePay(tab), "rejected", "Während des Abmeldens öffnet sich Apple Pay");
      signingOut.resolve(json(HTTP.serverError, {}));
      await becomeFree(tab);
      await openApplePay(tab);
    });
  });

  test("Solange die Seite nach „Zurück“ prüft, welches Konto angemeldet ist, öffnet Apple Pay nicht; ist es dasselbe, geht es wieder", async () => {
    const sameAccount = json(HTTP.ok, { ...JSON.parse(WITHOUT_SUBSCRIPTION.body), email: ACCOUNT_EMAIL });
    const accountCheck = Promise.withResolvers();
    await withApplePay({ ...SIGNED_IN, subscription: sameAccount }, async ({ tab, answerWith }) => {
      await fill(tab, { consent: true });
      answerWith({ subscription: accountCheck.promise });
      await tab.evaluate(RESTORED_FROM_CACHE);
      assert.equal(await clickApplePay(tab), "rejected", "Während der Kontoprüfung öffnet sich Apple Pay");
      accountCheck.resolve(sameAccount);
      await becomeFree(tab);
      await openApplePay(tab);
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Die Seite lädt eine neue Sitzung", { skip: SKIP }, () => {
  test("Die Sitzung ist beim Bestätigen abgelaufen: Es steht genau ein Apple-Pay-Knopf da, und er bezahlt die neue Sitzung", async () => {
    const ready = ({ kasse }) => (kasse === SECOND_KASSE ? READY_TO_PAY : CHECKOUT_EXPIRED);
    await withApplePay({ ready }, async ({ tab, answerWith }) => {
      await fill(tab, COMPLETE);
      answerWith({ checkout: NEW_SESSION });
      await endSessionAtStripe(tab);
      await payWithApplePay(tab);
      await tab.until("Die Seite legt eine zweite Kasse an", "window.__stripeAttrappe.paymentElements.length === 2");
      await becomeFree(tab);
      await applePayIsShown(tab);

      if (!(await tab.evaluate(`${field("consent")}.checked`))) await fill(tab, { consent: true });
      await payWithApplePay(tab);
      await confirmedPurchases(tab);
      assert.deepEqual((await seenByStripe(tab)).confirmedSecrets, [SECOND_SECRET]);
    });
  });

  test("Stripe antwortet 10 Sekunden nicht auf den Gutschein, und das Apple-Pay-Fenster der alten Sitzung ist noch offen: Eine Bestätigung darin bezahlt nichts und schließt es als gescheitert, der neue Knopf bezahlt die neue Sitzung", { timeout: ZEITGRENZE_MS }, async () => {
    await withApplePay({ testuhr: true, promotionReply: new Promise(() => {}) }, async ({ tab, readyRequests, answerWith }) => {
      await fill(tab, COMPLETE);
      answerWith({ checkout: NEW_SESSION });
      await redeemVoucher(tab, "MIDAS");
      await tab.until("Stripe prüft den Gutschein", "window.__stripeAttrappe.promotionRequests.length === 1");
      await openApplePay(tab);
      await uhrVorstellen(tab, VOUCHER_LIMIT_MS);
      await tab.until("Die Seite legt eine zweite Kasse an", "window.__stripeAttrappe.paymentElements.length === 2");
      await applePayIsShown(tab);

      await confirmInApplePay(tab);
      await tab.ruhe();
      assert.equal(await applePaySheet(tab), "failed", "Zustand des Apple-Pay-Fensters, das noch zur alten Sitzung gehört");
      await assertNothingSent({ tab, readyRequests });

      if (!(await tab.evaluate(`${field("consent")}.checked`))) await fill(tab, { consent: true });
      await payWithApplePay(tab);
      await confirmedPurchases(tab);
      assert.deepEqual((await seenByStripe(tab)).confirmedSecrets, [SECOND_SECRET]);
      assert.deepEqual(readyRequests.map(({ body }) => body.kasse), [SECOND_KASSE]);
    });
  });
});

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import {
  BUY_WITH_APPLE_PAY,
  MIN_TOUCH_PX,
  OR,
  applePayIsGone,
  applePayIsShown,
  applePayUnderMouse,
  areaOf,
  clickOnApplePay,
  nextTabStop,
  offeredForApplePay,
  openApplePay,
  payWithApplePay,
  reachableByMouse,
} from "./apple-pay-im-browser.js";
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
  inOneLine,
  json,
  paymentPage,
  redeemVoucher,
  sessionOf,
  shownManagement,
  shownOrder,
  visibleControl,
  wordsAtField,
} from "./bezahlseite.js";
import { RATIO_DECIMALS } from "./kontrast.js";
import { MAX_NOISE_SHARE, OUTSIDE_PX, changedShare, pictureOfArea } from "./lesbarkeit.js";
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
  confirmInApplePay,
  declineAtStripe,
  endSessionAtStripe,
  failApplePayButton,
  noExpressPaymentAtStripe,
  promotionAccepted,
  refuseNextApplePayButton,
  seenByStripe,
} from "./stripe-attrappe.js";

const COMPLETE = { name: NAME, email: EMAIL, consent: true };
const ACCOUNT_EMAIL = "konto@kunde.example";
const SIGNED_IN = Object.freeze({ subscription: WITHOUT_SUBSCRIPTION, checkout: checkoutReady(ACCOUNT_EMAIL) });
const HALF_WINDOW = Object.freeze({ width: 800, height: 900 });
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
const HD_SCREEN = Object.freeze({ width: 1920, height: 1080 });
const EDITED_CONSENT = Object.freeze({ text: "Neuer Wortlaut der Zustimmung vom Server.", fassung: "fedcba9876543210" });
const CONSENT_CHANGED = "Der Zustimmungstext hat sich geändert. Bitte lies ihn und setz den Haken neu.";
const HALF_OFF = discountedSession(HALF_OFF_FOR_THREE_MONTHS);

const visit = paymentPage();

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

const messagesInclude = (tab, message) => tab.until(`„${message}“ steht da`, `${SHOWN}.text.includes(${JSON.stringify(message)})`);

const untickConsent = (tab) => tab.evaluate(`${field("consent")}.click()`);

async function arrivesAtServer(tab, requests) {
  for (let tries = 0; requests.length === 0 && tries < MOST_TRIES; tries += 1) await tab.settle();
  assert.equal(requests.length, 1, "Der Kauf kommt nicht genau einmal beim Server an");
}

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

async function assertApplePayUnreachable(tab) {
  assert.equal(await tab.evaluate(applePayUnderMouse), null, "Die Maus trifft trotz Sperre einen Knopf für Apple Pay");
  assert.deepEqual(await offeredForApplePay(tab), [], "Das Vorleseprogramm bietet trotz Sperre Apple Pay an");
  await tab.evaluate(`${field("consent")}.focus()`);
  assert.doesNotMatch(await nextTabStop(tab), /Apple Pay/, "Die Tabulatortaste erreicht trotz Sperre Apple Pay");
}

const amountIsShown = (tab, { amount: text }) => messagesInclude(tab, inOneLine({ amount: text }));

async function payByCard(tab) {
  await buy(tab);
  return confirmedPurchases(tab);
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
        assert.deepEqual(await offeredForApplePay(tab), [], "Das Vorleseprogramm bietet Apple Pay an, obwohl es nicht geht");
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

describe("/app/bezahlen mit Apple Pay: Beim Bestätigen fehlen noch Angaben", { skip: SKIP }, () => {
  const nothing = async () => {};
  for (const { what, given, whileOpen, missing } of [
    { what: "Alles fehlt", given: {}, whileOpen: nothing, missing: "name" },
    { what: "Der Name besteht nur aus Leerzeichen", given: { name: "   ", email: EMAIL, consent: true }, whileOpen: nothing, missing: "name" },
    { what: "Die E-Mail fehlt", given: { name: NAME, consent: true }, whileOpen: nothing, missing: "email" },
    { what: "Die E-Mail ist ungültig", given: { name: NAME, email: "max.kunde.example", consent: true }, whileOpen: nothing, missing: "email" },
    { what: "Der Haken fehlt", given: { name: NAME, email: EMAIL }, whileOpen: nothing, missing: "consent" },
    { what: "Der Kunde nimmt den Haken bei offenem Apple-Pay-Fenster heraus", given: COMPLETE, whileOpen: untickConsent, missing: "consent" },
  ]) {
    test(`${what}: Es wird nichts abgebucht, Apple Pay schließt als gescheitert, Fokus und Hinweis stehen wie beim Kaufknopf am ersten fehlenden Feld, und nichts bleibt gesperrt`, async () => {
      await withApplePay({}, async ({ tab, readyRequests }) => {
        await fill(tab, given);
        const before = await tab.evaluate(wordsAtField(missing));
        await openApplePay(tab);
        await whileOpen(tab);
        await confirmInApplePay(tab);
        await applePaySheetIs(tab, "failed");
        assert.equal(await tab.evaluate(`document.activeElement === ${field(missing)}`), true, `Das Feld ${missing} hat nicht den Fokus`);
        const afterApplePay = await tab.evaluate(wordsAtField(missing));
        assert.ok(afterApplePay.length > before.length, `Am Feld ${missing} steht kein Hinweis (gesehen: „${afterApplePay}“)`);
        await assertNothingSent({ tab, readyRequests });
        assert.equal(await tab.evaluate(`${buyButton("de")}.disabled`), false, "Der Kaufknopf bleibt gesperrt");
        assert.notEqual(await tab.evaluate(applePayUnderMouse), null, "Apple Pay bleibt gesperrt");

        await buy(tab);
        assert.equal(await tab.evaluate(wordsAtField(missing)), afterApplePay, "Der Kaufknopf gibt einen anderen Hinweis als Apple Pay");
      });
    });
  }

  test("Holt der Kunde die fehlenden Angaben nach, geht die nächste Zahlung mit Apple Pay durch", async () => {
    await withApplePay({}, async ({ tab }) => {
      await payWithApplePay(tab);
      await applePaySheetIs(tab, "failed");
      await fill(tab, COMPLETE);
      await payWithApplePay(tab);
      assert.deepEqual(await confirmedPurchases(tab), [byApplePay()]);
    });
  });
});

const hints = async (tab) => ({
  atFields: await tab.evaluate(`[${["name", "email", "consent"].map((which) => `(${field(which)} ? ${wordsAtField(which)} : null)`).join()}]`),
  messages: (await tab.evaluate(SHOWN)).messages,
});

async function assertStaysClosedLikeBuyButton({ tab, readyRequests }, missing, tryApplePay = clickOnApplePay) {
  const requestsBefore = readyRequests.length;
  const wordsBefore = await tab.evaluate(wordsAtField(missing));
  await tryApplePay(tab);
  assert.equal(await applePaySheet(tab), "closed", "Zustand des Apple-Pay-Fensters, obwohl eine Angabe fehlt");
  assert.equal(await tab.evaluate(`document.activeElement === ${field(missing)}`), true, `Das Feld ${missing} hat nicht den Fokus`);
  const wordsAfter = await tab.evaluate(wordsAtField(missing));
  assert.ok(wordsAfter.length > wordsBefore.length, `Am Feld ${missing} steht kein Hinweis (gesehen: „${wordsAfter}“)`);
  await assertNotPaid(tab);
  assert.equal(readyRequests.length, requestsBefore, "So oft bekam der Server bis jetzt checkout-bereit");
  assert.equal(await tab.evaluate(`${buyButton("de")}.disabled`), false, "Der Kaufknopf bleibt gesperrt");
  assert.notEqual(await tab.evaluate(applePayUnderMouse), null, "Apple Pay bleibt gesperrt");

  const afterApplePay = await hints(tab);
  await buy(tab);
  assert.deepEqual(afterApplePay, await hints(tab), "Apple Pay gibt andere Hinweise als der Kaufknopf");
}

async function loadsNewSession({ tab, answerWith }, checkout) {
  answerWith({ checkout });
  await endSessionAtStripe(tab);
  await buy(tab);
  await tab.until("Die Seite legt eine zweite Kasse an", "window.__stripeAttrappe.paymentElements.length === 2");
  await becomeFree(tab);
  await applePayIsShown(tab);
}

describe("/app/bezahlen mit Apple Pay: Solange Angaben fehlen, öffnet ein Klick Apple Pay nicht", { skip: SKIP }, () => {
  for (const { what, given = {}, filled, missing } of [
    { what: "Alles fehlt", filled: {}, missing: "name" },
    { what: "Der Name besteht nur aus Leerzeichen", filled: { name: "   ", email: EMAIL, consent: true }, missing: "name" },
    { what: "Die E-Mail fehlt", filled: { name: NAME, consent: true }, missing: "email" },
    { what: "Die E-Mail ist ungültig", filled: { name: NAME, email: "max.kunde.example", consent: true }, missing: "email" },
    { what: "Der Haken fehlt", filled: { name: NAME, email: EMAIL }, missing: "consent" },
    { what: "Dem angemeldeten Kunden fehlt der Haken", given: SIGNED_IN, filled: {}, missing: "consent" },
  ]) {
    test(`${what}: Hinweise und Fokus sind dieselben wie bei „${BUY.de}“, nichts wird gekauft und nichts gesperrt`, async () => {
      await withApplePay(given, async (visitor) => {
        await fill(visitor.tab, filled);
        await assertStaysClosedLikeBuyButton(visitor, missing);
      });
    });
  }

  for (const { what, given = {}, missing, becomeIncomplete } of [
    { what: "Der Kunde nimmt den Haken heraus", missing: "consent", becomeIncomplete: ({ tab }) => untickConsent(tab) },
    {
      what: "Der Kunde leert den Namen",
      missing: "name",
      becomeIncomplete: ({ tab }) => tab.evaluate(`(${field("name")}.focus(), ${field("name")}.select(), document.execCommand("delete"))`),
    },
    { what: "Der Kunde macht die E-Mail ungültig", missing: "email", becomeIncomplete: ({ tab }) => fill(tab, { email: "max.kunde.example" }) },
    {
      what: "Der Zustimmungstext hat sich geändert, und die Seite nimmt den Haken heraus",
      given: { ready: json(HTTP.conflict, { error: "consent_outdated", zustimmung: EDITED_CONSENT }) },
      missing: "consent",
      async becomeIncomplete({ tab }) {
        await buy(tab);
        await messagesInclude(tab, CONSENT_CHANGED);
        await becomeFree(tab);
      },
    },
    {
      what: "Die Sitzung läuft ab, und die neue hat einen anderen Zustimmungstext",
      given: { ready: CHECKOUT_EXPIRED },
      missing: "consent",
      becomeIncomplete: (visitor) => loadsNewSession(visitor, checkoutReady(null, { kasse: SECOND_KASSE, zustimmung: EDITED_CONSENT })),
    },
  ]) {
    test(`Alles war ausgefüllt, dann fehlt wieder etwas: ${what}. Der nächste Klick auf Apple Pay öffnet es nicht und zeigt, was fehlt`, async () => {
      await withApplePay(given, async (visitor) => {
        await fill(visitor.tab, COMPLETE);
        await becomeIncomplete(visitor);
        await assertStaysClosedLikeBuyButton(visitor, missing);
      });
    });
  }
});

describe("/app/bezahlen mit Apple Pay: Sind alle Angaben da, öffnet ein einziger Klick Apple Pay", { skip: SKIP }, () => {
  for (const { what, given = {}, complete } of [
    { what: "Der Haken kommt zuletzt", complete: ({ tab }) => fill(tab, COMPLETE) },
    {
      what: "Der Haken kommt zuerst, der Name zuletzt",
      async complete({ tab }) {
        await fill(tab, { consent: true });
        await fill(tab, { email: EMAIL });
        await fill(tab, { name: NAME });
      },
    },
    { what: "Der angemeldete Kunde setzt nur den Haken", given: SIGNED_IN, complete: ({ tab }) => fill(tab, { consent: true }) },
    {
      what: "Der Kunde holt nach einem vergeblichen Klick alles nach",
      async complete({ tab }) {
        await clickOnApplePay(tab);
        assert.equal(await applePaySheet(tab), "closed", "Zustand des Apple-Pay-Fensters nach dem Klick ohne Angaben");
        await fill(tab, COMPLETE);
      },
    },
    {
      what: "Die Sitzung läuft ab, und in der neuen sind die Angaben noch da",
      given: { ready: CHECKOUT_EXPIRED },
      async complete(visitor) {
        await fill(visitor.tab, COMPLETE);
        await loadsNewSession(visitor, NEW_SESSION);
      },
    },
  ]) {
    test(what, async () => {
      await withApplePay(given, async (visitor) => {
        await complete(visitor);
        await clickOnApplePay(visitor.tab);
        await applePaySheetIs(visitor.tab, "open");
      });
    });
  }
});

describe("/app/bezahlen mit Apple Pay: Die Ausfüllhilfe des Browsers trägt Name und E-Mail ein", { skip: SKIP }, () => {
  const autofill = (tab) => tab.evaluate(`void (${field("name")}.value = ${JSON.stringify(NAME)}, ${field("email")}.value = ${JSON.stringify(EMAIL)})`);

  test("Kein Feld meldet das der Seite: Der erste Klick zeigt keinen falschen Hinweis und setzt den Fokus auf den Apple-Pay-Knopf, der nächste öffnet Apple Pay", async () => {
    await withApplePay({}, async ({ tab }) => {
      await fill(tab, { consent: true });
      await autofill(tab);
      const before = await hints(tab);
      await clickOnApplePay(tab);
      assert.deepEqual(await hints(tab), before, "Es steht ein Hinweis da, obwohl nichts fehlt");
      assert.equal(await tab.evaluate(`document.activeElement === ${APPLE_PAY_BUTTONS}[0]`), true, "Der Apple-Pay-Knopf hat nicht den Fokus");
      await clickOnApplePay(tab);
      await applePaySheetIs(tab, "open");
    });
  });

  for (const event of ["input", "change"]) {
    test(`Nur das E-Mail-Feld meldet es, mit „${event}“: Ein einziger Klick öffnet Apple Pay`, async () => {
      await withApplePay({}, async ({ tab }) => {
        await fill(tab, { consent: true });
        await autofill(tab);
        await tab.evaluate(`${field("email")}.dispatchEvent(new Event("${event}", { bubbles: true }))`);
        await clickOnApplePay(tab);
        await applePaySheetIs(tab, "open");
      });
    });
  }
});

describe("/app/bezahlen mit Apple Pay: Tastatur und Vorleseprogramm", { skip: SKIP }, () => {
  async function tabToApplePay(tab, lang = "de") {
    await tab.evaluate(`${buyButton(lang)}.focus()`);
    return nextTabStop(tab);
  }

  for (const { lang, browserLanguage } of [{ lang: "de", browserLanguage: "de-DE" }, { lang: "en", browserLanguage: "en-US" }]) {
    test(`Angaben fehlen (${lang}): Nach dem Kaufknopf kommt genau ein Halt für Apple Pay, die Schaltfläche „${BUY_WITH_APPLE_PAY[lang]}“, und nur sie wird vorgelesen`, async () => {
      await withApplePay({ lang, browserLanguage }, async ({ tab }) => {
        assert.deepEqual(await offeredForApplePay(tab), [{ role: "button", name: BUY_WITH_APPLE_PAY[lang] }]);
        assert.equal(await tabToApplePay(tab, lang), BUY_WITH_APPLE_PAY[lang], "Halt nach dem Kaufknopf");
        assert.doesNotMatch(await nextTabStop(tab), /Apple Pay/, "Für Apple Pay gibt es einen zweiten Halt");
      });
    });
  }

  test("Alle Angaben sind da: Nach dem Kaufknopf kommt genau ein Halt, der Knopf von Stripe, und nur er wird vorgelesen", async () => {
    await withApplePay({}, async ({ tab }) => {
      await fill(tab, COMPLETE);
      assert.deepEqual(await offeredForApplePay(tab), [{ role: "Iframe", name: "Apple Pay" }]);
      assert.equal(await tabToApplePay(tab), "Apple Pay", "Halt nach dem Kaufknopf");
      assert.doesNotMatch(await nextTabStop(tab), /Apple Pay/, "Für Apple Pay gibt es einen zweiten Halt");
    });
  });

  for (const { key, name } of [{ key: "Enter", name: "Eingabetaste" }, { key: "Space", name: "Leertaste" }]) {
    test(`Angaben fehlen: Die ${name} auf Apple Pay öffnet es nicht und zeigt dieselben Hinweise wie „${BUY.de}“`, async () => {
      await withApplePay({}, async (visitor) => {
        await fill(visitor.tab, { name: NAME });
        await assertStaysClosedLikeBuyButton(visitor, "email", async (tab) => {
          await tabToApplePay(tab);
          await tab.press(key);
        });
      });
    });
  }
});

describe("/app/bezahlen mit Apple Pay: Auch bei fehlenden Angaben ist Apple Pay gesperrt, solange etwas anderes läuft", { skip: SKIP }, () => {
  test("Während eines Kaufs mit Karte, bei dem der Kunde den Haken wieder herausnimmt", async () => {
    await withApplePay({ ready: new Promise(() => {}) }, async ({ tab, readyRequests }) => {
      await fill(tab, COMPLETE);
      await buy(tab);
      await arrivesAtServer(tab, readyRequests);
      await untickConsent(tab);
      await assertApplePayUnreachable(tab);
    });
  });

  test("Während des Abmeldens", async () => {
    await withApplePay({ ...SIGNED_IN, logout: new Promise(() => {}) }, async ({ tab, logoutRequests }) => {
      await clickOnControl(tab, OTHER_ACCOUNT.de);
      await arrivesAtServer(tab, logoutRequests);
      await assertApplePayUnreachable(tab);
    });
  });

  test("Während die Seite nach „Zurück“ das Konto prüft", async () => {
    await withApplePay(SIGNED_IN, async ({ tab, answerWith }) => {
      answerWith({ subscription: new Promise(() => {}) });
      await tab.evaluate(RESTORED_FROM_CACHE);
      await assertApplePayUnreachable(tab);
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Der Knopf sieht mit und ohne vollständige Angaben gleich aus", { skip: SKIP }, () => {
  const moveMouse = ({ cdp }, { left, top }) => cdp("Input.dispatchMouseEvent", { type: "mouseMoved", "x": left, "y": top });
  const AWAY = { left: 1, top: 1 };
  const MIN_FOCUS_SHARE = 0.01;

  async function lookOfApplePay(tab, { hovered = false } = {}) {
    const { middle, area } = await tab.evaluate(`((frame) => {
      frame.scrollIntoView({ block: "center", behavior: "instant" });
      const { left, top, width, height } = frame.getBoundingClientRect();
      return {
        middle: { left: left + width / 2, top: top + height / 2 },
        area: { left: Math.round(left) - ${OUTSIDE_PX}, top: Math.round(top) - ${OUTSIDE_PX}, width: Math.round(width) + 2 * ${OUTSIDE_PX}, height: Math.round(height) + 2 * ${OUTSIDE_PX} },
      };
    })(${APPLE_PAY_BUTTONS}[0])`);
    await moveMouse(tab, hovered ? middle : AWAY);
    return pictureOfArea(tab, area);
  }

  for (const { what, contrastTheme } of [
    { what: "Übliche Farben", contrastTheme: null },
    { what: "Helles Kontrastdesign von Windows", contrastTheme: "light" },
    { what: "Dunkles Kontrastdesign von Windows", contrastTheme: "dark" },
  ]) {
    test(`${what}: Solange Angaben fehlen, sieht er in Ruhe und unter der Maus aus wie der Knopf von Stripe`, async () => {
      await withApplePay({ contrastTheme }, async ({ tab }) => {
        const resting = await lookOfApplePay(tab);
        const hovered = await lookOfApplePay(tab, { hovered: true });
        await fill(tab, COMPLETE);
        const ofStripe = await lookOfApplePay(tab);
        const restingShare = changedShare(ofStripe, resting);
        const hoveredShare = changedShare(ofStripe, hovered);
        assert.ok(restingShare <= MAX_NOISE_SHARE, `In Ruhe ist ${restingShare.toFixed(RATIO_DECIMALS)} der Fläche anders, erlaubt ${MAX_NOISE_SHARE}`);
        assert.ok(hoveredShare <= MAX_NOISE_SHARE, `Unter der Maus ist ${hoveredShare.toFixed(RATIO_DECIMALS)} der Fläche anders, erlaubt ${MAX_NOISE_SHARE}`);
      });
    });

    test(`${what}: Mit der Tastatur erreicht, zeigt er bei fehlenden Angaben einen Fokusrahmen`, async () => {
      await withApplePay({ contrastTheme }, async ({ tab }) => {
        const without = await lookOfApplePay(tab);
        await tab.evaluate(`${buyButton("de")}.focus()`);
        assert.equal(await nextTabStop(tab), BUY_WITH_APPLE_PAY.de, "Halt nach dem Kaufknopf");
        const share = changedShare(without, await lookOfApplePay(tab));
        assert.ok(share >= MIN_FOCUS_SHARE, `Mit Fokus ist nur ${share} der Fläche anders, nötig ${MIN_FOCUS_SHARE}`);
      });
    });
  }

  for (const { size, lang, browserLanguage } of [
    { size: PHONE, lang: "de", browserLanguage: "de-DE" },
    { size: PHONE, lang: "en", browserLanguage: "en-US" },
    { size: HALF_WINDOW, lang: "de", browserLanguage: "de-DE" },
    { size: HALF_WINDOW, lang: "en", browserLanguage: "en-US" },
    { size: HD_SCREEN, lang: "de", browserLanguage: "de-DE" },
    { size: HD_SCREEN, lang: "en", browserLanguage: "en-US" },
  ]) {
    test(`${size.width} px, ${lang}: Bei fehlenden Angaben deckt die eigene Schaltfläche den Knopf von Stripe ganz ab, ist hoch genug für den Finger und ragt nicht über den Rand`, async () => {
      await withApplePay({ size, lang, browserLanguage }, async ({ tab }) => {
        assert.equal(await tab.evaluate(applePayUnderMouse), BUY_WITH_APPLE_PAY[lang], "Das trifft die Maus in der Mitte von Apple Pay");
        const own = await tab.evaluate(`(({ left, right, top, bottom, height }) => ({ left, right, top, bottom, height }))([...document.querySelectorAll("main button")].find(({ ariaLabel }) => ariaLabel === ${JSON.stringify(BUY_WITH_APPLE_PAY[lang])}).getBoundingClientRect())`);
        const { buttons: [ofStripe] } = await tab.evaluate(areaOf(lang));
        const ROUNDING_PX = 1;
        const covers =
          own.left <= ofStripe.left + ROUNDING_PX && own.right >= ofStripe.right - ROUNDING_PX && own.top <= ofStripe.top + ROUNDING_PX && own.bottom >= ofStripe.top + ofStripe.height - ROUNDING_PX;
        assert.ok(covers, `Die Schaltfläche ${JSON.stringify(own)} deckt den Knopf von Stripe ${JSON.stringify(ofStripe)} nicht ganz ab`);
        assert.ok(own.height >= MIN_TOUCH_PX, `Die Schaltfläche ist nur ${own.height} px hoch, nötig sind ${MIN_TOUCH_PX} px`);
        assert.ok(own.left >= 0 && own.right <= size.width, `Die Schaltfläche reicht von ${own.left} bis ${own.right} px, das Fenster ist ${size.width} px breit`);
        const { overflow } = await tab.evaluate(SHOWN);
        assert.ok(overflow <= 0, `waagrechter Überlauf von ${overflow} px`);
      });
    });
  }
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

describe("/app/bezahlen mit Apple Pay: Der Betrag ändert sich", { skip: SKIP }, () => {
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

  test("Durch einen Gutschein bei offenem Apple-Pay-Fenster: Erst der nächste Klick bezahlt den Betrag mit Rabatt", async () => {
    await withApplePay({ promotionCodes: { MIDAS: HALF_OFF } }, async ({ tab }) => {
      await fill(tab, COMPLETE);
      await openApplePay(tab);
      await redeemVoucher(tab, "MIDAS");
      await amountIsShown(tab, HALF_OFF_FOR_THREE_MONTHS.first.today);
      await confirmInApplePay(tab);
      await assertNewAmountNeedsNewClick(tab, HALF_OFF_FOR_THREE_MONTHS.first);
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

  test("Durch einen Gutschein vor dem Klick: Es steht genau ein Apple-Pay-Knopf da, und ein einziger Klick bezahlt den Betrag mit Rabatt", async () => {
    await withApplePay({ promotionCodes: { MIDAS: HALF_OFF } }, async ({ tab }) => {
      await fill(tab, COMPLETE);
      await redeemVoucher(tab, "MIDAS");
      await amountIsShown(tab, HALF_OFF_FOR_THREE_MONTHS.first.today);
      await applePayIsShown(tab);
      await payWithApplePay(tab);
      assert.deepEqual(await confirmedPurchases(tab), [byApplePay({ total: HALF_OFF_FOR_THREE_MONTHS.first.today.amount })]);
    });
  });

  test("Während eines Kaufs mit Karte: Danach bezahlt ein einziger Klick auf Apple Pay den neuen Betrag", async () => {
    await withApplePay({}, async ({ tab, answerWith }) => {
      await fill(tab, COMPLETE);
      answerWith({ session: sessionOf(NEW_AMOUNTS) });
      await buy(tab);
      await messagesInclude(tab, AMOUNT_CHANGED);
      await becomeFree(tab);
      await applePayIsShown(tab);
      await payWithApplePay(tab);
      const purchases = await confirmedPurchases(tab);
      assert.deepEqual(purchases.map(({ total, paidWith }) => ({ total, paidWith })), [{ total: NEW_AMOUNTS.today.amount, paidWith: "apple_pay" }]);
    });
  });

  test("Meldet Stripe bei offenem Apple-Pay-Fenster denselben Betrag noch einmal, geht die Zahlung in diesem Fenster durch", async () => {
    await withApplePay({}, async ({ tab }) => {
      await fill(tab, COMPLETE);
      await openApplePay(tab);
      await changeAtStripe(tab, sessionOf(STARTER));
      await confirmInApplePay(tab);
      assert.deepEqual(await confirmedPurchases(tab), [byApplePay()]);
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Stripe legt nach einem neuen Betrag keinen neuen Apple-Pay-Knopf an", { skip: SKIP }, () => {
  test("Nach einem Gutschein: Apple Pay verschwindet, und der Kauf mit Karte klappt zum Betrag mit Rabatt", async () => {
    await withApplePay({ promotionCodes: { MIDAS: HALF_OFF } }, async ({ tab }) => {
      await fill(tab, COMPLETE);
      await refuseNextApplePayButton(tab);
      await redeemVoucher(tab, "MIDAS");
      await amountIsShown(tab, HALF_OFF_FOR_THREE_MONTHS.first.today);
      await applePayIsGone(tab);
      assert.deepEqual(await payByCard(tab), [byCard({ total: HALF_OFF_FOR_THREE_MONTHS.first.today.amount })]);
    });
  });

  test("Nach einem Kauf mit Karte, bei dem sich der Betrag geändert hat: Die Seite sagt genau das, Apple Pay verschwindet, und der nächste Kauf mit Karte klappt", async () => {
    await withApplePay({}, async ({ tab, answerWith }) => {
      await fill(tab, COMPLETE);
      await refuseNextApplePayButton(tab);
      answerWith({ session: sessionOf(NEW_AMOUNTS) });
      await buy(tab);
      await messagesInclude(tab, AMOUNT_CHANGED);
      await becomeFree(tab);
      await applePayIsGone(tab);
      const { text } = await tab.evaluate(SHOWN);
      assert.ok(text.includes(AMOUNT_CHANGED) && !text.includes(NOT_WORKED), `Die Seite sagt etwas anderes als „${AMOUNT_CHANGED}“ (gesehen: „${text}“)`);
      const purchases = await payByCard(tab);
      assert.deepEqual(purchases.map(({ total, paidWith }) => ({ total, paidWith })), [{ total: NEW_AMOUNTS.today.amount, paidWith: undefined }]);
    });
  });

  test("Läuft danach die Sitzung ab, kommt trotzdem eine neue, und in ihr klappt der Kauf mit Apple Pay", async () => {
    const ready = ({ kasse }) => (kasse === SECOND_KASSE ? READY_TO_PAY : CHECKOUT_EXPIRED);
    await withApplePay({ ready, promotionCodes: { MIDAS: HALF_OFF } }, async ({ tab, answerWith }) => {
      await fill(tab, COMPLETE);
      await refuseNextApplePayButton(tab);
      await redeemVoucher(tab, "MIDAS");
      await applePayIsGone(tab);
      answerWith({ checkout: NEW_SESSION });
      await endSessionAtStripe(tab);
      await buy(tab);
      await tab.until("Die Seite legt eine zweite Kasse an", "window.__stripeAttrappe.paymentElements.length === 2");
      await becomeFree(tab);
      await applePayIsShown(tab);
      if (!(await tab.evaluate(`${field("consent")}.checked`))) await fill(tab, { consent: true });
      await payWithApplePay(tab);
      await confirmedPurchases(tab);
      assert.deepEqual((await seenByStripe(tab)).confirmedSecrets, [SECOND_SECRET]);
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
      const { confirmations } = await seenByStripe(tab);
      assert.deepEqual(confirmations.map(({ paidWith }) => paidWith ?? "card"), ["card", "apple_pay"], "Käufe, die Stripe abgelehnt hat");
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
      await assertApplePayUnreachable(tab);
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

  test("Solange die Zahlung mit Apple Pay läuft, startet weder der Kaufknopf noch die Eingabetaste einen zweiten Kauf", async () => {
    const consent = Promise.withResolvers();
    await withApplePay({ ...SIGNED_IN, ready: consent.promise }, async ({ tab, readyRequests }) => {
      await fill(tab, { consent: true });
      await payWithApplePay(tab);
      await arrivesAtServer(tab, readyRequests);
      assert.deepEqual(await tab.evaluate(usableControls), ALL_LOCKED);
      await buy(tab);
      await pressEnterInForm(tab);

      consent.resolve(READY_TO_PAY);
      assert.deepEqual((await confirmedPurchases(tab)).map(({ paidWith }) => paidWith), ["apple_pay"]);
      assert.equal(readyRequests.length, 1, "So oft wird der Kauf beim Server angemeldet");
    });
  });

  test("Solange ein Kauf mit Karte läuft, ist Apple Pay weder mit der Maus noch mit der Tastatur noch für das Vorleseprogramm erreichbar", async () => {
    const consent = Promise.withResolvers();
    await withApplePay({ ready: consent.promise }, async ({ tab, readyRequests }) => {
      await fill(tab, COMPLETE);
      assert.notDeepEqual(await tab.readAloud(`${APPLE_PAY_BUTTONS}[0]`), [], "Auch der freie Knopf wird nicht vorgelesen, der Test misst nichts");
      await buy(tab);
      await arrivesAtServer(tab, readyRequests);
      await assertApplePayUnreachable(tab);

      consent.resolve(READY_TO_PAY);
      assert.deepEqual(await confirmedPurchases(tab), [byCard()]);
    });
  });

  test("Während des Abmeldens ist Apple Pay nicht erreichbar; scheitert das Abmelden, geht es wieder", async () => {
    const signingOut = Promise.withResolvers();
    await withApplePay({ ...SIGNED_IN, logout: signingOut.promise }, async ({ tab, logoutRequests }) => {
      await fill(tab, { consent: true });
      await clickOnControl(tab, OTHER_ACCOUNT.de);
      await arrivesAtServer(tab, logoutRequests);
      await assertApplePayUnreachable(tab);
      signingOut.resolve(json(HTTP.serverError, {}));
      await becomeFree(tab);
      assert.equal(await tab.evaluate(reachableByMouse(`${APPLE_PAY_BUTTONS}[0]`)), true, "Apple Pay bleibt gesperrt");
    });
  });

  test("Solange die Seite nach „Zurück“ prüft, welches Konto angemeldet ist, ist Apple Pay nicht erreichbar; ist es dasselbe, geht es wieder", async () => {
    const sameAccount = json(HTTP.ok, { ...JSON.parse(WITHOUT_SUBSCRIPTION.body), email: ACCOUNT_EMAIL });
    const accountCheck = Promise.withResolvers();
    await withApplePay({ ...SIGNED_IN, subscription: sameAccount }, async ({ tab, answerWith }) => {
      await fill(tab, { consent: true });
      answerWith({ subscription: accountCheck.promise });
      await tab.evaluate(RESTORED_FROM_CACHE);
      await assertApplePayUnreachable(tab);
      accountCheck.resolve(sameAccount);
      await becomeFree(tab);
      assert.equal(await tab.evaluate(reachableByMouse(`${APPLE_PAY_BUTTONS}[0]`)), true, "Apple Pay bleibt gesperrt");
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Das Apple-Pay-Fenster ist noch offen, während auf der Seite etwas anderes läuft", { skip: SKIP }, () => {
  test("Läuft ein Kauf mit Karte, bezahlt eine Bestätigung aus dem noch offenen Apple-Pay-Fenster nichts, und die Karte wird genau einmal belastet", async () => {
    const consent = Promise.withResolvers();
    await withApplePay({ ready: consent.promise }, async ({ tab, readyRequests }) => {
      await fill(tab, COMPLETE);
      await openApplePay(tab);
      await buy(tab);
      await arrivesAtServer(tab, readyRequests);
      await confirmInApplePay(tab);
      await applePaySheetIs(tab, "failed");

      consent.resolve(READY_TO_PAY);
      assert.deepEqual(await confirmedPurchases(tab), [byCard()]);
      assert.equal(readyRequests.length, 1, "So oft wird der Kauf beim Server angemeldet");
    });
  });

  test("Hat sich der Betrag geändert und läuft schon ein Kauf mit Karte, fordert eine Bestätigung aus dem alten Apple-Pay-Fenster nicht zu einem weiteren Klick auf", async () => {
    const consent = Promise.withResolvers();
    await withApplePay({ ready: consent.promise }, async ({ tab, readyRequests, answerWith }) => {
      await fill(tab, COMPLETE);
      await openApplePay(tab);
      answerWith({ session: sessionOf(NEW_AMOUNTS) });
      await changeAtStripe(tab, sessionOf(NEW_AMOUNTS));
      await buy(tab);
      await arrivesAtServer(tab, readyRequests);
      await confirmInApplePay(tab);
      await applePaySheetIs(tab, "failed");
      await tab.settle();
      const { text } = await tab.evaluate(SHOWN);
      assert.ok(!text.includes(AMOUNT_CHANGED), `Neben dem laufenden Kauf steht „${AMOUNT_CHANGED}“`);

      consent.resolve(READY_TO_PAY);
      assert.deepEqual(await confirmedPurchases(tab), [byCard({ total: NEW_AMOUNTS.today.amount })]);
    });
  });

  test("Während des Abmeldens bezahlt eine Bestätigung aus dem noch offenen Apple-Pay-Fenster nichts", async () => {
    await withApplePay({ ...SIGNED_IN, logout: new Promise(() => {}) }, async ({ tab, readyRequests, logoutRequests }) => {
      await fill(tab, { consent: true });
      await openApplePay(tab);
      await clickOnControl(tab, OTHER_ACCOUNT.de);
      await arrivesAtServer(tab, logoutRequests);
      await confirmInApplePay(tab);
      await applePaySheetIs(tab, "failed");
      await assertNothingSent({ tab, readyRequests });
    });
  });

  test("Während die Seite nach „Zurück“ das Konto prüft, bezahlt eine Bestätigung aus dem noch offenen Apple-Pay-Fenster nichts", async () => {
    await withApplePay(SIGNED_IN, async ({ tab, readyRequests, answerWith }) => {
      await fill(tab, { consent: true });
      await openApplePay(tab);
      answerWith({ subscription: new Promise(() => {}) });
      await tab.evaluate(RESTORED_FROM_CACHE);
      await confirmInApplePay(tab);
      await applePaySheetIs(tab, "failed");
      await assertNothingSent({ tab, readyRequests });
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
      assert.ok(!(await tab.evaluate(SHOWN)).text.includes(AMOUNT_CHANGED), `In der neuen Sitzung steht „${AMOUNT_CHANGED}“, obwohl der Betrag derselbe ist`);
      await assertNothingSent({ tab, readyRequests });

      if (!(await tab.evaluate(`${field("consent")}.checked`))) await fill(tab, { consent: true });
      await payWithApplePay(tab);
      await confirmedPurchases(tab);
      assert.deepEqual((await seenByStripe(tab)).confirmedSecrets, [SECOND_SECRET]);
      assert.deepEqual(readyRequests.map(({ body }) => body.kasse), [SECOND_KASSE]);
    });
  });
});

import assert from "node:assert/strict";
import { describe, test as nodeTest } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import {
  BUY_WITH_APPLE_PAY,
  applePayIsShown,
  applePayUnderMouse,
  assertNotPaid,
  becomeFree,
  clickOnApplePay,
  messagesInclude,
  nextTabStop,
  offeredForApplePay,
  payWithApplePay,
  withApplePayOn,
} from "./apple-pay-im-browser.js";
import {
  ACCOUNT_EXISTS,
  COMPLAINT,
  CONSENT,
  CONSENT_AFTER_NEW_TERMS,
  EMAIL,
  HALF_OFF_FOR_THREE_MONTHS,
  HTTP,
  KASSE,
  NAME,
  PHONE,
  READY_TO_PAY,
  RETURN_URL,
  RUNNING_SUBSCRIPTION,
  SHOWN,
  SKIP,
  STARTER,
  TERMS_AT_CONSENT,
  VOUCHER,
  WITHOUT_SUBSCRIPTION,
  assertAmounts,
  buy,
  buyButton,
  checkoutReady,
  clickOnControl,
  complaintAtField,
  confirmedPurchases,
  discountedSession,
  field,
  fill,
  json,
  paymentPage,
  redeemVoucher,
  sessionOf,
  shownConsent,
  shownManagement,
  shownOrder,
  visibleControl,
  wordsAtField,
} from "./bezahlseite.js";
import { NO_ANSWER, clickByText } from "./neue-seite-im-browser.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";
import { APPLE_PAY_BUTTONS, STRIPE_CONFIRMATION, applePayAtStripe, applePaySheet, applePaySheetIs, declineAtStripe, promotionAccepted } from "./stripe-attrappe.js";

const COMPLETE = { name: NAME, email: EMAIL, consent: true };
const OTHER_EMAIL = "moritz@kunde.example";
const ACCOUNT_EMAIL = "konto@kunde.example";
const SIGNED_IN = Object.freeze({ subscription: WITHOUT_SUBSCRIPTION, checkout: checkoutReady(ACCOUNT_EMAIL) });
const SECOND_KASSE = "cs_test_zweite";
const NEW_SESSION = checkoutReady(null, { kasse: SECOND_KASSE });
const EDITED_CONSENT = Object.freeze({ text: "Neuer Wortlaut der Zustimmung vom Server.", fassung: "fedcba9876543210" });
const ENGLISH_CONSENT = Object.freeze({ text: "I want it to start right away (wording from the server).", fassung: "aaaabbbbccccdddd" });
const TWICE = 2;
const THREE_TIMES = 3;
const TYPING_RESTS_MS = 1000;
const BETWEEN_KEYS_MS = 300;
const LIMIT_MS = 10_000;
const ONE_MINUTE_MS = 60_000;

const ACCOUNT_KNOWN = "Zu dieser E-Mail gibt es schon ein Konto. Abgebucht wurde nichts.";
const ACCOUNT_KNOWN_EN = "There is already an account for this email. Nothing was charged.";
const CHECK_EMAIL = "Bitte prüf deine E-Mail-Adresse.";
const CONSENT_CHANGED = "Der Zustimmungstext hat sich geändert. Bitte lies ihn und setz den Haken neu.";
const CONSENT_CHANGED_EN = "The consent text has changed. Please read it and tick the box again.";
const SESSION_EXPIRED = "Deine Sitzung war abgelaufen. Bitte gib dein Zahlungsmittel noch einmal ein.";
const NOT_WORKED = "Das hat nicht geklappt. Bitte versuch es noch einmal.";
const CHECKING = "Wir prüfen gerade deine Angaben. Gleich kannst du Apple Pay öffnen.";
const CHECKING_EN = "We are checking your details. You can open Apple Pay in a moment.";
const DECLINED = "Deine Karte wurde abgelehnt (Wortlaut von Stripe).";

const EMAIL_INVALID = json(HTTP.badRequest, { error: "email_invalid" });
const CHECKOUT_EXPIRED = json(HTTP.conflict, { error: "checkout_expired" });
const DISTURBED = json(HTTP.unavailable, { error: "account_check_unavailable" });
const consentOutdated = (zustimmung) => json(HTTP.conflict, { error: "consent_outdated", zustimmung });
const CHARGED = Object.freeze({ headers: { "Access-Control-Allow-Origin": "*" } });

const visit = paymentPage();
const openWithApplePay = withApplePayOn(visit);
const withApplePay = (given, check) => openWithApplePay({ testuhr: true, ...given }, check);
const test = (name, check) => nodeTest(name, { timeout: ZEITGRENZE_MS }, check);

const textOf = async (tab) => (await tab.evaluate(SHOWN)).text;

async function assertShown(tab, message) {
  const text = await textOf(tab);
  assert.ok(text.includes(message), `Es fehlt „${message}“ (gesehen: „${text}“)`);
}

async function assertNotShown(tab, message) {
  const text = await textOf(tab);
  assert.ok(!text.includes(message), `Es steht „${message}“ da (gesehen: „${text}“)`);
}

async function assertAsked(tab, precheckRequests, times) {
  await tab.ruhe();
  assert.equal(precheckRequests.length, times, "So oft hat die Seite den Server vorab gefragt");
}

async function clickApplePayArea(tab) {
  await clickOnApplePay(tab);
  await tab.ruhe();
}

const assertSheet = async (tab, state, when) => assert.equal(await applePaySheet(tab), state, `Zustand des Apple-Pay-Fensters ${when}`);

async function assertOneClickOpens(tab) {
  await clickApplePayArea(tab);
  await assertSheet(tab, "open", "nach einem einzigen Klick");
}

async function assertClickOnlyChecks({ tab, precheckRequests }) {
  const before = precheckRequests.length;
  await clickApplePayArea(tab);
  await assertSheet(tab, "closed", "nach dem Klick, der nur prüfen soll");
  await assertAsked(tab, precheckRequests, before + 1);
}

async function changeEmail(tab, email) {
  await fill(tab, { email });
  await uhrVorstellen(tab, TYPING_RESTS_MS);
}

const hasFocus = (tab, element) => tab.evaluate(`document.activeElement === ${element}`);

async function tickWithKeyboard(tab) {
  await tab.evaluate(`${field("consent")}.focus()`);
  await tab.press("Space");
  await tab.ruhe();
}

async function tabToApplePay(tab) {
  await tab.evaluate(`${buyButton("de")}.focus()`);
  return nextTabStop(tab);
}

describe("/app/bezahlen mit Apple Pay: Zur E-Mail gibt es schon ein Konto", { skip: SKIP }, () => {
  for (const { lang, browserLanguage, message, signIn } of [
    { lang: "de", browserLanguage: "de-DE", message: ACCOUNT_KNOWN, signIn: /^Anmelden und weiter$/ },
    { lang: "en", browserLanguage: "en-US", message: ACCOUNT_KNOWN_EN, signIn: /^Sign in and continue$/ },
  ]) {
    test(`Ohne einen Klick auf Apple Pay steht „${message}“ mit dem Knopf zur Anmeldung da, und ein Klick öffnet Apple Pay nicht`, async () => {
      await withApplePay({ lang, browserLanguage, precheck: ACCOUNT_EXISTS }, async ({ tab, precheckRequests, readyRequests }) => {
        await fill(tab, COMPLETE);
        await assertAsked(tab, precheckRequests, 1);
        assert.deepEqual(precheckRequests, [{ method: "POST", body: { kasse: KASSE, email: EMAIL, sprache: lang, zustimmung: { fassung: CONSENT.fassung } } }]);
        await assertShown(tab, message);
        assert.equal(await tab.evaluate(`Boolean(${visibleControl(signIn)})`), true, "Der Knopf zur Anmeldung fehlt");

        await clickApplePayArea(tab);
        await assertSheet(tab, "closed", "obwohl der Kauf scheitern würde");
        await assertShown(tab, message);
        assert.deepEqual(readyRequests, [], "Die Vorprüfung hält schon eine Zustimmung fest");
        await assertNotPaid(tab);
      });
    });
  }

  test("Trägt der Kunde danach eine freie E-Mail ein, verschwindet der Hinweis, und ein einziger Klick öffnet Apple Pay", async () => {
    const precheck = ({ email }) => (email === EMAIL ? ACCOUNT_EXISTS : READY_TO_PAY);
    await withApplePay({ precheck }, async ({ tab, precheckRequests }) => {
      await fill(tab, COMPLETE);
      await assertAsked(tab, precheckRequests, 1);
      await assertShown(tab, ACCOUNT_KNOWN);
      await fill(tab, { email: OTHER_EMAIL });
      await assertNotShown(tab, ACCOUNT_KNOWN);
      await uhrVorstellen(tab, TYPING_RESTS_MS);
      await assertAsked(tab, precheckRequests, TWICE);
      await assertOneClickOpens(tab);
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Auch bei den anderen Hindernissen bleibt Apple Pay zu, und der Kunde liest denselben Hinweis wie beim Kauf mit Karte", { skip: SKIP }, () => {
  test("Der Server nimmt die E-Mail nicht an: Der Hinweis steht am Feld, der Fokus springt erst nach einem Klick dorthin, und mit einer anderen E-Mail geht Apple Pay", async () => {
    await withApplePay({ precheck: EMAIL_INVALID }, async ({ tab, precheckRequests, answerWith }) => {
      await fill(tab, { name: NAME, email: EMAIL });
      await tickWithKeyboard(tab);
      await assertAsked(tab, precheckRequests, 1);
      const words = await tab.evaluate(wordsAtField("email"));
      assert.ok(words.includes(CHECK_EMAIL), `Am E-Mail-Feld fehlt „${CHECK_EMAIL}“ (gesehen: „${words}“)`);
      assert.equal(await hasFocus(tab, field("consent")), true, "Die Prüfung ohne Klick nimmt dem Haken den Fokus weg");

      await assertClickOnlyChecks({ tab, precheckRequests });
      assert.equal(await hasFocus(tab, field("email")), true, "Nach dem Klick hat das E-Mail-Feld nicht den Fokus");

      answerWith({ precheck: READY_TO_PAY });
      await changeEmail(tab, OTHER_EMAIL);
      await assertNotShown(tab, CHECK_EMAIL);
      await assertOneClickOpens(tab);
    });
  });

  test("Der Zustimmungstext ist neu: Er steht ohne Haken mit einem Hinweis da, und nach dem neuen Haken öffnet ein einziger Klick Apple Pay", async () => {
    const precheck = ({ zustimmung }) => (zustimmung.fassung === EDITED_CONSENT.fassung ? READY_TO_PAY : consentOutdated(EDITED_CONSENT));
    await withApplePay({ precheck }, async ({ tab, precheckRequests }) => {
      await fill(tab, COMPLETE);
      await assertAsked(tab, precheckRequests, 1);
      await assertShown(tab, CONSENT_CHANGED);
      await assertShown(tab, EDITED_CONSENT.text);
      assert.equal(await tab.evaluate(`${field("consent")}.checked`), false, "Der Haken gilt noch für den alten Text");
      await clickApplePayArea(tab);
      await assertSheet(tab, "closed", "ohne Haken am neuen Text");

      await fill(tab, { consent: true });
      await assertAsked(tab, precheckRequests, TWICE);
      await assertOneClickOpens(tab);
    });
  });

  test("Nur die AGB haben sich geändert, der Text am Haken ist gleich geblieben: Der Haken ist weg, ein Hinweis bittet um einen neuen, und damit öffnet ein einziger Klick Apple Pay", async () => {
    const precheck = ({ zustimmung }) => (zustimmung.fassung === CONSENT_AFTER_NEW_TERMS.fassung ? READY_TO_PAY : consentOutdated(CONSENT_AFTER_NEW_TERMS));
    await withApplePay({ precheck }, async ({ tab, precheckRequests }) => {
      await fill(tab, COMPLETE);
      await assertAsked(tab, precheckRequests, 1);
      await assertShown(tab, CONSENT_CHANGED);
      assert.equal(await tab.evaluate(`${field("consent")}.checked`), false, "Der Haken gilt noch für die alten AGB");
      await clickApplePayArea(tab);
      await assertSheet(tab, "closed", "ohne neuen Haken");
      await assertNotPaid(tab);

      await fill(tab, { consent: true });
      await assertAsked(tab, precheckRequests, TWICE);
      await assertOneClickOpens(tab);
    });
  });

  test("Die Kasse ist abgelaufen: Eine neue steht mit einem Hinweis da, der Fokus bleibt am Haken, der erste Klick prüft sie, und der nächste öffnet Apple Pay", async () => {
    const precheck = ({ kasse }) => (kasse === SECOND_KASSE ? READY_TO_PAY : CHECKOUT_EXPIRED);
    await withApplePay({ precheck }, async ({ tab, precheckRequests, orders, answerWith }) => {
      answerWith({ checkout: NEW_SESSION });
      await fill(tab, { name: NAME, email: EMAIL });
      await tickWithKeyboard(tab);
      await assertAsked(tab, precheckRequests, 1);
      await shownOrder(tab);
      await applePayIsShown(tab);
      await assertShown(tab, SESSION_EXPIRED);
      assert.equal(orders.length, TWICE, "So viele Kassen hat die Seite bestellt");
      assert.equal(await hasFocus(tab, field("consent")), true, "Beim Laden der neuen Kasse geht der Fokus verloren");

      await assertClickOnlyChecks({ tab, precheckRequests });
      await assertOneClickOpens(tab);
    });
  });

  test("Es ist schon bezahlt: Der Browser geht ohne Klick zur Rückkehr-Adresse, ohne neue Zahlung", async () => {
    await withApplePay({ precheck: json(HTTP.conflict, { error: "already_paid", rueckkehr: RETURN_URL }) }, async ({ tab, precheckRequests }) => {
      await fill(tab, COMPLETE);
      await assertAsked(tab, precheckRequests, 1);
      await tab.until("Der Browser ist auf der Rückkehr-Adresse vom Server", `location.href === ${JSON.stringify(RETURN_URL)}`);
      assert.ok(!tab.requests.includes(STRIPE_CONFIRMATION), "Bei Stripe wird noch einmal bezahlt");
    });
  });

  test("Der angemeldete Kunde hat inzwischen ein Abo: Es steht ohne Klick da, ohne neue Zahlung", async () => {
    await withApplePay({ ...SIGNED_IN, precheck: json(HTTP.conflict, { error: "subscription_exists", zustand: "aktiv" }) }, async ({ tab, precheckRequests, answerWith }) => {
      answerWith({ subscription: RUNNING_SUBSCRIPTION });
      await fill(tab, { consent: true });
      await assertAsked(tab, precheckRequests, 1);
      await shownManagement(tab);
      assert.ok(!tab.requests.includes(STRIPE_CONFIRMATION), "Bei Stripe wird noch einmal bezahlt");
    });
  });

  test("Nennt der Server jede Kasse abgelaufen, bestellt die Seite ohne Zutun des Kunden höchstens eine zweite", async () => {
    const answersBeforeSilence = [CHECKOUT_EXPIRED, CHECKOUT_EXPIRED, CHECKOUT_EXPIRED];
    const precheck = () => answersBeforeSilence.pop() ?? new Promise(() => {});
    await withApplePay({ precheck }, async ({ tab, precheckRequests, orders, answerWith }) => {
      answerWith({ checkout: NEW_SESSION });
      await fill(tab, COMPLETE);
      await uhrVorstellen(tab, ONE_MINUTE_MS);
      assert.equal(orders.length, TWICE, "So viele Kassen hat die Seite nach einer Minute bestellt");
      await assertAsked(tab, precheckRequests, 1);
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Der Server nimmt die E-Mail ohne Klick nicht an", { skip: SKIP }, () => {
  async function emailRejectedWhileTyping({ tab, precheckRequests }) {
    await fill(tab, { name: NAME, consent: true });
    await changeEmail(tab, EMAIL);
    await assertAsked(tab, precheckRequests, 1);
    assert.equal(await hasFocus(tab, field("email")), true, "Der Kunde steht nicht mehr im E-Mail-Feld");
    assert.deepEqual(await complaintAtField(tab, "email"), COMPLAINT.email, "Nach der Ablehnung des Servers fehlt die Meldung");
  }

  test("Ist die neue Adresse erst halb getippt, bleibt die Meldung stehen", async () => {
    await withApplePay({ precheck: EMAIL_INVALID }, async (visitor) => {
      await emailRejectedWhileTyping(visitor);
      await fill(visitor.tab, { email: "max@" });
      assert.deepEqual(await complaintAtField(visitor.tab, "email"), COMPLAINT.email);
    });
  });

  test("Verlässt der Kunde das Feld mit der Tabulatortaste, ohne etwas zu ändern, bleibt die Meldung stehen", async () => {
    await withApplePay({ precheck: EMAIL_INVALID }, async (visitor) => {
      await emailRejectedWhileTyping(visitor);
      await visitor.tab.press("Tab");
      assert.equal(await hasFocus(visitor.tab, field("email")), false, "Der Kunde steht noch im E-Mail-Feld");
      assert.deepEqual(await complaintAtField(visitor.tab, "email"), COMPLAINT.email);
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Wann die Seite den Server von selbst fragt", { skip: SKIP }, () => {
  test("Der Kunde tippt die E-Mail zuletzt: Erst nach einer Sekunde Ruhe geht genau eine Anfrage hinaus, mit der fertigen Adresse", async () => {
    await withApplePay({}, async ({ tab, precheckRequests }) => {
      await fill(tab, { name: NAME, consent: true });
      await tab.evaluate(`${field("email")}.focus()`);
      for (const letter of EMAIL) {
        await uhrVorstellen(tab, BETWEEN_KEYS_MS);
        await tab.type(letter);
      }
      await uhrVorstellen(tab, TYPING_RESTS_MS - 1);
      await assertAsked(tab, precheckRequests, 0);
      await uhrVorstellen(tab, 1);
      assert.deepEqual(precheckRequests.map(({ body }) => body.email), [EMAIL]);
      await assertOneClickOpens(tab);
    });
  });

  test("Verlässt der Kunde das E-Mail-Feld, fragt die Seite sofort und danach nicht noch einmal", async () => {
    await withApplePay({}, async ({ tab, precheckRequests }) => {
      await fill(tab, { name: NAME, consent: true });
      await fill(tab, { email: EMAIL });
      await tab.press("Tab");
      await assertAsked(tab, precheckRequests, 1);
      await uhrVorstellen(tab, TYPING_RESTS_MS);
      await assertAsked(tab, precheckRequests, 1);
    });
  });

  test("Ändert der Kunde nach dem Ja nur den Namen, fragt die Seite nicht neu, und ein einziger Klick öffnet Apple Pay", async () => {
    await withApplePay({}, async ({ tab, precheckRequests }) => {
      await fill(tab, COMPLETE);
      await assertAsked(tab, precheckRequests, 1);
      await fill(tab, { name: "Moritz Muster" });
      await uhrVorstellen(tab, TYPING_RESTS_MS);
      await assertAsked(tab, precheckRequests, 1);
      await assertOneClickOpens(tab);
    });
  });

  test("Der angemeldete Kunde setzt nur den Haken: Die Seite fragt einmal, danach öffnet ein einziger Klick Apple Pay", async () => {
    await withApplePay(SIGNED_IN, async ({ tab, precheckRequests }) => {
      await fill(tab, { consent: true });
      await assertAsked(tab, precheckRequests, 1);
      await assertOneClickOpens(tab);
    });
  });

  test("Das Gerät kann kein Apple Pay: Beim Ausfüllen und beim Kauf mit Karte fragt die Seite nie vorab", async () => {
    await visit({ search: "?tarif=starter", reducedMotion: true, testuhr: true }, async ({ tab, precheckRequests }) => {
      await shownOrder(tab);
      await applePayAtStripe(tab, { available: false });
      await fill(tab, COMPLETE);
      await uhrVorstellen(tab, TYPING_RESTS_MS);
      await buy(tab);
      assert.equal((await confirmedPurchases(tab)).length, 1);
      await assertAsked(tab, precheckRequests, 0);
    });
  });

  test("Apple Pay erscheint erst, wenn schon alles ausgefüllt ist: Dann fragt die Seite, und ein einziger Klick öffnet Apple Pay", async () => {
    await withApplePay({}, async ({ tab, precheckRequests }) => {
      await applePayAtStripe(tab, { available: false });
      await fill(tab, COMPLETE);
      await assertAsked(tab, precheckRequests, 0);
      await applePayAtStripe(tab, { available: true });
      await assertAsked(tab, precheckRequests, 1);
      await assertOneClickOpens(tab);
    });
  });

  test("Lief die Kasse beim Kauf mit Karte ab, prüft die Seite die neue von selbst, der Hinweis bleibt stehen, und ein einziger Klick öffnet Apple Pay", async () => {
    await withApplePay({ ready: CHECKOUT_EXPIRED }, async ({ tab, precheckRequests, answerWith }) => {
      await fill(tab, COMPLETE);
      await assertAsked(tab, precheckRequests, 1);
      answerWith({ checkout: NEW_SESSION });
      await buy(tab);
      await messagesInclude(tab, SESSION_EXPIRED);
      await applePayIsShown(tab);
      await tab.ruhe();
      assert.deepEqual(precheckRequests.map(({ body }) => body.kasse), [KASSE, SECOND_KASSE]);
      await assertShown(tab, SESSION_EXPIRED);
      await assertOneClickOpens(tab);
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Der Kunde klickt, während der Server noch prüft", { skip: SKIP }, () => {
  const SPOKEN = `[...document.querySelectorAll('main [role="status"]')].filter((element) => element.checkVisibility()).map((element) => element.innerText.trim()).filter(Boolean)`;

  for (const { lang, browserLanguage, message } of [
    { lang: "de", browserLanguage: "de-DE", message: CHECKING },
    { lang: "en", browserLanguage: "en-US", message: CHECKING_EN },
  ]) {
    test(`Apple Pay bleibt zu, und „${message}“ wird vorgelesen; nach dem Ja verschwindet der Satz, der Fokus liegt auf Apple Pay, und der nächste Klick öffnet es`, async () => {
      const check = Promise.withResolvers();
      await withApplePay({ lang, browserLanguage, precheck: check.promise }, async ({ tab, precheckRequests }) => {
        await fill(tab, COMPLETE);
        await assertAsked(tab, precheckRequests, 1);
        assert.deepEqual(await tab.evaluate(SPOKEN), [], "Ohne Klick steht schon ein Satz zur Prüfung da");
        await clickApplePayArea(tab);
        await assertSheet(tab, "closed", "während der Server prüft");
        assert.deepEqual(await tab.evaluate(SPOKEN), [message]);
        await assertAsked(tab, precheckRequests, 1);

        check.resolve(READY_TO_PAY);
        await tab.until("Der Satz zur Prüfung ist weg", `${SPOKEN}.length === 0`);
        assert.equal(await hasFocus(tab, `${APPLE_PAY_BUTTONS}[0]`), true, "Der Knopf von Stripe hat nicht den Fokus");
        await assertSheet(tab, "closed", "nach dem Ja, ohne neuen Klick");
        await assertOneClickOpens(tab);
      });
    });
  }

  for (const { key, name } of [{ key: "Enter", name: "Eingabetaste" }, { key: "Space", name: "Leertaste" }]) {
    test(`Die ${name} wirkt wie der Klick: Während der Prüfung und danach gibt es genau einen Halt für Apple Pay, und nach dem Ja öffnet sie es`, async () => {
      const check = Promise.withResolvers();
      await withApplePay({ precheck: check.promise }, async ({ tab, precheckRequests }) => {
        await fill(tab, COMPLETE);
        await assertAsked(tab, precheckRequests, 1);
        assert.deepEqual(await offeredForApplePay(tab), [{ role: "button", name: BUY_WITH_APPLE_PAY.de }]);
        assert.equal(await tabToApplePay(tab), BUY_WITH_APPLE_PAY.de, "Halt nach dem Kaufknopf während der Prüfung");
        assert.doesNotMatch(await nextTabStop(tab), /Apple Pay/, "Während der Prüfung gibt es einen zweiten Halt");

        await tabToApplePay(tab);
        await tab.press(key);
        await assertShown(tab, CHECKING);
        await assertSheet(tab, "closed", "während der Server prüft");

        check.resolve(READY_TO_PAY);
        await tab.until("Apple Pay hat den Fokus", `document.activeElement === ${APPLE_PAY_BUTTONS}[0]`);
        assert.equal(await tabToApplePay(tab), "Apple Pay", "Halt nach dem Kaufknopf nach dem Ja");
        await tab.press(key);
        await applePaySheetIs(tab, "open");
      });
    });
  }

  test("Auf dem Handy (320 px) steht der Satz ganz im Bild, verschiebt den Apple-Pay-Knopf nicht, und ohne ihn bleibt darunter keine Lücke", async () => {
    const ROUNDING_PX = 1;
    const LINE_SPACE_BELOW_STRIPE_FRAME_PX = 4;
    const MAX_GAP_PX = LINE_SPACE_BELOW_STRIPE_FRAME_PX + ROUNDING_PX;
    const topOfApplePay = `Math.round(${APPLE_PAY_BUTTONS}[0].getBoundingClientRect().top - ${buyButton("de")}.getBoundingClientRect().top)`;
    const gapBelow = `Math.round(${buyButton("de")}.form.getBoundingClientRect().bottom - ${APPLE_PAY_BUTTONS}[0].getBoundingClientRect().bottom)`;
    const sentence = `(({ left, right, bottom }) => ({ left, right, belowApplePay: bottom > ${APPLE_PAY_BUTTONS}[0].getBoundingClientRect().bottom }))((() => {
      const range = document.createRange();
      range.selectNodeContents([...document.querySelectorAll('main [role="status"]')].find((element) => element.innerText.trim() === ${JSON.stringify(CHECKING)}));
      return range.getBoundingClientRect();
    })())`;
    const check = Promise.withResolvers();
    await withApplePay({ size: PHONE, precheck: check.promise }, async ({ tab, precheckRequests }) => {
      const before = await tab.evaluate(topOfApplePay);
      await fill(tab, COMPLETE);
      await assertAsked(tab, precheckRequests, 1);
      const gapBefore = await tab.evaluate(gapBelow);
      assert.ok(gapBefore <= MAX_GAP_PX, `Ohne den Satz bleiben ${gapBefore} px Lücke unter Apple Pay, erlaubt sind ${MAX_GAP_PX}`);

      await clickApplePayArea(tab);
      await assertShown(tab, CHECKING);
      const { left, right, belowApplePay } = await tab.evaluate(sentence);
      assert.ok(left >= 0 && right <= PHONE.width, `Der Satz reicht von ${left} bis ${right} px, das Fenster ist ${PHONE.width} px breit`);
      assert.equal(belowApplePay, true, "Der Satz steht nicht unter Apple Pay");
      assert.equal(await tab.evaluate(topOfApplePay), before, "Abstand von Apple Pay zum Kaufknopf, während der Satz dasteht");

      check.resolve(READY_TO_PAY);
      await tab.until("Der Satz zur Prüfung ist weg", `!${SHOWN}.text.includes(${JSON.stringify(CHECKING)})`);
      const gapAfter = await tab.evaluate(gapBelow);
      assert.ok(gapAfter <= MAX_GAP_PX, `Nach dem Ja bleiben ${gapAfter} px Lücke unter Apple Pay, erlaubt sind ${MAX_GAP_PX}`);
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Die Vorprüfung geht gerade nicht", { skip: SKIP }, () => {
  const NEVER = new Promise(() => {});
  const FAILURES = [
    { what: "Die Kontoprüfung ist gestört (503)", precheck: DISTURBED, waitMs: 0 },
    { what: "Die Aufrufgrenze ist erreicht (429)", precheck: json(HTTP.tooMany, { error: "too_many_requests" }), waitMs: 0 },
    { what: "Der Server kennt die Adresse noch nicht (404)", precheck: json(HTTP.notFound, { error: "not_found" }), waitMs: 0 },
    { what: "Es gibt kein Netz", precheck: NO_ANSWER, waitMs: 0 },
    { what: "Der Server antwortet 10 Sekunden nicht", precheck: NEVER, waitMs: LIMIT_MS },
  ];

  for (const { what, precheck, waitMs } of FAILURES) {
    test(`${what}: „${NOT_WORKED}“ steht da, der nächste Klick prüft genau einmal neu, und nach dem Ja öffnet der Klick danach Apple Pay`, async () => {
      await withApplePay({ precheck }, async ({ tab, precheckRequests, answerWith }) => {
        await fill(tab, COMPLETE);
        await assertAsked(tab, precheckRequests, 1);
        await uhrVorstellen(tab, waitMs);
        await assertShown(tab, NOT_WORKED);

        answerWith({ precheck: READY_TO_PAY });
        await assertClickOnlyChecks({ tab, precheckRequests });
        await assertNotShown(tab, NOT_WORKED);
        await assertOneClickOpens(tab);
      });
    });

    test(`${what}: Der Kauf mit Karte klappt trotzdem`, async () => {
      await withApplePay({ precheck }, async ({ tab, precheckRequests }) => {
        await fill(tab, COMPLETE);
        await assertAsked(tab, precheckRequests, 1);
        await uhrVorstellen(tab, waitMs);
        await buy(tab);
        assert.deepEqual((await confirmedPurchases(tab)).map(({ email, paidWith }) => ({ email, paidWith })), [{ email: EMAIL, paidWith: undefined }]);
      });
    });
  }

  test("Kommt das Ja erst nach den 10 Sekunden, bleibt Apple Pay zu, bis ein Klick neu geprüft hat", async () => {
    const check = Promise.withResolvers();
    await withApplePay({ precheck: check.promise }, async ({ tab, precheckRequests, answerWith }) => {
      await fill(tab, COMPLETE);
      await assertAsked(tab, precheckRequests, 1);
      await uhrVorstellen(tab, LIMIT_MS);
      await assertShown(tab, NOT_WORKED);
      check.resolve(READY_TO_PAY);
      await tab.ruhe();
      await assertShown(tab, NOT_WORKED);

      answerWith({ precheck: READY_TO_PAY });
      await assertClickOnlyChecks({ tab, precheckRequests });
      await assertOneClickOpens(tab);
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Die Angaben ändern sich, während der Server noch die alten prüft", { skip: SKIP }, () => {
  test("Die Ablehnung der alten E-Mail kommt nach dem Ja zur neuen: Sie ändert nichts, und ein einziger Klick öffnet Apple Pay", async () => {
    const old = Promise.withResolvers();
    await withApplePay({ precheck: ({ email }) => (email === EMAIL ? old.promise : READY_TO_PAY) }, async ({ tab, precheckRequests }) => {
      await fill(tab, COMPLETE);
      await changeEmail(tab, OTHER_EMAIL);
      await assertAsked(tab, precheckRequests, TWICE);
      old.resolve(ACCOUNT_EXISTS);
      await tab.ruhe();
      await assertNotShown(tab, ACCOUNT_KNOWN);
      await assertOneClickOpens(tab);
    });
  });

  test("Das Ja zur alten E-Mail kommt nach der Ablehnung der neuen: Der Hinweis bleibt, und ein Klick öffnet Apple Pay nicht", async () => {
    const old = Promise.withResolvers();
    await withApplePay({ precheck: ({ email }) => (email === EMAIL ? old.promise : ACCOUNT_EXISTS) }, async ({ tab, precheckRequests }) => {
      await fill(tab, COMPLETE);
      await changeEmail(tab, OTHER_EMAIL);
      await assertAsked(tab, precheckRequests, TWICE);
      old.resolve(READY_TO_PAY);
      await tab.ruhe();
      await assertShown(tab, ACCOUNT_KNOWN);
      await assertClickOnlyChecks({ tab, precheckRequests });
    });
  });

  test("Der Kunde stellt nach dem Ja in einem zweiten Tab auf Englisch um: Apple Pay geht zu, am Haken stehen nur noch der englische Satz mit Link auf die englischen AGB und der englische Zustimmungstext, ohne Haken und mit Hinweis, und nach dem neuen Haken öffnet ein einziger Klick", async () => {
    const precheck = ({ sprache, zustimmung }) => (sprache === "en" && zustimmung.fassung !== ENGLISH_CONSENT.fassung ? consentOutdated(ENGLISH_CONSENT) : READY_TO_PAY);
    await withApplePay({ precheck }, async ({ tab, precheckRequests }) => {
      await fill(tab, COMPLETE);
      await assertAsked(tab, precheckRequests, 1);
      await tab.cdp("Runtime.evaluate", { expression: `void (window.secondTab = open("/agb"))`, userGesture: true });
      await tab.until("Der zweite Tab ist offen", `secondTab.location.pathname.startsWith("/agb") && secondTab.document.readyState === "complete"`);
      const chosen = await tab.evaluate(clickByText("footer button", "EN").replaceAll("document.", "secondTab.document."));
      assert.equal(chosen, true, "Im zweiten Tab fehlt der Knopf „EN“");
      await assertAsked(tab, precheckRequests, TWICE);
      await assertShown(tab, CONSENT_CHANGED_EN);
      const { sentence, link } = TERMS_AT_CONSENT.en;
      assert.deepEqual(await shownConsent(tab), { checked: false, text: `${sentence} ${ENGLISH_CONSENT.text}`, links: [link], boxes: 1 });
      await clickApplePayArea(tab);
      await assertSheet(tab, "closed", "ohne Haken am englischen Text");

      await fill(tab, { consent: true });
      await assertAsked(tab, precheckRequests, THREE_TIMES);
      await assertOneClickOpens(tab);
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Ein Kauf beginnt, während der Server noch prüft", { skip: SKIP }, () => {
  for (const { what, late } of [
    { what: "es gibt schon ein Konto", late: ACCOUNT_EXISTS },
    { what: "die Kasse ist abgelaufen", late: CHECKOUT_EXPIRED },
  ]) {
    test(`Die späte Ablehnung „${what}“ ändert nichts am Kauf mit Karte: Es wird genau einmal bezahlt`, async () => {
      const check = Promise.withResolvers();
      const consent = Promise.withResolvers();
      await withApplePay({ precheck: check.promise, ready: consent.promise }, async ({ tab, precheckRequests, readyRequests, orders }) => {
        await fill(tab, COMPLETE);
        await assertAsked(tab, precheckRequests, 1);
        await buy(tab);
        await tab.ruhe();
        assert.equal(readyRequests.length, 1, "Der Kauf kommt nicht beim Server an");
        check.resolve(late);
        await tab.ruhe();
        assert.deepEqual((await tab.evaluate(SHOWN)).messages, [], "Die späte Ablehnung steht neben dem laufenden Kauf");
        assert.equal(orders.length, 1, "Die Seite lädt mitten im Kauf eine neue Kasse");

        consent.resolve(READY_TO_PAY);
        assert.equal((await confirmedPurchases(tab)).length, 1);
      });
    });
  }

  test("Der Kunde wartet nicht auf Apple Pay und kauft mit Karte: Der Satz zur Prüfung verschwindet", async () => {
    await withApplePay({ precheck: new Promise(() => {}), ready: new Promise(() => {}) }, async ({ tab, precheckRequests }) => {
      await fill(tab, COMPLETE);
      await assertAsked(tab, precheckRequests, 1);
      await clickApplePayArea(tab);
      await assertShown(tab, CHECKING);
      await buy(tab);
      await tab.ruhe();
      await assertNotShown(tab, CHECKING);
    });
  });

  async function cardIsDeclinedAfter(answerArrives, { visitor: { tab, precheckRequests }, charge }) {
    await fill(tab, COMPLETE);
    await assertAsked(tab, precheckRequests, 1);
    await declineAtStripe(tab, DECLINED);
    await buy(tab);
    await confirmedPurchases(tab);
    await answerArrives(tab);
    await tab.ruhe();
    charge.resolve(CHARGED);
    await messagesInclude(tab, DECLINED);
    await becomeFree(tab);
  }

  test("Das Ja kommt während des Kaufs, dann lehnt Stripe die Karte ab: Ein einziger Klick öffnet Apple Pay, ohne neue Prüfung", async () => {
    const check = Promise.withResolvers();
    const charge = Promise.withResolvers();
    await withApplePay({ precheck: check.promise, confirmationReply: charge.promise }, async (visitor) => {
      await cardIsDeclinedAfter(() => check.resolve(READY_TO_PAY), { visitor, charge });
      await assertOneClickOpens(visitor.tab);
      assert.equal(visitor.precheckRequests.length, 1, "So oft hat die Seite den Server vorab gefragt");
    });
  });

  for (const { what, arrives } of [
    { what: "Eine Ablehnung kommt", arrives: (check) => check.resolve(ACCOUNT_EXISTS) },
    { what: "Eine Störung (503) kommt", arrives: (check) => check.resolve(DISTURBED) },
    { what: "Die 10 Sekunden enden", arrives: (check, tab) => uhrVorstellen(tab, LIMIT_MS) },
  ]) {
    test(`${what} während des Kaufs, dann lehnt Stripe die Karte ab: Auf der Seite steht nur die Ablehnung von Stripe, der nächste Klick prüft einmal neu, und der danach öffnet Apple Pay`, async () => {
      const check = Promise.withResolvers();
      const charge = Promise.withResolvers();
      await withApplePay({ precheck: check.promise, confirmationReply: charge.promise }, async (visitor) => {
        const { tab, answerWith } = visitor;
        await cardIsDeclinedAfter((current) => arrives(check, current), { visitor, charge });
        assert.deepEqual((await tab.evaluate(SHOWN)).messages, [DECLINED]);

        answerWith({ precheck: READY_TO_PAY });
        await assertClickOnlyChecks(visitor);
        await assertNotShown(tab, CHECKING);
        await assertOneClickOpens(tab);
      });
    });
  }
});

describe("/app/bezahlen mit Apple Pay: Die Vorprüfung nennt die Kasse abgelaufen, während der Kunde noch einen Gutschein einlöst oder entfernt", { skip: SKIP }, () => {
  const HALF_OFF = discountedSession(HALF_OFF_FOR_THREE_MONTHS);
  const REDEEMED = "Gutschein MIDAS eingelöst";

  async function checkoutExpiresDuring(changeVoucher, { search = "?tarif=starter", ready = READY_TO_PAY }, check) {
    const precheck = Promise.withResolvers();
    const voucher = Promise.withResolvers();
    const given = { search, ready, promotionCodes: { MIDAS: HALF_OFF }, precheck: ({ kasse }) => (kasse === SECOND_KASSE ? READY_TO_PAY : precheck.promise) };
    await withApplePay(given, async (visitor) => {
      const { tab, precheckRequests, answerWith } = visitor;
      await fill(tab, { name: NAME, email: EMAIL });
      answerWith({ checkout: NEW_SESSION, promotionReply: voucher.promise });
      await changeVoucher(tab);
      await tab.ruhe();
      answerWith({ promotionReply: undefined });
      await fill(tab, { consent: true });
      await assertAsked(tab, precheckRequests, 1);
      precheck.resolve(CHECKOUT_EXPIRED);
      await tab.ruhe();
      await check({ ...visitor, voucher });
    });
  }

  async function newCheckout({ tab, orders }) {
    await messagesInclude(tab, SESSION_EXPIRED);
    await tab.ruhe();
    const seen = await shownOrder(tab);
    assert.equal(orders.length, TWICE, "So viele Kassen hat die Seite bestellt");
    return seen;
  }

  const redeem = (tab) => redeemVoucher(tab, "MIDAS");

  test("Der Code gilt: In der neuen Kasse ist er eingelöst, und der Preis mit Rabatt steht da", async () => {
    await checkoutExpiresDuring(redeem, {}, async ({ tab, orders, voucher }) => {
      voucher.resolve(promotionAccepted(HALF_OFF));
      const seen = await newCheckout({ tab, orders });
      assertAmounts(seen, { today: HALF_OFF_FOR_THREE_MONTHS.first.today });
      await assertShown(tab, REDEEMED);
    });
  });

  test("Der Kunde entfernt den Code: In der neuen Kasse kommt er nicht wieder, und der normale Preis steht da", async () => {
    const remove = (tab) => clickOnControl(tab, VOUCHER.de.remove);
    await checkoutExpiresDuring(remove, { search: "?tarif=starter&gutschein=MIDAS" }, async ({ tab, orders, voucher }) => {
      voucher.resolve(promotionAccepted(sessionOf(STARTER)));
      const seen = await newCheckout({ tab, orders });
      assertAmounts(seen, { today: STARTER.today });
      await assertNotShown(tab, REDEEMED);
    });
  });

  test("Der Kunde klickt vor der Antwort zum Gutschein noch auf den Kaufknopf: Es gibt genau eine neue Kasse mit eingelöstem Code, und bezahlt ist nichts", async () => {
    const ready = ({ kasse }) => (kasse === SECOND_KASSE ? READY_TO_PAY : CHECKOUT_EXPIRED);
    await checkoutExpiresDuring(redeem, { ready }, async ({ tab, orders, voucher }) => {
      assert.equal(orders.length, 1, "So viele Kassen hat die Seite bestellt, bevor Stripe zum Gutschein geantwortet hat");
      await buy(tab);
      await tab.ruhe();
      voucher.resolve(promotionAccepted(HALF_OFF));
      const seen = await newCheckout({ tab, orders });
      assertAmounts(seen, { today: HALF_OFF_FOR_THREE_MONTHS.first.today });
      await assertNotPaid(tab);
    });
  });
});

describe("/app/bezahlen mit Apple Pay: Der Server lehnt erst den Kauf selbst ab", { skip: SKIP }, () => {
  test("Die Vorprüfung sagte Ja, beim Bestätigen in Apple Pay gibt es schon ein Konto: Der Grund steht da, und der nächste Klick prüft neu, statt Apple Pay zu öffnen", async () => {
    await withApplePay({ ready: ACCOUNT_EXISTS }, async ({ tab, precheckRequests, answerWith }) => {
      await fill(tab, COMPLETE);
      await assertAsked(tab, precheckRequests, 1);
      await payWithApplePay(tab);
      await applePaySheetIs(tab, "failed");
      await becomeFree(tab);
      await assertShown(tab, ACCOUNT_KNOWN);
      await assertNotPaid(tab);

      answerWith({ precheck: ACCOUNT_EXISTS });
      await clickApplePayArea(tab);
      await assertSheet(tab, "failed", "nach dem nächsten Klick");
      await assertAsked(tab, precheckRequests, TWICE);
      await assertShown(tab, ACCOUNT_KNOWN);
    });
  });

  test("Der Kauf mit Karte scheitert an einem vorhandenen Konto, dann kommt ein spätes Ja der Vorprüfung: Apple Pay bleibt zu, und der Hinweis bleibt stehen", async () => {
    const check = Promise.withResolvers();
    await withApplePay({ precheck: check.promise, ready: ACCOUNT_EXISTS }, async ({ tab, precheckRequests, answerWith }) => {
      await fill(tab, COMPLETE);
      await assertAsked(tab, precheckRequests, 1);
      await buy(tab);
      await messagesInclude(tab, ACCOUNT_KNOWN);
      await becomeFree(tab);
      check.resolve(READY_TO_PAY);
      await tab.ruhe();
      await assertShown(tab, ACCOUNT_KNOWN);
      assert.equal(await tab.evaluate(applePayUnderMouse), BUY_WITH_APPLE_PAY.de, "Das trifft die Maus in der Mitte von Apple Pay");

      answerWith({ precheck: ACCOUNT_EXISTS });
      await assertClickOnlyChecks({ tab, precheckRequests });
      await assertShown(tab, ACCOUNT_KNOWN);
    });
  });
});

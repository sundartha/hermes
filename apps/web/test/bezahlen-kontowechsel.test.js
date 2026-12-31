import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import {
  ANONYMOUS,
  EMAIL,
  ENDED_SUBSCRIPTION,
  HALF_OFF_FOR_THREE_MONTHS,
  HTTP,
  OTHER_ACCOUNT,
  SHOWN,
  SIGNED_OUT,
  SIGNED_OUT_VIA_WORKOS,
  SKIP,
  SUBSCRIPTION_ENDED,
  VOUCHER,
  WITHOUT_SUBSCRIPTION,
  WORKOS_LOGOUT,
  assertNothingSent,
  atSignIn,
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
  pressWithKeyboard,
  redeemVoucher,
  shownOrder,
  typeVoucher,
  visibleControl,
} from "./bezahlseite.js";
import { NO_ANSWER } from "./neue-seite-im-browser.js";
import { endSessionAtStripe, promotionRefused, seenByStripe } from "./stripe-attrappe.js";

const SIGNED_IN = Object.freeze({ search: "?tarif=starter", reducedMotion: true, subscription: WITHOUT_SUBSCRIPTION, checkout: checkoutReady(EMAIL) });
const SIGNED_IN_AS = Object.freeze({ de: "Angemeldet als max@kunde.example", en: "Signed in as max@kunde.example" });
const SIGN_OUT_FAILED = Object.freeze({ de: "Das Abmelden hat nicht geklappt. Bitte versuch es noch einmal.", en: "Signing out didn’t work. Please try again." });
const STRANGER = "fremd@kunde.example";
const SECOND_KASSE = "cs_test_zweite";
const BROWSER_STAYS = Object.freeze({ status: HTTP.noContent });
const SERVER_ERROR = json(HTTP.serverError, {});
const MOST_TRIES = 100;
const LINK_WITH_VOUCHER = "?tarif=starter&gutschein=SOMMER26";
const HALF_OFF = discountedSession(HALF_OFF_FOR_THREE_MONTHS);
const NOT_VALID = "Dieser Gutscheincode gilt nicht";
const NOT_CHECKED = "Wir konnten den Gutschein gerade nicht prüfen";
const VOUCHER_LIMIT_MS = 10_000;

const visit = paymentPage();
const whenSignedIn = (given, check) =>
  visit({ ...SIGNED_IN, ...given }, async (visitor) => {
    await shownOrder(visitor.tab);
    await check(visitor);
  });

function isAbovePaymentField(wording) {
  const holding = [...document.querySelectorAll("main *")].filter((element) => element.checkVisibility() && element.innerText?.replace(/\s+/g, " ").includes(wording));
  const line = holding.at(-1)?.getBoundingClientRect();
  return Boolean(line) && line.bottom <= document.querySelector("main iframe").getBoundingClientRect().top;
}

const ALERTS = `[...document.querySelectorAll('[role="alert"]')].filter((alert) => alert.checkVisibility()).map((alert) => alert.innerText.trim())`;
const atWorkos = (tab) => tab.until("Der Browser steht auf der Abmeldung von WorkOS", `location.href === ${JSON.stringify(WORKOS_LOGOUT)}`);
const isFreeAgain = (tab, what, button) => tab.until(`${what} lässt sich wieder drücken`, `(${button})?.matches(":enabled") === true`);

async function serverIsAsked(tab, requests, what) {
  for (let tries = 0; requests.length === 0 && tries < MOST_TRIES; tries += 1) await tab.settle();
  assert.equal(requests.length, 1, `${what} kommt nicht genau einmal beim Server an`);
}

async function startSigningOut({ tab, logoutRequests, answerWith }) {
  const signingOut = Promise.withResolvers();
  answerWith({ logout: signingOut.promise });
  await clickOnControl(tab, OTHER_ACCOUNT.de);
  await serverIsAsked(tab, logoutRequests, "Das Abmelden");
  return signingOut;
}

async function tryToBuy(tab) {
  await buy(tab);
  await tab.evaluate(`${field("consent")}.focus()`);
  await tab.press("Enter");
}

describe("/app/bezahlen: Das angemeldete Konto steht da", { skip: SKIP }, () => {
  for (const [lang, browserLanguage] of [["de", "de-DE"], ["en", "en-US"]]) {
    test(`Ein angemeldeter Kunde ohne Abo liest über dem Zahlungsfeld „${SIGNED_IN_AS[lang]}“ und kann das Konto wechseln`, async () => {
      await whenSignedIn({ browserLanguage }, async ({ tab }) => {
        const { text } = await tab.evaluate(SHOWN);
        assert.ok(text.includes(SIGNED_IN_AS[lang]), `„${SIGNED_IN_AS[lang]}“ fehlt (gesehen: „${text}“)`);
        assert.equal(await tab.evaluate(`(${isAbovePaymentField})(${JSON.stringify(SIGNED_IN_AS[lang])})`), true, "Das Konto steht nicht über dem Zahlungsfeld");
        assert.equal(await tab.evaluate(`Boolean(${visibleControl(OTHER_ACCOUNT[lang])})`), true, `Der Knopf ${OTHER_ACCOUNT[lang]} fehlt`);
      });
    });
  }

  test("Wer nicht angemeldet ist, sieht kein Konto, auch wenn der Link eine E-Mail-Adresse enthält", async () => {
    await visit({ search: `?tarif=starter&email=${STRANGER}`, reducedMotion: true }, async ({ tab }) => {
      const { text } = await shownOrder(tab);
      assert.doesNotMatch(text, /Angemeldet als|Anderes Konto/);
      assert.ok(!text.includes(STRANGER), "Die Adresse aus dem Link steht auf der Seite");
      assert.equal(await tab.evaluate(`${field("email")}.value`), "", "Die Adresse aus dem Link steht im E-Mail-Feld");
    });
  });
});

describe("/app/bezahlen: Das Abo des Kontos ist beendet", { skip: SKIP }, () => {
  for (const [lang, browserLanguage] of [["de", "de-DE"], ["en", "en-US"]]) {
    test(`Ein Kunde, dessen Abo beendet ist, liest über dem Zahlungsfeld „${SUBSCRIPTION_ENDED[lang]}“`, async () => {
      await whenSignedIn({ browserLanguage, subscription: ENDED_SUBSCRIPTION }, async ({ tab }) => {
        const { text } = await tab.evaluate(SHOWN);
        assert.ok(text.includes(SUBSCRIPTION_ENDED[lang]), `„${SUBSCRIPTION_ENDED[lang]}“ fehlt (gesehen: „${text}“)`);
        assert.equal(await tab.evaluate(`(${isAbovePaymentField})(${JSON.stringify(SUBSCRIPTION_ENDED[lang])})`), true, "Der Satz steht nicht über dem Zahlungsfeld");
      });
    });
  }

  for (const { who, given } of [
    { who: "Ein angemeldeter Kunde, der nie ein Abo hatte,", given: {} },
    { who: "Wer nicht angemeldet ist,", given: { subscription: ANONYMOUS, checkout: checkoutReady() } },
    { who: "Wer beim Laden der Kasse nicht mehr angemeldet ist,", given: { subscription: ENDED_SUBSCRIPTION, checkout: checkoutReady() } },
  ]) {
    test(`${who} liest nichts von einem beendeten Abo`, async () => {
      await whenSignedIn(given, async ({ tab }) => {
        assert.doesNotMatch((await tab.evaluate(SHOWN)).text, /Abo ist beendet/);
      });
    });
  }
});

describe("/app/bezahlen: „Anderes Konto“ meldet ab", { skip: SKIP }, () => {
  test("Ein Klick meldet einmal beim Server ab und führt zur Abmeldung von WorkOS", async () => {
    await whenSignedIn({ logout: SIGNED_OUT_VIA_WORKOS }, async ({ tab, logoutRequests }) => {
      await clickOnControl(tab, OTHER_ACCOUNT.de);
      await atWorkos(tab);
      assert.deepEqual(logoutRequests.map(({ method }) => method), ["POST"]);
    });
  });

  test("Kennt der Server keine Sitzung bei WorkOS, führt der Klick zur Anmeldung", async () => {
    await whenSignedIn({ logout: SIGNED_OUT }, async ({ tab, logoutRequests }) => {
      await clickOnControl(tab, OTHER_ACCOUNT.de);
      await atSignIn(tab);
      assert.deepEqual(logoutRequests.map(({ method }) => method), ["POST"]);
    });
  });

  for (const { what, logout, lang, browserLanguage } of [
    { what: "Der Server meldet einen Fehler (de)", logout: SERVER_ERROR, lang: "de", browserLanguage: "de-DE" },
    { what: "Es gibt kein Netz (en)", logout: NO_ANSWER, lang: "en", browserLanguage: "en-US" },
  ]) {
    test(`${what}: Die Seite sagt, dass das Abmelden nicht geklappt hat, Bestellung und Konto bleiben stehen, und ein zweiter Klick meldet ab`, async () => {
      await whenSignedIn({ logout, browserLanguage }, async ({ tab, answerWith }) => {
        await clickOnControl(tab, OTHER_ACCOUNT[lang]);
        await tab.until(`Die Meldung „${SIGN_OUT_FAILED[lang]}“ wird angesagt`, `${ALERTS}.includes(${JSON.stringify(SIGN_OUT_FAILED[lang])})`);
        const { text } = await shownOrder(tab);
        assert.ok(text.includes(SIGNED_IN_AS[lang]), "Das Konto steht nicht mehr da, obwohl der Kunde noch angemeldet ist");

        answerWith({ logout: SIGNED_OUT_VIA_WORKOS });
        await isFreeAgain(tab, `Der Knopf ${OTHER_ACCOUNT[lang]}`, visibleControl(OTHER_ACCOUNT[lang]));
        await clickOnControl(tab, OTHER_ACCOUNT[lang]);
        await atWorkos(tab);
      });
    });
  }

  test("Mit der Tastatur erreichbar: Die Eingabetaste meldet ab und kauft nicht", async () => {
    await whenSignedIn({ logout: new Promise(() => {}) }, async ({ tab, readyRequests, logoutRequests }) => {
      await fill(tab, { consent: true });
      await pressWithKeyboard(tab, OTHER_ACCOUNT.de);
      await serverIsAsked(tab, logoutRequests, "Das Abmelden");
      await assertNothingSent({ tab, readyRequests });
    });
  });
});

describe("/app/bezahlen: Kaufen und Abmelden schließen sich aus", { skip: SKIP }, () => {
  test("Während ein Kauf läuft, meldet „Anderes Konto“ nicht ab; scheitert der Kauf, geht es wieder", async () => {
    const purchase = Promise.withResolvers();
    await whenSignedIn({ ready: purchase.promise, logout: SIGNED_OUT_VIA_WORKOS }, async ({ tab, readyRequests, logoutRequests }) => {
      const button = visibleControl(OTHER_ACCOUNT.de);
      assert.equal(await tab.evaluate(`Boolean(${button})`), true, "Der Knopf „Anderes Konto“ fehlt");
      await fill(tab, { consent: true });
      await buy(tab);
      await serverIsAsked(tab, readyRequests, "Der Kauf");
      await tab.evaluate(`${button}.click()`);
      await tab.settle();
      assert.deepEqual(logoutRequests, [], "Mitten im Kauf wird abgemeldet");

      purchase.resolve(json(HTTP.unavailable, {}));
      await isFreeAgain(tab, "„Anderes Konto“", button);
      await clickOnControl(tab, OTHER_ACCOUNT.de);
      await atWorkos(tab);
    });
  });

  test("Während das Abmelden läuft, kauft weder ein Klick noch die Eingabetaste; scheitert das Abmelden, geht der Kauf wieder", async () => {
    await whenSignedIn({}, async (visitor) => {
      const { tab, readyRequests } = visitor;
      await fill(tab, { consent: true });
      const signingOut = await startSigningOut(visitor);
      await tryToBuy(tab);
      await assertNothingSent({ tab, readyRequests });

      signingOut.resolve(SERVER_ERROR);
      await isFreeAgain(tab, "Der Kaufknopf", buyButton("de"));
      await buy(tab);
      assert.deepEqual((await confirmedPurchases(tab)).map(({ email }) => email), [EMAIL]);
    });
  });

  test("Während das Abmelden läuft, lässt sich kein Gutschein einlösen; scheitert das Abmelden, geht es wieder", async () => {
    await whenSignedIn({ promotionCodes: { MIDAS: discountedSession(HALF_OFF_FOR_THREE_MONTHS) } }, async (visitor) => {
      const { tab } = visitor;
      await typeVoucher(tab, "MIDAS");
      const signingOut = await startSigningOut(visitor);
      const redeem = visibleControl(VOUCHER.de.redeem);
      await tab.evaluate(`${redeem}.click()`);
      await tab.settle();
      assert.deepEqual((await seenByStripe(tab)).promotionRequests, [], "Während des Abmeldens geht ein Gutschein an Stripe");

      signingOut.resolve(SERVER_ERROR);
      await isFreeAgain(tab, "„Einlösen“", redeem);
      await clickOnControl(tab, VOUCHER.de.redeem);
      await tab.until("Der Code ist eingelöst, daneben steht „Entfernen“", `Boolean(${visibleControl(VOUCHER.de.remove)})`);
    });
  });

  test("Lädt während des Abmeldens eine neue Kasse, weil die alte beim Einlösen beendet war, kauft auch dort niemand; scheitert das Abmelden, geht der Kauf wieder", async () => {
    const voucherCheck = Promise.withResolvers();
    await whenSignedIn({ promotionReply: voucherCheck.promise }, async (visitor) => {
      const { tab, readyRequests, answerWith } = visitor;
      await fill(tab, { consent: true });
      await redeemVoucher(tab, "MIDAS");
      await tab.until("Stripe prüft den Gutschein", "window.__stripeAttrappe.promotionRequests.length === 1");
      await endSessionAtStripe(tab);
      const signingOut = await startSigningOut(visitor);
      answerWith({ checkout: checkoutReady(EMAIL, { kasse: SECOND_KASSE }), promotionReply: promotionRefused("invalidCode") });
      voucherCheck.resolve(promotionRefused(null));
      await tab.until("Die Seite zeigt das Zahlungsfeld der neuen Kasse", "window.__stripeAttrappe.paymentElements.length === 2");
      await shownOrder(tab);
      await tryToBuy(tab);
      await assertNothingSent({ tab, readyRequests });

      signingOut.resolve(SERVER_ERROR);
      await isFreeAgain(tab, "Der Kaufknopf", buyButton("de"));
      await buy(tab);
      await confirmedPurchases(tab);
      assert.deepEqual((await seenByStripe(tab)).confirmedSecrets, [`${SECOND_KASSE}_secret_attrappe`]);
    });
  });

  test("Hat das Abmelden geklappt, kauft auch dann niemand mehr, wenn der Browser noch auf der Bezahlseite steht", async () => {
    await whenSignedIn({ logout: SIGNED_OUT_VIA_WORKOS, workosLogout: BROWSER_STAYS }, async ({ tab, readyRequests }) => {
      await fill(tab, { consent: true });
      await clickOnControl(tab, OTHER_ACCOUNT.de);
      for (let tries = 0; !tab.requests.includes(WORKOS_LOGOUT) && tries < MOST_TRIES; tries += 1) await tab.settle();
      assert.ok(tab.requests.includes(WORKOS_LOGOUT), "Der Browser ruft die Abmeldung von WorkOS nicht auf");
      await tryToBuy(tab);
      await assertNothingSent({ tab, readyRequests });
    });
  });
});

async function assertSwitchTakesAlong({ tab, logoutRequests }, selection) {
  await clickOnControl(tab, OTHER_ACCOUNT.de);
  await atWorkos(tab);
  assert.deepEqual(logoutRequests, [{ method: "POST", body: selection }]);
}

const switchFrom = (given, check) => whenSignedIn({ logout: SIGNED_OUT_VIA_WORKOS, ...given }, check);
const voucherIsRedeemed = (tab) => tab.until("Der Code ist eingelöst, daneben steht „Entfernen“", `Boolean(${visibleControl(VOUCHER.de.remove)})`);

async function removeVoucher(tab) {
  await voucherIsRedeemed(tab);
  await clickOnControl(tab, VOUCHER.de.remove);
  await tab.until("Die Zeile „Gutschein einlösen“ steht wieder da", `Boolean(${visibleControl(VOUCHER.de.open)})`);
}

async function voucherIsRefused(tab, { message = NOT_VALID, checks = 1 } = {}) {
  await tab.until(
    `Stripe hat ${checks}-mal geprüft, und „${message}“ steht da`,
    `window.__stripeAttrappe.promotionRequests.length === ${checks} && ${SHOWN}.messages.some((shown) => shown.includes(${JSON.stringify(message)}))`,
  );
}

describe("/app/bezahlen: „Anderes Konto“ nimmt Tarif und Gutschein mit", { skip: SKIP }, () => {
  for (const { what, search, selection } of [
    { what: "Tarif und eingelöster Gutschein aus dem Link", search: LINK_WITH_VOUCHER, selection: { tarif: "starter", gutschein: "SOMMER26" } },
    { what: "Nur der Tarif aus dem Link", search: "?tarif=business", selection: { tarif: "business" } },
    { what: "Ohne Tarif im Link der angezeigte Tarif Plus", search: "", selection: { tarif: "plus" } },
  ]) {
    test(`${what}: Genau das gilt nach dem Kontowechsel weiter`, async () => {
      await switchFrom({ search, promotionCodes: { SOMMER26: HALF_OFF } }, async (visitor) => {
        await assertSwitchTakesAlong(visitor, selection);
      });
    });
  }

  for (const { what, reply, message } of [
    { what: "gilt beim bisherigen Konto nicht", reply: promotionRefused("invalidCode"), message: NOT_VALID },
    { what: "ließ sich nicht prüfen", reply: promotionRefused(null), message: NOT_CHECKED },
  ]) {
    test(`Der Gutschein aus dem Link ${what}: Er geht trotzdem mit, denn beim neuen Konto kann er gelten`, async () => {
      await switchFrom({ search: LINK_WITH_VOUCHER, promotionReply: reply }, async (visitor) => {
        await voucherIsRefused(visitor.tab, { message });
        await assertSwitchTakesAlong(visitor, { tarif: "starter", gutschein: "SOMMER26" });
      });
    });
  }

  test("Stripe antwortet 10 Sekunden nicht auf den Gutschein aus dem Link: Er geht trotzdem mit", async () => {
    await visit({ ...SIGNED_IN, search: LINK_WITH_VOUCHER, logout: SIGNED_OUT_VIA_WORKOS, testuhr: true, promotionReply: new Promise(() => {}) }, async (visitor) => {
      const { tab } = visitor;
      await tab.ruhe();
      await uhrVorstellen(tab, VOUCHER_LIMIT_MS);
      await shownOrder(tab);
      await voucherIsRefused(tab, { message: NOT_CHECKED });
      await assertSwitchTakesAlong(visitor, { tarif: "starter", gutschein: "SOMMER26" });
    });
  });

  test("Ein im Feld eingelöster Gutschein ersetzt den aus dem Link", async () => {
    await switchFrom({ search: LINK_WITH_VOUCHER, promotionCodes: { MIDAS: HALF_OFF } }, async (visitor) => {
      const { tab } = visitor;
      await voucherIsRefused(tab);
      await redeemVoucher(tab, "MIDAS");
      await voucherIsRedeemed(tab);
      await assertSwitchTakesAlong(visitor, { tarif: "starter", gutschein: "MIDAS" });
    });
  });

  test("Nach „Entfernen“ geht kein Gutschein mit, auch nicht der aus dem Link", async () => {
    await switchFrom({ search: LINK_WITH_VOUCHER, promotionCodes: { SOMMER26: HALF_OFF } }, async (visitor) => {
      await removeVoucher(visitor.tab);
      await assertSwitchTakesAlong(visitor, { tarif: "starter" });
    });
  });

  for (const { what, search, checks, selection } of [
    { what: "Ohne Gutschein im Link geht keiner mit", search: "?tarif=starter", checks: 1, selection: { tarif: "starter" } },
    { what: "Der Gutschein aus dem Link geht mit", search: LINK_WITH_VOUCHER, checks: 2, selection: { tarif: "starter", gutschein: "SOMMER26" } },
  ]) {
    test(`Ein eingetippter Gutschein, der nicht gilt, geht nicht mit: ${what}`, async () => {
      await switchFrom({ search }, async (visitor) => {
        const { tab } = visitor;
        await redeemVoucher(tab, "TIPPFEHLER");
        await voucherIsRefused(tab, { checks });
        await assertSwitchTakesAlong(visitor, selection);
      });
    });
  }

  test("Lädt beim Einlösen eine neue Kasse, und der eingetippte Gutschein gilt auch dort nicht, geht der aus dem Link mit", async () => {
    await switchFrom({ search: LINK_WITH_VOUCHER }, async (visitor) => {
      const { tab, answerWith } = visitor;
      await voucherIsRefused(tab);
      answerWith({ checkout: checkoutReady(EMAIL, { kasse: SECOND_KASSE }) });
      await endSessionAtStripe(tab);
      await redeemVoucher(tab, "TIPPFEHLER");
      await tab.until("Die Seite zeigt das Zahlungsfeld der neuen Kasse", "window.__stripeAttrappe.paymentElements.length === 2");
      await shownOrder(tab);
      await tab.until(`„${NOT_VALID}“ steht da`, `${SHOWN}.messages.some((shown) => shown.includes("${NOT_VALID}"))`);
      await assertSwitchTakesAlong(visitor, { tarif: "starter", gutschein: "SOMMER26" });
    });
  });
});

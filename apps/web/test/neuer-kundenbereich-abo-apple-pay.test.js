import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { MIN_TOUCH_PX, OR, applePayIsGone, applePayIsShown, areaOf, openApplePay, payWithApplePay, reachableByMouse } from "./apple-pay-im-browser.js";
import { DESKTOP, PHONE, RUNNING_SUBSCRIPTION, SHOWN, SKIP, clickOnControl, openedManagement, visibleControl } from "./bezahlseite.js";
import { RATIO_DECIMALS } from "./kontrast.js";
import { MAX_NOISE_SHARE, MIN_LOCKED_SHARE, changedShare, pictureOf } from "./lesbarkeit.js";
import { NO_SHEET, tapClose } from "./neuer-kundenbereich-blatt.js";
import {
  APPLE_PAY_BUTTONS,
  answerSetupAtStripe,
  applePayAtStripe,
  applePaySheet,
  applePaySheetIs,
  breakSetupAtStripe,
  cancelApplePay,
  cardAtStripe,
  clickApplePay,
  confirmInApplePay,
  declineAtStripe,
  failApplePayButton,
  holdSetupAtStripe,
  noExpressPaymentAtStripe,
  seenByStripe,
} from "./stripe-attrappe.js";
import {
  ABORT,
  AT_ONCE,
  FIRST_PAYMENT_DUE,
  OLD_CARD,
  ORDER,
  SAVE,
  UNPAID,
  WITH_NEW_CARD,
  click,
  confirmingLeadsTo,
  isUsable,
  look,
  newCardIsShown,
  newClickChargesTheShownAmounts,
  openField,
  orderAnnouncing,
  paymentMethodWindow,
  serverChargesOnlyAnnounced,
  showsCard,
} from "./zahlungsmittel-im-browser.js";

const HALF_WINDOW = Object.freeze({ width: 800, height: 900 });
const STRIPE_SHADOW_PX = 4;
const DECLINED = "Deine Karte wurde abgelehnt (Wortlaut von Stripe).";
const DECLINED_IN_APPLE_PAY = "Apple Pay wurde abgelehnt (Wortlaut von Stripe).";
const STRIPE_BROKE = "Stripe ist beim Bestätigen abgestürzt.";
const SAVED = "Dein neues Zahlungsmittel ist gespeichert.";
const MORE_IS_DUE = "Inzwischen ist mehr fällig, als hier stand.";
const OPEN_AMOUNT_CENTS = 612;
const APPLE_PAY = `${APPLE_PAY_BUTTONS}[0]`;

const visit = paymentMethodWindow();

const withApplePay = ({ lang = "de", ...given }, check) =>
  visit({ lang, reducedMotion: true, ...confirmingLeadsTo(WITH_NEW_CARD), ...given }, async (visitor) => {
    const { tab } = visitor;
    await openField(tab, lang);
    const { expressElements } = await seenByStripe(tab);
    assert.equal(expressElements.length, 1, "Anzahl der Apple-Pay-Knöpfe, die das Fenster „Dein Abo“ bei Stripe anlegt");
    await applePayAtStripe(tab, { available: true });
    await applePayIsShown(tab, lang);
    await check(visitor);
    assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
  });

const controls = `({
  save: ${visibleControl(SAVE.de)}?.matches(":enabled") ?? false,
  applePay: ${reachableByMouse(APPLE_PAY)},
  abort: ${visibleControl(ABORT)}?.matches(":enabled") ?? false,
})`;
const ALL_FREE = { save: true, applePay: true, abort: true };
const ONLY_ABORT = { save: false, applePay: false, abort: true };

const messageShown = (tab, message) => tab.until(`Die Meldung „${message}“ steht da`, `${SHOWN}.messages.some((text) => text.includes(${JSON.stringify(message)}))`);
const saveIsFree = (tab) => tab.until("„Zahlungsmittel speichern“ geht wieder", isUsable(SAVE.de));
const saveClickedAnyway = (tab) => tab.evaluate(`${visibleControl(SAVE.de)}.click()`);
const saveByCard = (tab) => click(tab, SAVE.de);
const setupsArrive = (tab, count) => tab.until(`Bei Stripe sind ${count} Bestätigungen angekommen`, `window.__stripeAttrappe.setupsPaidWith.length === ${count}`);

async function assertNothingSaved({ tab, methodRequests }) {
  await tab.settle();
  assert.deepEqual((await seenByStripe(tab)).setupsPaidWith, [], "Bei Stripe wird trotzdem ein Zahlungsmittel eingerichtet");
  assert.deepEqual(methodRequests, [], "Der Server bekommt trotzdem einen Auftrag");
}

async function changeAgainWithApplePay(tab) {
  if (!(await tab.evaluate(isUsable(SAVE.de)))) await openField(tab);
  await applePayIsShown(tab);
  await payWithApplePay(tab);
}

describe("/app, Fenster „Dein Abo“ mit Apple Pay: Der Knopf steht da, wenn das Gerät Apple Pay kann", { skip: SKIP }, () => {
  for (const { what, lang, size } of [
    { what: "Deutsch am Rechner", lang: "de", size: DESKTOP },
    { what: "Englisch am Rechner", lang: "en", size: DESKTOP },
    { what: "Deutsch im halben Fenster (800 px)", lang: "de", size: HALF_WINDOW },
    { what: "Englisch im halben Fenster (800 px)", lang: "en", size: HALF_WINDOW },
    { what: "Deutsch auf dem Handy (320 px)", lang: "de", size: PHONE },
    { what: "Englisch auf dem Handy (320 px)", lang: "en", size: PHONE },
  ]) {
    test(`${what}: Unter Speichern und Abbrechen stehen „${OR[lang]}“ und ein Apple-Pay-Knopf, so breit wie das Zahlungsfeld, hoch genug für den Finger, und nichts ragt über den Rand`, async () => {
      await withApplePay({ lang, size }, async ({ tab }) => {
        await tab.settle();
        const { buttons: [applePay], words: [word] } = await tab.evaluate(areaOf(lang));
        const above = await tab.evaluate(`(() => {
          const section = ${visibleControl(SAVE[lang])}.closest("section");
          const field = section.querySelector("iframe").getBoundingClientRect();
          return {
            left: Math.round(field.left + ${STRIPE_SHADOW_PX}),
            right: Math.round(field.right - ${STRIPE_SHADOW_PX}),
            bottom: Math.round(Math.max(...[...section.querySelectorAll("button")].filter((button) => button.checkVisibility()).map((button) => button.getBoundingClientRect().bottom))),
          };
        })()`);
        assert.ok(word >= above.bottom, `„${OR[lang]}“ (oben bei ${word} px) steht nicht unter Speichern und Abbrechen (unten bei ${above.bottom} px)`);
        assert.ok(applePay.top > word, `Apple Pay (oben bei ${applePay.top} px) steht nicht unter „${OR[lang]}“ (oben bei ${word} px)`);
        assert.deepEqual({ left: applePay.left, right: applePay.right }, { left: above.left, right: above.right }, "Apple Pay ist nicht so breit wie das Zahlungsfeld");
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
    test(`${what}: Knopf und „oder“ verschwinden, unter „Zahlungsmittel speichern“ bleibt keine Lücke, und Speichern mit Karte geht`, async () => {
      await withApplePay({}, async ({ tab, methodRequests }) => {
        await report(tab);
        await applePayIsGone(tab);
        const gap = await tab.evaluate(`((save) => {
          const section = save.closest("section");
          return Math.round(section.getBoundingClientRect().bottom - parseFloat(getComputedStyle(section).paddingBottom) - save.getBoundingClientRect().bottom);
        })(${visibleControl(SAVE.de)})`);
        assert.equal(gap, 0, "Höhe der Lücke unter „Zahlungsmittel speichern“ in Pixeln");
        await saveByCard(tab);
        await newCardIsShown(tab);
        assert.deepEqual(methodRequests, [ORDER]);
      });
    });
  }

  test("Der eigene Knopf bietet nur Apple Pay an und spricht nicht von einem Kauf, und im Zahlungsfeld erscheinen weder Apple Pay noch Google Pay noch Link", async () => {
    await withApplePay({}, async ({ tab }) => {
      const { expressElements, paymentElements } = await seenByStripe(tab);
      assert.deepEqual(
        expressElements.map(({ paymentMethods, buttonType }) => ({ paymentMethods, applePayButton: buttonType?.applePay })),
        [{ paymentMethods: { applePay: "always", amazonPay: "never", googlePay: "never", klarna: "never", link: "never", paypal: "never" }, applePayButton: "plain" }],
      );
      assert.deepEqual(paymentElements.map(({ wallets }) => wallets), [{ applePay: "never", googlePay: "never", link: "never" }]);
    });
  });

  test("Mit der Tastatur: Nach „Abbrechen“ kommt mit der Tabulatortaste der Apple-Pay-Knopf, und die Eingabetaste öffnet Apple Pay", async () => {
    await withApplePay({}, async ({ tab }) => {
      await tab.evaluate(`${visibleControl(ABORT)}.focus()`);
      await tab.press("Tab");
      assert.equal(await tab.evaluate(`document.activeElement === ${APPLE_PAY}`), true, "Nach „Abbrechen“ hat nicht Apple Pay den Fokus");
      await tab.press("Enter");
      await applePaySheetIs(tab, "open");
    });
  });
});

describe("/app, Fenster „Dein Abo“ mit Apple Pay: Speichern", { skip: SKIP }, () => {
  test("Bis der Kunde in Apple Pay bestätigt, bekommen weder Stripe noch der Server etwas", async () => {
    await withApplePay({}, async (visitor) => {
      await visitor.tab.clickOn("Apple-Pay-Knopf", APPLE_PAY);
      await applePaySheetIs(visitor.tab, "open");
      await assertNothingSaved(visitor);
    });
  });

  test("Bei leerem Kartenfeld: Nach der Bestätigung geht genau ein Auftrag hinaus, das neue Zahlungsmittel und die Bestätigung stehen da, und das Feld ist weg", async () => {
    await withApplePay({}, async ({ tab, methodRequests }) => {
      await cardAtStripe(tab, { complete: false });
      await payWithApplePay(tab);
      const seen = await newCardIsShown(tab);
      assert.ok(seen.messages.join(" ").includes(SAVED), `„${SAVED}“ fehlt (gesehen: ${seen.messages.join(" ")})`);
      assert.deepEqual(methodRequests, [ORDER]);
      assert.deepEqual((await seenByStripe(tab)).setupsPaidWith, ["apple_pay"]);
      assert.equal(await applePaySheet(tab), "done", "Zustand des Apple-Pay-Fensters nach dem Speichern");
    });
  });

  test("Schließt der Kunde „Dein Abo“ erst nach der Bestätigung mit Escape, wird trotzdem gespeichert, und das Fenster zeigt ihm das neue Zahlungsmittel", async () => {
    await withApplePay({}, async ({ tab, methodRequests }) => {
      await holdSetupAtStripe(tab);
      await payWithApplePay(tab);
      await setupsArrive(tab, 1);
      await tab.press("Escape");
      await tab.until("Das Fenster „Dein Abo“ ist zu", NO_SHEET);
      await answerSetupAtStripe(tab);
      await newCardIsShown(tab);
      assert.deepEqual(methodRequests, [ORDER]);
    });
  });
});

describe("/app, Fenster „Dein Abo“ mit Apple Pay: Eine Zahlung ist offen", { skip: SKIP }, () => {
  test("Vor dem Klick stehen 6,12 € und „sofort“ da, und nach der Bestätigung werden genau 612 Cent abgebucht", async () => {
    const server = serverChargesOnlyAnnounced({ before: UNPAID, due: FIRST_PAYMENT_DUE });
    server.paymentBecomesDue();
    await withApplePay(server.answers, async ({ tab, methodRequests }) => {
      const { text } = await tab.evaluate(SHOWN);
      assert.ok(text.includes("6,12 €"), `Der offene Betrag fehlt (gesehen: ${text})`);
      assert.match(text, AT_ONCE.de, "Der Kunde erfährt nicht, dass sofort abgebucht wird");
      await payWithApplePay(tab);
      await newCardIsShown(tab);
      assert.deepEqual(methodRequests, [orderAnnouncing(OPEN_AMOUNT_CENTS)]);
      assert.deepEqual(server.charged, [OPEN_AMOUNT_CENTS]);
    });
  });

  test("Zwischen Klick und Bestätigung wird mehr fällig: Nichts wird abgebucht, das alte Zahlungsmittel bleibt, die Seite sagt warum, und erst ein neuer Versuch bucht den neuen Betrag ab", async () => {
    const server = serverChargesOnlyAnnounced({ before: RUNNING_SUBSCRIPTION, due: FIRST_PAYMENT_DUE });
    await withApplePay(server.answers, async ({ tab }) => {
      await openApplePay(tab);
      server.paymentBecomesDue();
      await confirmInApplePay(tab);
      await messageShown(tab, MORE_IS_DUE);
      await newClickChargesTheShownAmounts(tab, { charged: server.charged, amounts: ["6,12"], cents: OPEN_AMOUNT_CENTS, again: changeAgainWithApplePay });
    });
  });

  test("Bei offenem Apple Pay zeigt die Seite schon den neuen Betrag, weil der Kunde einem Link zum Kündigen folgt: Es gilt trotzdem der Betrag vom Klick, und nichts wird abgebucht", async () => {
    const server = serverChargesOnlyAnnounced({ before: RUNNING_SUBSCRIPTION, due: FIRST_PAYMENT_DUE });
    await withApplePay(server.answers, async ({ tab, methodRequests }) => {
      await openApplePay(tab);
      server.paymentBecomesDue();
      await tab.evaluate(`void (location.hash = "#kuendigen")`);
      await tab.until("Die Seite zeigt den neuen Betrag 6,12 €", `${SHOWN}.text.includes("6,12 €")`);
      await confirmInApplePay(tab);
      await messageShown(tab, MORE_IS_DUE);
      assert.deepEqual(methodRequests, [ORDER], "Der Auftrag nennt nicht den Betrag, den der Kunde beim Klick gesehen hat");
      assert.deepEqual(server.charged, []);
    });
  });
});

describe("/app, Fenster „Dein Abo“ mit Apple Pay: Abbruch und Ablehnung", { skip: SKIP }, () => {
  const NEXT = [
    { how: "mit der Karte", saveAgain: saveByCard, paidWith: "card" },
    { how: "mit Apple Pay", saveAgain: payWithApplePay, paidWith: "apple_pay" },
  ];
  for (const { how, saveAgain, paidWith } of NEXT) {
    test(`Der Kunde schließt Apple Pay ohne Bestätigung: Nichts wird gespeichert, alles geht sofort wieder, und der nächste Versuch klappt ${how}`, async () => {
      await withApplePay({}, async (visitor) => {
        const { tab, methodRequests } = visitor;
        await openApplePay(tab);
        await cancelApplePay(tab);
        await saveIsFree(tab);
        assert.deepEqual(await tab.evaluate(controls), ALL_FREE);
        await assertNothingSaved(visitor);

        await saveAgain(tab);
        await newCardIsShown(tab);
        assert.deepEqual((await seenByStripe(tab)).setupsPaidWith, [paidWith]);
        assert.deepEqual(methodRequests, [ORDER]);
      });
    });

    test(`Stripe lehnt ab: Apple Pay ist als gescheitert zu, der Grund und das alte Zahlungsmittel stehen da, der Server bekommt nichts, und der nächste Versuch klappt ${how}`, async () => {
      await withApplePay({}, async ({ tab, methodRequests }) => {
        await declineAtStripe(tab, DECLINED_IN_APPLE_PAY);
        await payWithApplePay(tab);
        await messageShown(tab, DECLINED_IN_APPLE_PAY);
        await saveIsFree(tab);
        assert.equal(await applePaySheet(tab), "failed", "Zustand des Apple-Pay-Fensters nach der Ablehnung");
        assert.deepEqual(await tab.evaluate(controls), ALL_FREE);
        assert.equal(await tab.evaluate(showsCard(OLD_CARD)), true, "Das alte Zahlungsmittel steht nicht mehr da");
        assert.deepEqual(methodRequests, []);

        await declineAtStripe(tab, null);
        await saveAgain(tab);
        await newCardIsShown(tab);
        assert.deepEqual((await seenByStripe(tab)).setupsPaidWith, ["apple_pay", paidWith]);
        assert.deepEqual(methodRequests, [ORDER]);
      });
    });
  }

  test("Lehnt Stripe ab, steht der Text von Stripe an derselben Stelle unter dem Zahlungsfeld wie bei der Karte", async () => {
    await withApplePay({}, async ({ tab }) => {
      const distanceToField = (message) => `(() => {
        const alert = [...document.querySelectorAll('dialog[open] [role="alert"]')].find((element) => element.innerText.includes(${JSON.stringify(message)}));
        return alert ? Math.round(alert.getBoundingClientRect().top - document.querySelector("dialog[open] iframe").getBoundingClientRect().bottom) : null;
      })()`;
      await declineAtStripe(tab, DECLINED);
      await saveByCard(tab);
      await messageShown(tab, DECLINED);
      await saveIsFree(tab);
      const withCard = await tab.evaluate(distanceToField(DECLINED));

      await declineAtStripe(tab, DECLINED_IN_APPLE_PAY);
      await payWithApplePay(tab);
      await messageShown(tab, DECLINED_IN_APPLE_PAY);
      assert.equal(await tab.evaluate(distanceToField(DECLINED_IN_APPLE_PAY)), withCard, "Abstand der Meldung zum Zahlungsfeld in Pixeln");
    });
  });

  test("Stripe stürzt beim Bestätigen ab: Apple Pay schließt als gescheitert, der Grund steht da, der Server bekommt nichts, und der nächste Versuch klappt", async () => {
    await withApplePay({}, async ({ tab, methodRequests }) => {
      await breakSetupAtStripe(tab, STRIPE_BROKE);
      await payWithApplePay(tab);
      await messageShown(tab, STRIPE_BROKE);
      await applePaySheetIs(tab, "failed");
      await saveIsFree(tab);
      assert.deepEqual(methodRequests, []);

      await breakSetupAtStripe(tab, null);
      await payWithApplePay(tab);
      await newCardIsShown(tab);
      assert.deepEqual(methodRequests, [ORDER]);
    });
  });
});

describe("/app, Fenster „Dein Abo“ mit Apple Pay: Nichts wird doppelt gespeichert", { skip: SKIP }, () => {
  test("Solange Apple Pay offen ist, startet weder „Speichern“ noch ein zweiter Klick auf Apple Pay etwas, und die Bestätigung speichert genau einmal", async () => {
    await withApplePay({}, async (visitor) => {
      const { tab, methodRequests } = visitor;
      await openApplePay(tab);
      assert.deepEqual(await tab.evaluate(controls), ONLY_ABORT);
      await saveClickedAnyway(tab);
      assert.equal(await clickApplePay(tab), "rejected", "Apple Pay öffnet sich ein zweites Mal");
      await assertNothingSaved(visitor);

      await confirmInApplePay(tab);
      await newCardIsShown(tab);
      assert.deepEqual((await seenByStripe(tab)).setupsPaidWith, ["apple_pay"]);
      assert.deepEqual(methodRequests, [ORDER]);
    });
  });

  test("Solange mit der Karte gespeichert wird, öffnet Apple Pay nicht und ist weder mit der Maus noch mit der Tastatur noch für das Vorleseprogramm erreichbar", async () => {
    await withApplePay({}, async ({ tab, methodRequests }) => {
      assert.notDeepEqual(await tab.readAloud(APPLE_PAY), [], "Auch der freie Knopf wird nicht vorgelesen, der Test misst nichts");
      await holdSetupAtStripe(tab);
      await saveByCard(tab);
      await setupsArrive(tab, 1);
      assert.equal(await clickApplePay(tab), "rejected", "Während des Speicherns mit Karte öffnet sich Apple Pay");
      assert.equal(await tab.evaluate(reachableByMouse(APPLE_PAY)), false, "Die Maus trifft den gesperrten Knopf");
      assert.deepEqual(await tab.readAloud(APPLE_PAY), [], "Das Vorleseprogramm bietet den gesperrten Knopf an");
      await tab.evaluate(`${visibleControl(ABORT)}.focus()`);
      await tab.press("Tab");
      assert.equal(await tab.evaluate(`document.activeElement === ${APPLE_PAY}`), false, "Die Tabulatortaste erreicht den gesperrten Knopf");

      await answerSetupAtStripe(tab);
      await newCardIsShown(tab);
      assert.deepEqual((await seenByStripe(tab)).setupsPaidWith, ["card"]);
      assert.deepEqual(methodRequests, [ORDER]);
    });
  });

  test("Solange mit der Karte gespeichert wird, sieht der Apple-Pay-Knopf anders aus, nach einer Ablehnung wieder wie am Anfang", async () => {
    await withApplePay({}, async ({ tab }) => {
      const before = await pictureOf(tab, APPLE_PAY);
      await holdSetupAtStripe(tab);
      await declineAtStripe(tab, DECLINED);
      await saveByCard(tab);
      await setupsArrive(tab, 1);
      const locked = changedShare(before, await pictureOf(tab, APPLE_PAY));
      assert.ok(locked >= MIN_LOCKED_SHARE, `Der gesperrte Apple-Pay-Knopf sieht aus wie der freie: nur ${locked.toFixed(RATIO_DECIMALS)} seiner Fläche ist anders, nötig ${MIN_LOCKED_SHARE}`);

      await answerSetupAtStripe(tab);
      await messageShown(tab, DECLINED);
      const afterDecline = changedShare(before, await pictureOf(tab, APPLE_PAY));
      assert.ok(afterDecline <= MAX_NOISE_SHARE, `Nach der Ablehnung sieht der Apple-Pay-Knopf nicht wieder aus wie am Anfang: ${afterDecline.toFixed(RATIO_DECIMALS)} der Fläche ist anders`);
    });
  });

  async function cancelWhileStripeConfirms(tab) {
    await holdSetupAtStripe(tab);
    await payWithApplePay(tab);
    await setupsArrive(tab, 1);
    await cancelApplePay(tab);
    await tab.settle();
    assert.deepEqual(await tab.evaluate(controls), ONLY_ABORT);
    await saveClickedAnyway(tab);
    assert.equal(await clickApplePay(tab), "rejected", "Während Stripe bestätigt, öffnet sich Apple Pay ein zweites Mal");
    await tab.settle();
    assert.deepEqual((await seenByStripe(tab)).setupsPaidWith, ["apple_pay"], "Es wird ein zweites Mal gespeichert");
  }

  test("Der Kunde bricht ab, während Stripe schon bestätigt, und Stripe stimmt zu: Bis dahin bleibt alles gesperrt, dann ist genau einmal gespeichert", async () => {
    await withApplePay({}, async ({ tab, methodRequests }) => {
      await cancelWhileStripeConfirms(tab);
      await answerSetupAtStripe(tab);
      await newCardIsShown(tab);
      assert.deepEqual(methodRequests, [ORDER]);
    });
  });

  test("Der Kunde bricht ab, während Stripe schon bestätigt, und Stripe lehnt ab: Bis dahin bleibt alles gesperrt, dann stehen der Grund da und beide Knöpfe offen", async () => {
    await withApplePay({}, async ({ tab, methodRequests }) => {
      await declineAtStripe(tab, DECLINED_IN_APPLE_PAY);
      await cancelWhileStripeConfirms(tab);
      await answerSetupAtStripe(tab);
      await messageShown(tab, DECLINED_IN_APPLE_PAY);
      await saveIsFree(tab);
      assert.deepEqual(await tab.evaluate(controls), ALL_FREE);
      assert.deepEqual(methodRequests, []);
    });
  });
});

describe("/app, Fenster „Dein Abo“ mit Apple Pay: Der Kunde gibt auf, während Apple Pay noch offen ist", { skip: SKIP }, () => {
  async function closeWindow(tab, close) {
    await close(tab);
    await tab.until("Das Fenster „Dein Abo“ ist zu", NO_SHEET);
  }
  const reopen = async (tab) => {
    await openedManagement(tab);
    await openField(tab);
  };
  const WAYS = [
    {
      what: "„Abbrechen“ mit der Maus",
      async giveUp(tab) {
        await clickOnControl(tab, ABORT);
        await look(tab, "Das Feld ist weg, das alte Zahlungsmittel steht da", showsCard(OLD_CARD));
      },
      changeAgain: (tab) => openField(tab),
    },
    { what: "„Dein Abo“ mit dem Knopf schließen", giveUp: (tab) => closeWindow(tab, tapClose), changeAgain: reopen },
    { what: "„Dein Abo“ mit Escape schließen", giveUp: (tab) => closeWindow(tab, () => tab.press("Escape")), changeAgain: reopen },
  ];

  for (const { what, giveUp } of WAYS) {
    test(`${what}: Eine spätere Bestätigung in Apple Pay speichert nichts und schließt es als gescheitert`, async () => {
      await withApplePay({}, async (visitor) => {
        const { tab } = visitor;
        await openApplePay(tab);
        await giveUp(tab);
        await confirmInApplePay(tab);
        await applePaySheetIs(tab, "failed");
        await assertNothingSaved(visitor);
      });
    });
  }

  for (const { what, giveUp, changeAgain } of WAYS) {
    test(`${what}: Der Kunde kann sofort neu ändern, dabei steht genau ein Apple-Pay-Knopf da, und er speichert`, async () => {
      await withApplePay({}, async ({ tab, methodRequests }) => {
        await openApplePay(tab);
        await giveUp(tab);
        await changeAgain(tab);
        await applePayIsShown(tab);
        assert.deepEqual(await tab.evaluate(controls), ALL_FREE);
        await payWithApplePay(tab);
        await newCardIsShown(tab);
        assert.deepEqual(methodRequests, [ORDER]);
      });
    });
  }
});

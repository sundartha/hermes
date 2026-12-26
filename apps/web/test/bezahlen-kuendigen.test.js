import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  ANONYMOUS,
  CANCELLED,
  DONE,
  HTTP,
  PAYMENT_OPEN,
  PERIOD_END_DAY,
  PHONE,
  PRO_UNTIL_STARTER,
  RUNNING_SUBSCRIPTION,
  SHOWN,
  SKIP,
  STORAGE_LOCKED,
  WITHOUT_SUBSCRIPTION,
  assertMessageWithContact,
  assertNoOrder,
  json,
  paymentPage,
  pressWithKeyboard,
  runningSubscription,
  shownManagement,
  shownOrder,
  visibleControl,
} from "./bezahlseite.js";
import { NO_ANSWER } from "./neue-seite-im-browser.js";

const PAGE = "/app/bezahlen";
const CANCEL_HASH = "#kuendigen";
const PORTAL_HASH = "#kundenportal";
const BROWSER_LANGUAGE = Object.freeze({ de: "de-DE", en: "en-US" });
const RESTORED_FROM_CACHE = `dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))`;
const TWO_CLICKS = 2;
const MINUTES_AHEAD = "test.minutenVor";
const CLOCK_AHEAD = `(() => {
  const now = Date.now.bind(Date);
  Date.now = () => now() + Number(sessionStorage.getItem("${MINUTES_AHEAD}")) * 60_000;
})();`;

const OPEN_CANCEL = Object.freeze({ de: /^Verträge hier kündigen$/i, en: /^Cancel contracts here$/i });
const CANCEL_NOW = Object.freeze({ de: /^Jetzt kündigen$/i, en: /^Cancel now$/i });
const RESUME = Object.freeze({ de: /^Kündigung zurücknehmen$/i, en: /^Undo cancellation$/i });
const SIGN_IN = Object.freeze({ de: /^Zum Kündigen anmelden$/i, en: /^Sign in to cancel$/i });
const ENDS = Object.freeze({ de: /Endet am 15\. Januar/i, en: /Ends on January 15/i });
const ACTIVE = Object.freeze({ de: /\baktiv\b/i, en: /\bactive\b/i });
const CONFIRMED_BY_EMAIL = Object.freeze({
  de: /Bestätigung.{0,60}E-?Mail|E-?Mail.{0,60}Bestätigung|bestätigen.{0,60}E-?Mail/i,
  en: /confirm.{0,60}e-?mail|e-?mail.{0,60}confirm/i,
});
const NOT_SAVED = Object.freeze({ de: /Kündigung ist nicht gespeichert/i, en: /cancellation (?:is|was|has) not (?:been )?saved/i });
const NO_SUBSCRIPTION = Object.freeze({ de: /kein (?:laufendes |aktives )?Abo/i, en: /no (?:running |active |current )?subscription|not have an? (?:running |active |current )?subscription/i });

const LIFTS_SWITCH = Object.freeze({
  de: /heb\w*.{0,60}Wechsel zu (?:Hermes )?Starter.{0,30}\bauf\b|Wechsel zu (?:Hermes )?Starter.{0,60}(?:aufgehoben|entfällt)/i,
  en: /(?:undo|lift|withdraw|remove|reverse|cancel)\w*.{0,40}(?:switch|change) to (?:Hermes )?Starter|(?:switch|change) to (?:Hermes )?Starter.{0,60}(?:undone|lifted|withdrawn|removed|reversed|cancelled|no longer)/i,
});

const CANCELLED_SUBSCRIPTION = runningSubscription(CANCELLED);
const OPEN_PAYMENT = runningSubscription(PAYMENT_OPEN);
const UNAVAILABLE = json(HTTP.badGateway, { error: "billing_unavailable" });
const SERVER_ERROR = json(HTTP.serverError, { error: "internal" });
const conflict = (error) => json(HTTP.conflict, { error });

const visitPaymentSite = paymentPage("bezahlen-kuendigen-");
const visit = ({ lang = "de", ...given }, check) =>
  visitPaymentSite({ subscription: RUNNING_SUBSCRIPTION, state: json(HTTP.forbidden, { error: "tenant_not_active" }), browserLanguage: BROWSER_LANGUAGE[lang], ...given }, check);

function changesTo(before, after, { answer = DONE, order } = {}) {
  let current = before;
  return {
    subscription: () => current,
    [order]: () => {
      current = after;
      return answer;
    },
  };
}
const cancelLeadsTo = (after, answer) => changesTo(RUNNING_SUBSCRIPTION, after, { answer, order: "cancel" });
const resumeLeadsTo = (after, answer) => changesTo(CANCELLED_SUBSCRIPTION, after, { answer, order: "resume" });

const isThere = (pattern) => `Boolean(${visibleControl(pattern)})`;
const isUsable = (pattern) => `${visibleControl(pattern)}?.disabled === false`;
const textMatches = (pattern) => `${pattern}.test(${SHOWN}.text)`;
const messageMatches = (pattern) => `${SHOWN}.messages.some((message) => ${pattern}.test(message))`;

async function look(tab, what, condition) {
  await tab.until(what, condition);
  await tab.settle();
  return tab.evaluate(SHOWN);
}

const cancelAreaOpen = (tab, lang = "de") => look(tab, `Der Kündigungsbereich mit dem Knopf ${CANCEL_NOW[lang]} ist offen`, isUsable(CANCEL_NOW[lang]));
const shownEnd = (tab, lang = "de") => look(tab, "„Endet am …“ steht da, und der Knopf zum Kündigen ist weg", `${textMatches(ENDS[lang])} && !${isThere(CANCEL_NOW[lang])}`);

async function assertCancelAreaClosed(tab, lang = "de") {
  await shownManagement(tab);
  assert.equal(await tab.evaluate(isThere(CANCEL_NOW[lang])), false, "Der Kündigungsbereich ist offen, obwohl niemand kündigen will");
}

async function assertFocusInCancelArea(tab, lang = "de") {
  const place = await tab.evaluate(`((button) => {
    const area = button.closest("section, form, dialog, [role=region], [role=dialog]");
    const box = button.getBoundingClientRect();
    return { hasArea: Boolean(area), focus: Boolean(area?.contains(document.activeElement)), focused: document.activeElement.tagName, inWindow: box.top >= 0 && box.bottom <= innerHeight };
  })(${visibleControl(CANCEL_NOW[lang])})`);
  assert.ok(place.hasArea, "Der Kündigungsbereich ist kein eigener Abschnitt (section, form oder dialog)");
  assert.ok(place.focus, `Der Fokus steht nicht im Kündigungsbereich, sondern auf ${place.focused}`);
  assert.ok(place.inWindow, "„Jetzt kündigen“ liegt außerhalb des Fensters");
}

function assertLinkToCancelPage(seen) {
  assert.ok(seen.links.some(({ href }) => new URL(href).pathname === "/kuendigen"), `Der Verweis auf /kuendigen fehlt (gesehen: ${seen.links.map(({ href }) => href).join(" | ")})`);
}

function assertNoInvitationToBuy(seen, orders) {
  assertNoOrder(seen);
  assert.deepEqual(orders, [], "Wer kündigen will, bekommt eine neue Stripe-Sitzung bestellt");
}

describe("/app/bezahlen: Der Kunde kündigt", { skip: SKIP }, () => {
  for (const { lang, given, name } of [
    { lang: "de", given: {}, name: "Starter" },
    { lang: "en", given: { planSlug: "business", priceCents: 999 }, name: "Pro" },
  ]) {
    test(`${name} (${lang}), nur mit der Tastatur: Erst „Jetzt kündigen“ kündigt, vorher stehen Tarif und Enddatum da, danach das Ende und dass die Bestätigung per E-Mail kommt`, async () => {
      const answers = changesTo(runningSubscription(given), runningSubscription({ ...given, ...CANCELLED }), { order: "cancel" });
      await visit({ lang, ...answers }, async ({ tab, cancelRequests }) => {
        await shownManagement(tab);
        assert.equal(await tab.evaluate(isThere(CANCEL_NOW[lang])), false, "„Jetzt kündigen“ steht schon da, bevor der Kunde kündigen will");
        await pressWithKeyboard(tab, OPEN_CANCEL[lang]);
        await cancelAreaOpen(tab, lang);
        assert.equal(await tab.evaluate("location.pathname"), PAGE, "Zum Kündigen verlässt der Kunde die Ansicht");
        const area = await tab.evaluate(`${visibleControl(CANCEL_NOW[lang])}.closest("section, form, dialog, [role=region], [role=dialog]")?.innerText ?? ""`);
        assert.match(area, new RegExp(`\\b${name}\\b`), "Der Kündigungsbereich nennt den Tarif nicht");
        assert.ok(area.includes(PERIOD_END_DAY[lang]), `Der Kündigungsbereich nennt nicht, wann das Abo endet (gesehen: ${area})`);
        await assertFocusInCancelArea(tab, lang);
        assert.deepEqual(cancelRequests, [], "Schon das Öffnen kündigt");

        await pressWithKeyboard(tab, CANCEL_NOW[lang]);
        await shownEnd(tab, lang);
        const seen = await shownManagement(tab);
        assert.ok(seen.messages.some((message) => CONFIRMED_BY_EMAIL[lang].test(message)), `Keine Meldung sagt, dass die Bestätigung per E-Mail kommt (gesehen: ${seen.messages.join(" | ")})`);
        assert.doesNotMatch(seen.text, NOT_SAVED[lang]);
        assert.deepEqual(cancelRequests.map(({ method }) => method), ["POST"]);
      });
    });
  }

  const cancelAreaText = async (tab, lang) => {
    await cancelAreaOpen(tab, lang);
    return tab.evaluate(`${visibleControl(CANCEL_NOW[lang])}.closest("section, form, dialog, [role=region], [role=dialog]").innerText.replace(/\\s+/g, " ")`);
  };

  for (const lang of ["de", "en"]) {
    test(`Pro mit vorgemerktem Starter (${lang}): Der Kündigungsbereich sagt vor dem Klick, dass die Kündigung den Wechsel zu Starter aufhebt`, async () => {
      await visit({ lang, search: CANCEL_HASH, subscription: runningSubscription(PRO_UNTIL_STARTER) }, async ({ tab, cancelRequests }) => {
        assert.match(await cancelAreaText(tab, lang), LIFTS_SWITCH[lang], "Nimmt der Kunde die Kündigung später zurück, zahlt er ohne Vorwarnung weiter Pro");
        assert.deepEqual(cancelRequests, []);
      });
    });
  }

  test("Pro ohne vorgemerkten Wechsel: Der Kündigungsbereich spricht nicht von einem Wechsel", async () => {
    await visit({ search: CANCEL_HASH, subscription: runningSubscription({ planSlug: "business", priceCents: 999 }) }, async ({ tab }) => {
      assert.doesNotMatch(await cancelAreaText(tab, "de"), /Wechsel/i);
    });
  });

  test("Ein Doppelklick auf „Jetzt kündigen“ schickt nur einen Auftrag", async () => {
    await visit({ search: CANCEL_HASH, ...cancelLeadsTo(CANCELLED_SUBSCRIPTION) }, async ({ tab, cancelRequests }) => {
      await cancelAreaOpen(tab);
      await tab.evaluate(`((button) => { for (let click = 0; click < ${TWO_CLICKS}; click += 1) button.click(); })(${visibleControl(CANCEL_NOW.de)})`);
      await shownEnd(tab);
      assert.equal(cancelRequests.length, 1);
    });
  });

  test("Kennt der Server das Enddatum nicht, kann der Kunde trotzdem kündigen und sieht kein erfundenes Datum", async () => {
    await visit({ search: CANCEL_HASH, subscription: runningSubscription({ ...PAYMENT_OPEN, currentPeriodEnd: null }) }, async ({ tab }) => {
      await cancelAreaOpen(tab);
      await shownManagement(tab);
    });
  });
});

describe("/app/bezahlen#kuendigen: Der Kunde kommt direkt zum Kündigen", { skip: SKIP }, () => {
  for (const { what, lang, size, subscription } of [
    { what: "Laufendes Abo", lang: "de", subscription: RUNNING_SUBSCRIPTION },
    { what: "Laufendes Abo, Handy auf Englisch", lang: "en", size: PHONE, subscription: RUNNING_SUBSCRIPTION },
    { what: "Zahlung offen, Handy", lang: "de", size: PHONE, subscription: OPEN_PAYMENT },
  ]) {
    test(`${what}: Der Kündigungsbereich ist sofort offen und im Fenster zu sehen, der Fokus steht darin, und gekündigt ist noch nichts`, async () => {
      await visit({ lang, size, search: CANCEL_HASH, subscription }, async ({ tab, cancelRequests }) => {
        await cancelAreaOpen(tab, lang);
        await assertFocusInCancelArea(tab, lang);
        const seen = await shownManagement(tab);
        assert.ok(seen.overflow <= 0, `waagrechter Überlauf von ${seen.overflow} px`);
        assert.deepEqual(cancelRequests, []);
      });
    });
  }

  test("Zahlung offen: Auch ohne den Anker führt „Verträge hier kündigen“ zum Kündigen", async () => {
    const answers = changesTo(OPEN_PAYMENT, runningSubscription({ ...PAYMENT_OPEN, ...CANCELLED }), { order: "cancel" });
    await visit(answers, async ({ tab, cancelRequests }) => {
      await shownManagement(tab);
      await pressWithKeyboard(tab, OPEN_CANCEL.de);
      await cancelAreaOpen(tab);
      await pressWithKeyboard(tab, CANCEL_NOW.de);
      await shownEnd(tab);
      assert.equal(cancelRequests.length, 1);
    });
  });

  test("Schon gekündigt: Das Ende steht da und nichts fordert zu einer zweiten Kündigung auf", async () => {
    await visit({ search: CANCEL_HASH, subscription: CANCELLED_SUBSCRIPTION }, async ({ tab }) => {
      await shownManagement(tab);
      await shownEnd(tab);
    });
  });

  test("Der Stand lädt erst beim zweiten Versuch: Nach „Erneut versuchen“ ist der Kündigungsbereich offen", async () => {
    await visit({ search: CANCEL_HASH, subscription: SERVER_ERROR }, async ({ tab, answerWith }) => {
      await tab.until("„Erneut versuchen“ steht da", isThere(/erneut/i));
      answerWith({ subscription: RUNNING_SUBSCRIPTION });
      await pressWithKeyboard(tab, /erneut/i);
      await cancelAreaOpen(tab);
    });
  });

  for (const { lang, size } of [{ lang: "de" }, { lang: "en", size: PHONE }]) {
    test(`Angemeldet ohne laufendes Abo (${lang}): Die Seite sagt es und verweist auf /kuendigen, statt etwas zu verkaufen`, async () => {
      await visit({ lang, size, search: CANCEL_HASH, subscription: WITHOUT_SUBSCRIPTION }, async ({ tab, orders }) => {
        const seen = await look(tab, "Die Seite sagt, dass es kein laufendes Abo gibt", textMatches(NO_SUBSCRIPTION[lang]));
        assertLinkToCancelPage(seen);
        assertNoInvitationToBuy(seen, orders);
        assert.ok(seen.overflow <= 0, `waagrechter Überlauf von ${seen.overflow} px`);
      });
    });
  }
});

describe("/app/bezahlen#kuendigen: Wer nicht angemeldet ist, meldet sich an und kündigt danach", { skip: SKIP }, () => {
  const askedToSignIn = (tab, lang = "de") => look(tab, `Der Verweis ${SIGN_IN[lang]} steht da`, isThere(SIGN_IN[lang]));

  async function goToSignIn(tab, lang = "de") {
    await askedToSignIn(tab, lang);
    await pressWithKeyboard(tab, SIGN_IN[lang]);
    await tab.until("Der Browser geht zur Anmeldung", `location.pathname === "/auth/login"`);
  }

  for (const { lang, size, search, tarif } of [
    { lang: "de", search: "?tarif=starter", tarif: "starter" },
    { lang: "en", size: PHONE, search: "", tarif: "business" },
  ]) {
    test(`Adresse „${search}“ (${lang}): „Zum Kündigen anmelden“ und /kuendigen statt Kaufformular, und nach der Anmeldung ist der Kündigungsbereich offen, aber nur einmal`, async () => {
      await visit({ lang, size, search: `${search}${CANCEL_HASH}`, subscription: ANONYMOUS }, async ({ tab, orders, cancelRequests, answerWith }) => {
        const seen = await askedToSignIn(tab, lang);
        assertLinkToCancelPage(seen);
        assertNoInvitationToBuy(seen, orders);
        assert.ok(seen.overflow <= 0, `waagrechter Überlauf von ${seen.overflow} px`);

        await goToSignIn(tab, lang);
        assert.equal(await tab.evaluate("location.search"), `?tarif=${tarif}`, "Ohne Tarif führt die Anmeldung nicht zurück auf diese Seite");

        answerWith({ subscription: RUNNING_SUBSCRIPTION });
        await tab.open(`${PAGE}?tarif=${tarif}`);
        await cancelAreaOpen(tab, lang);
        await assertFocusInCancelArea(tab, lang);
        assert.deepEqual(cancelRequests, [], "Die Anmeldung allein darf nicht kündigen");

        await tab.open(`${PAGE}?tarif=${tarif}`);
        await assertCancelAreaClosed(tab, lang);
      });
    });
  }

  test("Nach der Anmeldung zeigt sich, dass es kein laufendes Abo gibt: Die Seite sagt es, statt etwas zu verkaufen", async () => {
    await visit({ search: CANCEL_HASH, subscription: ANONYMOUS }, async ({ tab, orders, answerWith }) => {
      await goToSignIn(tab);
      answerWith({ subscription: WITHOUT_SUBSCRIPTION });
      await tab.open(`${PAGE}?tarif=business`);
      const seen = await look(tab, "Die Seite sagt, dass es kein laufendes Abo gibt", textMatches(NO_SUBSCRIPTION.de));
      assertLinkToCancelPage(seen);
      assertNoInvitationToBuy(seen, orders);
    });
  });

  for (const { minutes, what, check } of [
    { minutes: 14, what: "öffnet sich der Kündigungsbereich", check: cancelAreaOpen },
    { minutes: 16, what: "sieht er sein Abo ohne offene Kündigung, denn der Wunsch ist zu alt", check: assertCancelAreaClosed },
  ]) {
    test(`Der Kunde braucht für die Anmeldung ${minutes} Minuten: Danach ${what}`, async () => {
      await visit({ search: CANCEL_HASH, subscription: ANONYMOUS, beforeScripts: [CLOCK_AHEAD] }, async ({ tab, answerWith }) => {
        await goToSignIn(tab);
        await tab.evaluate(`sessionStorage.setItem("${MINUTES_AHEAD}", "${minutes}")`);
        answerWith({ subscription: RUNNING_SUBSCRIPTION });
        await tab.open(`${PAGE}?tarif=business`);
        await check(tab);
      });
    });
  }

  test("Der Browser sperrt den Speicher: Der Weg zur Anmeldung geht trotzdem, und angemeldet öffnet der Link den Kündigungsbereich", async () => {
    await visit({ search: CANCEL_HASH, subscription: ANONYMOUS, beforeScripts: [STORAGE_LOCKED] }, async ({ tab, answerWith }) => {
      await goToSignIn(tab);
      answerWith({ subscription: RUNNING_SUBSCRIPTION });
      await tab.open(`${PAGE}${CANCEL_HASH}`);
      await cancelAreaOpen(tab);
    });
  });

  test("Wer die Anmeldung abbricht und danach einen Tarif wählt, sieht die Bestellung", async () => {
    await visit({ search: CANCEL_HASH, subscription: ANONYMOUS }, async ({ tab }) => {
      await goToSignIn(tab);
      await tab.open(`${PAGE}?tarif=starter`);
      await shownOrder(tab);
    });
  });
});

describe("/app/bezahlen#kundenportal: Alte Links zum Kundenportal führen zu „Dein Abo“", { skip: SKIP }, () => {
  const BEFORE = "/impressum";
  const atSignIn = (tab, tarif) => tab.until(`Der Browser steht bei der Anmeldung mit Tarif ${tarif}`, `location.pathname + location.search === "/auth/login?tarif=${tarif}"`);

  for (const { search, tarif } of [{ search: "", tarif: "business" }, { search: "?tarif=starter", tarif: "starter" }]) {
    test(`Abgemeldet, Adresse „${search}${PORTAL_HASH}“: Der Browser geht ohne Buchung zur Anmeldung, und „Zurück“ führt nicht wieder dorthin`, async () => {
      await visit({ page: BEFORE, subscription: ANONYMOUS }, async ({ tab, orders, answerWith }) => {
        await tab.open(`${PAGE}${search}${PORTAL_HASH}`);
        await atSignIn(tab, tarif);
        assert.deepEqual(orders, [], "Wer sein Abo sehen will, bekommt eine Stripe-Sitzung bestellt");
        await tab.back(BEFORE);

        answerWith({ subscription: RUNNING_SUBSCRIPTION });
        await tab.open(`${PAGE}?tarif=${tarif}`);
        await assertCancelAreaClosed(tab);
      });
    });
  }

  test("Der Kunde hat vorher eine Anmeldung zum Kündigen abgebrochen: Nach der Anmeldung über den alten Link sieht er sein Abo, nicht die Kündigung", async () => {
    await visit({ search: CANCEL_HASH, subscription: ANONYMOUS }, async ({ tab, answerWith }) => {
      await tab.until("„Zum Kündigen anmelden“ steht da", isThere(SIGN_IN.de));
      await pressWithKeyboard(tab, SIGN_IN.de);
      await atSignIn(tab, "business");

      await tab.open(`${PAGE}?tarif=starter${PORTAL_HASH}`);
      await atSignIn(tab, "starter");
      answerWith({ subscription: RUNNING_SUBSCRIPTION });
      await tab.open(`${PAGE}?tarif=starter`);
      await assertCancelAreaClosed(tab);
    });
  });

  test("Angemeldet mit Abo: „Dein Abo“ steht da, ohne offene Kündigung", async () => {
    await visit({ search: PORTAL_HASH }, async ({ tab, orders }) => {
      await assertCancelAreaClosed(tab);
      assert.deepEqual(orders, []);
    });
  });

  test("Angemeldet ohne Abo: Die Bestellung steht da", async () => {
    await visit({ search: PORTAL_HASH, subscription: WITHOUT_SUBSCRIPTION }, async ({ tab }) => {
      await shownOrder(tab);
    });
  });
});

describe("/app/bezahlen: Die Kündigung geht schief", { skip: SKIP }, () => {
  async function pressCancelNow(tab, lang = "de") {
    await cancelAreaOpen(tab, lang);
    await pressWithKeyboard(tab, CANCEL_NOW[lang]);
  }

  for (const { what, lang = "de", cancel } of [
    { what: "502", cancel: UNAVAILABLE },
    { what: "502, Englisch", lang: "en", cancel: UNAVAILABLE },
    { what: "409", cancel: conflict("subscription_unclear") },
    { what: "keine Antwort", cancel: NO_ANSWER },
  ]) {
    test(`${what}, das Abo läuft weiter: „Die Kündigung ist nicht gespeichert“ mit E-Mail-Adresse als zweitem Weg, und ein neuer Versuch klappt`, async () => {
      await visit({ lang, search: CANCEL_HASH, cancel }, async ({ tab, cancelRequests, answerWith }) => {
        await pressCancelNow(tab, lang);
        await tab.until("Die Meldung, dass die Kündigung nicht gespeichert ist, steht da", messageMatches(NOT_SAVED[lang]));
        const seen = await shownManagement(tab);
        assertMessageWithContact(seen);
        assert.match(seen.text, ACTIVE[lang], "Das Abo läuft weiter, die Seite sagt es nicht");
        assert.doesNotMatch(seen.text, CONFIRMED_BY_EMAIL[lang], "Ohne Kündigung kommt keine Bestätigung");

        answerWith(cancelLeadsTo(CANCELLED_SUBSCRIPTION));
        if (!(await tab.evaluate(isThere(CANCEL_NOW[lang])))) await pressWithKeyboard(tab, OPEN_CANCEL[lang]);
        await pressCancelNow(tab, lang);
        await shownEnd(tab, lang);
        assert.doesNotMatch((await shownManagement(tab)).text, NOT_SAVED[lang], "Die alte Fehlermeldung steht noch da");
        assert.equal(cancelRequests.length, TWO_CLICKS);
      });
    });
  }

  for (const [what, answer] of [["502", UNAVAILABLE], ["keine Antwort", NO_ANSWER]]) {
    test(`${what}, aber die Kündigung ist beim Server angekommen: Das Ende steht da und nicht, dass sie fehlt`, async () => {
      await visit({ search: CANCEL_HASH, ...cancelLeadsTo(CANCELLED_SUBSCRIPTION, answer) }, async ({ tab }) => {
        await pressCancelNow(tab);
        await shownEnd(tab);
        assert.doesNotMatch((await shownManagement(tab)).text, NOT_SAVED.de, "Die Seite sagt, die Kündigung sei nicht gespeichert, obwohl sie es ist");
      });
    });
  }

  test("Die Kündigung ist gespeichert, nur der neue Stand lädt nicht: Die Seite behauptet nicht, sie fehle, und zeigt das Abo nicht weiter als aktiv", async () => {
    await visit({ search: CANCEL_HASH, ...cancelLeadsTo(SERVER_ERROR) }, async ({ tab, cancelRequests }) => {
      await pressCancelNow(tab);
      const seen = await look(tab, "Eine Meldung steht da, der Kündigungsbereich ist weg", `${SHOWN}.messages.length > 0 && !${isThere(CANCEL_NOW.de)}`);
      assert.equal(cancelRequests.length, 1);
      assertMessageWithContact(seen);
      assert.doesNotMatch(seen.text, NOT_SAVED.de);
      assert.doesNotMatch(seen.text, ACTIVE.de);
    });
  });

  test("Das Abo ist inzwischen beendet (409): Die Seite sagt, dass es kein laufendes Abo gibt, statt etwas zu verkaufen", async () => {
    await visit({ search: CANCEL_HASH, ...cancelLeadsTo(WITHOUT_SUBSCRIPTION, conflict("no_subscription")) }, async ({ tab, orders }) => {
      await pressCancelNow(tab);
      const seen = await look(tab, "Die Seite sagt, dass es kein laufendes Abo gibt", textMatches(NO_SUBSCRIPTION.de));
      assertLinkToCancelPage(seen);
      assertNoInvitationToBuy(seen, orders);
    });
  });

  test("Die Anmeldung ist abgelaufen (401): „Zum Kündigen anmelden“ steht da, kein Kaufformular", async () => {
    await visit({ search: CANCEL_HASH, ...cancelLeadsTo(ANONYMOUS, ANONYMOUS) }, async ({ tab, orders }) => {
      await pressCancelNow(tab);
      const seen = await look(tab, "„Zum Kündigen anmelden“ steht da", isThere(SIGN_IN.de));
      assertNoInvitationToBuy(seen, orders);
    });
  });
});

describe("/app/bezahlen: Der Kunde nimmt die Kündigung zurück", { skip: SKIP }, () => {
  for (const lang of ["de", "en"]) {
    test(`Nach „Kündigung zurücknehmen“ (${lang}) ist das Abo wieder aktiv, mit nächster Abbuchung und ohne Enddatum`, async () => {
      await visit({ lang, ...resumeLeadsTo(RUNNING_SUBSCRIPTION) }, async ({ tab, resumeRequests, cancelRequests }) => {
        await shownManagement(tab);
        await pressWithKeyboard(tab, RESUME[lang]);
        await tab.until("Das Abo ist wieder aktiv", textMatches(ACTIVE[lang]));
        const { text } = await shownManagement(tab);
        assert.doesNotMatch(text, ENDS[lang], "Das Enddatum steht noch da");
        assert.ok(text.includes(PERIOD_END_DAY[lang]), "Die nächste Abbuchung fehlt");
        assert.equal(await tab.evaluate(isThere(RESUME[lang])), false, "„Kündigung zurücknehmen“ steht noch da");
        assert.equal(await tab.evaluate(isThere(OPEN_CANCEL[lang])), true, "Der Kunde kann nicht noch einmal kündigen");
        assert.deepEqual(resumeRequests.map(({ method }) => method), ["POST"]);
        assert.deepEqual(cancelRequests, []);
      });
    });
  }

  test("Gerade erst gekündigt: Die Kündigung lässt sich gleich zurücknehmen, und der Hinweis auf die Bestätigung verschwindet", async () => {
    let current = RUNNING_SUBSCRIPTION;
    const switchTo = (next) => () => {
      current = next;
      return DONE;
    };
    await visit({ search: CANCEL_HASH, subscription: () => current, cancel: switchTo(CANCELLED_SUBSCRIPTION), resume: switchTo(RUNNING_SUBSCRIPTION) }, async ({ tab }) => {
      await cancelAreaOpen(tab);
      await pressWithKeyboard(tab, CANCEL_NOW.de);
      await shownEnd(tab);
      await pressWithKeyboard(tab, RESUME.de);
      await tab.until("Das Abo ist wieder aktiv", textMatches(ACTIVE.de));
      await assertCancelAreaClosed(tab);
      assert.doesNotMatch((await tab.evaluate(SHOWN)).text, CONFIRMED_BY_EMAIL.de, "Der Hinweis auf die Bestätigung der Kündigung steht noch da");
    });
  });

  test("Ein laufendes Abo ohne Kündigung bietet kein Zurücknehmen an", async () => {
    await visit({}, async ({ tab }) => {
      await shownManagement(tab);
      assert.equal(await tab.evaluate(isThere(RESUME.de)), false);
    });
  });

  for (const [what, resume] of [["502", UNAVAILABLE], ["409", conflict("subscription_unclear")], ["keine Antwort", NO_ANSWER]]) {
    test(`Das Zurücknehmen scheitert (${what}): Eine Meldung mit E-Mail-Adresse steht da, das Abo ist weiter gekündigt, und ein neuer Versuch klappt`, async () => {
      await visit({ subscription: CANCELLED_SUBSCRIPTION, resume }, async ({ tab, answerWith }) => {
        await shownManagement(tab);
        await pressWithKeyboard(tab, RESUME.de);
        await tab.until("Eine Meldung mit Kontakt steht da", `${SHOWN}.messages.length > 0 && ${SHOWN}.links.some(({ href }) => href.startsWith("mailto:"))`);
        await tab.until("„Kündigung zurücknehmen“ ist wieder frei", isUsable(RESUME.de));
        const seen = await shownManagement(tab);
        assertMessageWithContact(seen);
        assert.match(seen.text, ENDS.de);
        assert.doesNotMatch(seen.text, NOT_SAVED.de, "Die Kündigung ist gespeichert, nur das Zurücknehmen nicht");

        answerWith(resumeLeadsTo(RUNNING_SUBSCRIPTION));
        await pressWithKeyboard(tab, RESUME.de);
        await tab.until("Das Abo ist wieder aktiv", textMatches(ACTIVE.de));
      });
    });
  }
});

describe("/app/bezahlen: Der Kunde kommt mit „Zurück“ wieder", { skip: SKIP }, () => {
  test("Er hat inzwischen woanders gekündigt: Die Seite aus dem Zwischenspeicher des Browsers holt den neuen Stand", async () => {
    await visit({}, async ({ tab, answerWith }) => {
      await shownManagement(tab);
      answerWith({ subscription: CANCELLED_SUBSCRIPTION });
      await tab.evaluate(RESTORED_FROM_CACHE);
      await shownEnd(tab);
      assert.doesNotMatch((await shownManagement(tab)).text, ACTIVE.de);
    });
  });
});

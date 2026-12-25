import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  ANONYMOUS,
  DONE,
  HTTP,
  PAYMENT_OPEN,
  PHONE,
  PUBLISHABLE_KEY,
  RUNNING_SUBSCRIPTION,
  SHOWN,
  SKIP,
  assertMessageWithContact,
  json,
  leadsToSignIn,
  paymentPage,
  pressWithKeyboard,
  runningSubscription,
  shownManagement,
  shownOrder,
  visibleControl,
} from "./bezahlseite.js";
import { NO_ANSWER } from "./neue-seite-im-browser.js";
import { STRIPE_JS, bankAsksForApproval, declineAtStripe, failPaymentField, finishApproval, redirectAtStripe, seenByStripe } from "./stripe-attrappe.js";

const PAGE = "/neu/app/bezahlen";
const BROWSER_LANGUAGE = Object.freeze({ de: "de-DE", en: "en-US" });
const SETUP_ID = "seti_attrappe";
const SETUP_SECRET = `${SETUP_ID}_secret_attrappe`;
const PAYMENT_SECRET = "pi_attrappe_secret_attrappe";
const SECOND_PAYMENT_SECRET = "pi_zweite_secret_attrappe";
const BACK_FROM_STRIPE = `?tarif=starter&setup_intent=${SETUP_ID}&setup_intent_client_secret=${SETUP_SECRET}&redirect_status=succeeded`;
const CONFIRM_REQUEST = /\/payment-method\/confirm$/;
const SUBSCRIPTION_REQUEST = /\/billing\/subscription$/;
const BOTH_APPROVALS = 2;

const CHANGE = Object.freeze({ de: /^(?:Zahlungsmittel )?(?:ändern|hinterlegen)$/i, en: /^(?:change|update|add)(?: payment method)?$/i });
const SAVE = Object.freeze({ de: /^(?:(?:Neues )?Zahlungsmittel )?speichern(?:\s|$)/i, en: /^save(?:\s|$)/i });
const ABORT = /^Abbrechen$/i;
const AT_ONCE = Object.freeze({ de: /\bsofort\b/i, en: /immediately|right away|straight away/i });
const ACTIVE = Object.freeze({ de: /\baktiv\b/i, en: /\bactive\b/i });
const SAVED = Object.freeze({ de: /Zahlungsmittel ist (?:jetzt )?gespeichert/i, en: /payment method (?:is|has been|was) (?:now )?saved/i });
const PAYMENT_FAILED = Object.freeze({ de: /Zahlung hat nicht geklappt/i, en: /payment (?:did not|didn[’']t) (?:go through|work)/i });
const NOT_SAVED = /nicht gespeichert|nicht geklappt|bisherige\w* Zahlungsmittel/i;
const PAYMENT_RUNNING = /Zahlung läuft noch/i;
const DECLINED = "Deine Karte wurde abgelehnt.";

const OLD_CARD = "4242";
const NEW_CARD = "5555";
const paymentMethod = Object.freeze({ id: "pm_neu", type: "card", last4: NEW_CARD });
const WITH_NEW_CARD = runningSubscription({ paymentMethod });
const UNPAID = runningSubscription(PAYMENT_OPEN);
const [OPEN_INVOICE, EARLIER_INVOICE] = PAYMENT_OPEN.invoices;
const DUE_CENTS = OPEN_INVOICE.dueCents;
const UNPAID_TWICE = runningSubscription({ ...PAYMENT_OPEN, invoices: [OPEN_INVOICE, { ...EARLIER_INVOICE, status: "open", dueCents: EARLIER_INVOICE.amountCents }] });
const UNPAID_WITH_NEW_CARD = runningSubscription({ ...PAYMENT_OPEN, paymentMethod });
const SETUP = json(HTTP.ok, { clientSecret: SETUP_SECRET });
const UNAVAILABLE = json(HTTP.badGateway, { error: "billing_unavailable" });
const PAYMENT_REFUSED = json(HTTP.paymentRequired, { error: "payment_failed" });
const needsApproval = (clientSecret) => json(HTTP.ok, { status: "requires_action", clientSecret });

const visitPaymentSite = paymentPage("bezahlen-zahlungsmittel-");
const visit = ({ lang = "de", ...given }, check) =>
  visitPaymentSite(
    { subscription: RUNNING_SUBSCRIPTION, state: json(HTTP.forbidden, { error: "tenant_not_active" }), setup: SETUP, browserLanguage: BROWSER_LANGUAGE[lang], ...given },
    check,
  );

function confirmingLeadsTo(after, { before = RUNNING_SUBSCRIPTION, answers = [DONE] } = {}) {
  let current = before;
  let times = 0;
  return {
    subscription: () => current,
    confirmMethod() {
      const answer = answers[Math.min(times, answers.length - 1)];
      times += 1;
      current = Array.isArray(after) ? after[Math.min(times, after.length) - 1] : after;
      return answer;
    },
  };
}

const orderAnnouncing = (announcedCents) => ({ method: "POST", body: { setupIntentId: SETUP_ID, announcedCents } });
const ORDER = orderAnnouncing(0);
const ORDER_FOR_OPEN_PAYMENT = orderAnnouncing(DUE_CENTS);
const isUsable = (pattern) => `${visibleControl(pattern)}?.disabled === false`;
const textMatches = (pattern) => `${pattern}.test(${SHOWN}.text)`;
const messageMatches = (...patterns) => `((text) => ${patterns.map((pattern) => `${pattern}.test(text)`).join(" && ")})(${SHOWN}.messages.join(" "))`;
const showsCard = (last4) => `${SHOWN}.text.includes(${JSON.stringify(last4)})`;
const doubleClick = (tab, pattern) => tab.evaluate(`((button) => { button.click(); button.click(); })(${visibleControl(pattern)})`);

async function openField(tab, lang = "de") {
  await tab.until(`Der Knopf ${CHANGE[lang]} steht da`, isUsable(CHANGE[lang]));
  await tab.settle();
  await pressWithKeyboard(tab, CHANGE[lang]);
  return fieldShown(tab, lang);
}

async function fieldShown(tab, lang = "de") {
  await tab.until(`Das Zahlungsfeld von Stripe und der Knopf ${SAVE[lang]} stehen da`, `${SHOWN}.paymentFields === 1 && ${isUsable(SAVE[lang])}`);
  await tab.settle();
  return tab.evaluate(SHOWN);
}

async function saveNewCard(tab, lang = "de") {
  await openField(tab, lang);
  await pressWithKeyboard(tab, SAVE[lang]);
}

async function saveAndReturnFromStripe(tab) {
  await openField(tab);
  await redirectAtStripe(tab, "succeeded");
  await pressWithKeyboard(tab, SAVE.de);
}

async function look(tab, what, condition) {
  await tab.until(what, `${SHOWN}.paymentFields === 0 && ${condition}`);
  return shownManagement(tab);
}

async function newCardIsShown(tab) {
  const seen = await look(tab, "Das neue Zahlungsmittel steht da", showsCard(NEW_CARD));
  assert.ok(!seen.text.includes(OLD_CARD), "Das alte Zahlungsmittel steht noch da");
  assert.doesNotMatch(seen.text, NOT_SAVED, "Die Seite sagt, es habe nicht geklappt, obwohl das neue Zahlungsmittel gilt");
  return seen;
}

async function oldCardStays(tab) {
  await tab.until("Eine Meldung mit Kontakt oder dem Grund steht da", `${SHOWN}.messages.length > 0`);
  await tab.settle();
  const seen = await tab.evaluate(SHOWN);
  assert.ok(seen.text.includes(OLD_CARD), `Das bisherige Zahlungsmittel gilt weiter und steht nicht da (gesehen: ${seen.text})`);
  assert.ok(!seen.text.includes(NEW_CARD));
  assert.doesNotMatch(seen.text, SAVED.de, "Die Seite sagt, das neue Zahlungsmittel sei gespeichert");
  return seen;
}

function serverChargesOnlyAnnounced({ before, due }) {
  const charged = [];
  let current = before;
  let dueCents = 0;
  return {
    charged,
    paymentBecomesDue() {
      current = due.subscription;
      dueCents = due.cents;
    },
    answers: {
      subscription: () => current,
      confirmMethod({ announcedCents = 0 }) {
        if (dueCents > announcedCents) return json(HTTP.conflict, { error: "amount_not_announced" });
        if (dueCents > 0) charged.push(dueCents);
        dueCents = 0;
        current = WITH_NEW_CARD;
        return DONE;
      },
    },
  };
}

async function newClickChargesTheShownAmounts(tab, { charged, amounts, cents }) {
  const everythingShown = `${amounts.map((amount) => textMatches(new RegExp(amount))).join(" && ")} && ${textMatches(AT_ONCE.de)}`;
  const buttonShown = `(${isUsable(SAVE.de)} || ${isUsable(CHANGE.de)})`;
  await tab.until(`Die fälligen Beträge ${amounts.join(" und ")}, „sofort“ und ein Knopf stehen da`, `${everythingShown} && ${buttonShown}`);
  await oldCardStays(tab);
  assert.deepEqual(charged, [], "Es wird abgebucht, bevor der Kunde den Betrag gesehen und noch einmal geklickt hat");
  await tryAgain(tab);
  assert.match((await newCardIsShown(tab)).text, ACTIVE.de);
  assert.deepEqual(charged, [cents]);
}

async function tryAgain(tab) {
  if (await tab.evaluate(isUsable(SAVE.de))) await pressWithKeyboard(tab, SAVE.de);
  else await saveNewCard(tab);
}

const addressAfterReturn = (tab) => tab.evaluate("location.search + location.hash");

describe("/neu/app/bezahlen: Der Kunde ändert sein Zahlungsmittel", { skip: SKIP }, () => {
  for (const { lang, size } of [{ lang: "de" }, { lang: "en", size: PHONE }]) {
    test(`${lang}, nur mit der Tastatur: Das Feld von Stripe öffnet sich in der Ansicht, nach dem Speichern stehen die neuen letzten vier Stellen da`, async () => {
      await visit({ lang, size, ...confirmingLeadsTo(WITH_NEW_CARD) }, async ({ tab, setupRequests, methodRequests, orders }) => {
        await shownManagement(tab);
        assert.deepEqual(setupRequests, [], "Schon das Ansehen beginnt eine Einrichtung bei Stripe");
        assert.ok(!tab.requests.includes(STRIPE_JS), "Stripe.js lädt, bevor der Kunde sein Zahlungsmittel ändern will");

        const open = await openField(tab, lang);
        assert.ok(open.overflow <= 0, `waagrechter Überlauf von ${open.overflow} px`);
        assert.doesNotMatch(open.text, AT_ONCE[lang], "Es ist nichts offen, und die Seite kündigt eine Abbuchung an");
        const { keys, setupElements, paymentElements } = await seenByStripe(tab);
        assert.deepEqual(keys, [PUBLISHABLE_KEY]);
        assert.deepEqual(setupElements.map(({ clientSecret }) => clientSecret), [SETUP_SECRET]);
        const [{ appearance }] = setupElements;
        assert.match(appearance?.variables?.fontFamily ?? "", /Space Grotesk/, "Das Zahlungsfeld hat nicht unsere Schrift");
        assert.deepEqual(paymentElements.map(({ wallets }) => wallets?.link), ["never"], "Link ist nicht abgeschaltet");
        assert.deepEqual(methodRequests, []);

        await pressWithKeyboard(tab, SAVE[lang]);
        const seen = await newCardIsShown(tab);
        assert.match(seen.messages.join(" "), SAVED[lang], "Keine Meldung bestätigt, dass das neue Zahlungsmittel gespeichert ist");
        assert.deepEqual(setupRequests.map(({ method }) => method), ["POST"]);
        assert.deepEqual(methodRequests, [ORDER]);
        assert.deepEqual(orders, [], "Für das neue Zahlungsmittel wird ein neuer Kauf angelegt");
        assert.deepEqual(await tab.violations(), [], "Die Inhaltsrichtlinie blockiert etwas");
      });
    });
  }

  test("Doppelklicks auf „Ändern“ und „Speichern“ lösen alles nur einmal aus", async () => {
    await visit(confirmingLeadsTo(WITH_NEW_CARD), async ({ tab, setupRequests, methodRequests }) => {
      await tab.until("Der Knopf zum Ändern steht da", isUsable(CHANGE.de));
      await doubleClick(tab, CHANGE.de);
      await fieldShown(tab);
      await doubleClick(tab, SAVE.de);
      await newCardIsShown(tab);
      assert.equal(setupRequests.length, 1);
      assert.equal((await seenByStripe(tab)).setupConfirmations.length, 1);
      assert.equal(methodRequests.length, 1);
    });
  });

  test("Es ist noch kein Zahlungsmittel hinterlegt: Der Kunde kann eines hinterlegen", async () => {
    await visit(confirmingLeadsTo(WITH_NEW_CARD, { before: runningSubscription({ paymentMethod: null }) }), async ({ tab }) => {
      await saveNewCard(tab);
      await newCardIsShown(tab);
    });
  });

  for (const [what, given] of [["Abo aktiv", {}], ["Zahlung offen", PAYMENT_OPEN]]) {
    test(`Ohne veröffentlichbaren Schlüssel (${what}) gibt es keinen Knopf zum Ändern, sondern den Kontakt`, async () => {
      await visit({ subscription: runningSubscription({ ...given, publishableKey: null }) }, async ({ tab }) => {
        const seen = await shownManagement(tab);
        assert.ok(seen.links.some(({ href }) => href.startsWith("mailto:kontakt@sundartha.com")), "Der Kontakt fehlt");
        assert.deepEqual(seen.buttons.filter((label) => CHANGE.de.test(label)), []);
      });
    });
  }

  test("„Abbrechen“: Das Feld ist weg, das alte Zahlungsmittel steht da, nichts ist gespeichert, und Ändern geht danach wieder", async () => {
    await visit(confirmingLeadsTo(WITH_NEW_CARD), async ({ tab, methodRequests }) => {
      await openField(tab);
      await pressWithKeyboard(tab, ABORT);
      await look(tab, "Das Feld ist weg, das alte Zahlungsmittel steht da", showsCard(OLD_CARD));
      assert.deepEqual((await seenByStripe(tab)).setupConfirmations, []);
      assert.deepEqual(methodRequests, []);
      await saveNewCard(tab);
      await newCardIsShown(tab);
    });
  });
});

describe("/neu/app/bezahlen: Das neue Zahlungsmittel wird nicht gespeichert", { skip: SKIP }, () => {
  test("Stripe lehnt es ab: Der Grund und das alte Zahlungsmittel stehen da, der Server bekommt nichts, ein neuer Versuch klappt", async () => {
    await visit(confirmingLeadsTo(WITH_NEW_CARD), async ({ tab, methodRequests }) => {
      await openField(tab);
      await declineAtStripe(tab, DECLINED);
      await pressWithKeyboard(tab, SAVE.de);
      await tab.until("Der Grund von Stripe steht da", `${SHOWN}.messages.some((message) => message.includes(${JSON.stringify(DECLINED)}))`);
      await oldCardStays(tab);
      assert.deepEqual(methodRequests, []);
      await declineAtStripe(tab, null);
      await tryAgain(tab);
      await newCardIsShown(tab);
    });
  });

  for (const [what, answer] of [
    ["Die Einrichtung ist nicht fertig (409 setup_incomplete)", json(HTTP.conflict, { error: "setup_incomplete" })],
    ["Der Server findet die Einrichtung nicht (404 setup_not_found)", json(HTTP.notFound, { error: "setup_not_found" })],
    ["502", UNAVAILABLE],
    ["Keine Antwort", NO_ANSWER],
  ]) {
    test(`${what}: Eine Meldung mit Kontakt und das alte Zahlungsmittel stehen da, ein neuer Versuch klappt`, async () => {
      await visit({ confirmMethod: answer }, async ({ tab, answerWith }) => {
        await saveNewCard(tab);
        assertMessageWithContact(await oldCardStays(tab));
        answerWith(confirmingLeadsTo(WITH_NEW_CARD));
        await tryAgain(tab);
        await newCardIsShown(tab);
      });
    });
  }

  for (const [what, answer] of [["502", UNAVAILABLE], ["Keine Antwort", NO_ANSWER]]) {
    test(`${what}, aber das neue Zahlungsmittel gilt schon: Es steht da und keine Fehlermeldung`, async () => {
      await visit(confirmingLeadsTo(WITH_NEW_CARD, { answers: [answer] }), async ({ tab, methodRequests }) => {
        await saveNewCard(tab);
        await newCardIsShown(tab);
        assert.equal(methodRequests.length, 1);
      });
    });
  }

  for (const [what, given] of [
    ["Der Server beginnt keine Einrichtung (502)", { setup: UNAVAILABLE }],
    ["Der Server antwortet nicht", { setup: NO_ANSWER }],
    ["Stripe.js lädt nicht", { stripeJs: NO_ANSWER }],
  ]) {
    test(`${what}: Statt des Feldes stehen eine Meldung mit Kontakt und das alte Zahlungsmittel da`, async () => {
      await visit(given, async ({ tab, methodRequests }) => {
        await tab.until("Der Knopf zum Ändern steht da", isUsable(CHANGE.de));
        await tab.settle();
        await pressWithKeyboard(tab, CHANGE.de);
        assertMessageWithContact(await oldCardStays(tab));
        await look(tab, "Ändern geht wieder", isUsable(CHANGE.de));
        assert.deepEqual(methodRequests, []);
      });
    });
  }

  test("Das Feld von Stripe meldet, dass es nicht lädt: Eine Meldung mit Kontakt und das alte Zahlungsmittel stehen da", async () => {
    await visit({}, async ({ tab }) => {
      await openField(tab);
      await failPaymentField(tab);
      assertMessageWithContact(await oldCardStays(tab));
    });
  });

  test("Die Anmeldung ist abgelaufen (401): Die Seite führt zur Anmeldung, nicht zu einer neuen Bestellung", async () => {
    await visit(confirmingLeadsTo(ANONYMOUS, { answers: [ANONYMOUS] }), async ({ tab, orders }) => {
      await saveNewCard(tab);
      await leadsToSignIn(tab, orders);
    });
  });
});

describe("/neu/app/bezahlen: Rückkehr von einer Zahlungsart, die die Seite verlässt", { skip: SKIP }, () => {
  test("Hin und zurück: Das neue Zahlungsmittel wird genau einmal übernommen, auch wenn der Kunde danach neu lädt", async () => {
    await visit(confirmingLeadsTo(WITH_NEW_CARD), async ({ tab, methodRequests, orders }) => {
      await saveAndReturnFromStripe(tab);
      await newCardIsShown(tab);
      assert.equal(await addressAfterReturn(tab), "", "In der Adresse bleibt etwas von der Umleitung stehen");
      assert.deepEqual(methodRequests, [ORDER]);
      await tab.reload();
      await newCardIsShown(tab);
      assert.deepEqual(methodRequests, [ORDER], "Neu laden übernimmt das Zahlungsmittel ein zweites Mal");
      assert.deepEqual(orders, []);
    });
  });

  test("Die Angaben von Stripe sind aus der Adresse verschwunden, bevor der Server geantwortet hat, der Rest der Adresse bleibt", async () => {
    await visit({ confirmMethod: null, subscription: null }, async ({ tab }) => {
      const held = [CONFIRM_REQUEST, SUBSCRIPTION_REQUEST].map((request) => tab.hold(request));
      await tab.open(`/neu/app/bezahlen${BACK_FROM_STRIPE}`);
      assert.equal(await addressAfterReturn(tab), "?tarif=starter");
      for (const request of held) request.release();
    });
  });

  test("Die Bank oder der Zahlungsdienst hat nicht zugestimmt: Das alte Zahlungsmittel und eine Meldung stehen da", async () => {
    await visit({ search: BACK_FROM_STRIPE.replace("succeeded", "failed"), confirmMethod: json(HTTP.conflict, { error: "setup_incomplete" }) }, async ({ tab }) => {
      await oldCardStays(tab);
      assert.equal(await addressAfterReturn(tab), "?tarif=starter");
    });
  });

  test("Eine Zahlung ist offen, und die Bank verlangt nach der Rückkehr eine Freigabe: Sie öffnet sich, danach ist das Abo aktiv", async () => {
    const answers = confirmingLeadsTo([UNPAID_WITH_NEW_CARD, WITH_NEW_CARD], { before: UNPAID, answers: [needsApproval(PAYMENT_SECRET), DONE] });
    await visit(answers, async ({ tab, methodRequests }) => {
      await saveAndReturnFromStripe(tab);
      assert.deepEqual(await bankAsksForApproval(tab), [PAYMENT_SECRET]);
      await finishApproval(tab, { approved: true });
      const seen = await newCardIsShown(tab);
      assert.match(seen.text, ACTIVE.de);
      assert.deepEqual(methodRequests, [ORDER_FOR_OPEN_PAYMENT, ORDER_FOR_OPEN_PAYMENT], "Der Auftrag nennt nicht den Betrag, den der Kunde vor der Umleitung gesehen hat");
    });
  });
});

describe("/neu/app/bezahlen: Ein neues Zahlungsmittel begleicht die offene Zahlung", { skip: SKIP }, () => {
  for (const [lang, amount] of [["de", "6,12 €"], ["en", "€6.12"]]) {
    test(`${lang}: Vor dem Speichern steht da, welcher Betrag sofort abgebucht wird, danach ist das Abo aktiv`, async () => {
      await visit({ lang, ...confirmingLeadsTo(WITH_NEW_CARD, { before: UNPAID }) }, async ({ tab, methodRequests }) => {
        const { text } = await openField(tab, lang);
        assert.ok(text.includes(amount), `Der offene Betrag fehlt (gesehen: ${text})`);
        assert.match(text, AT_ONCE[lang], "Der Kunde erfährt nicht, dass sofort abgebucht wird");
        assert.deepEqual(methodRequests, []);
        await pressWithKeyboard(tab, SAVE[lang]);
        const seen = await newCardIsShown(tab);
        assert.match(seen.text, ACTIVE[lang]);
        assert.deepEqual(methodRequests, [ORDER_FOR_OPEN_PAYMENT]);
      });
    });

    test(`${lang}, die Zahlung scheitert (402): Das neue Zahlungsmittel ist gespeichert, die Zahlung bleibt offen, und beides steht da`, async () => {
      await visit({ lang, ...confirmingLeadsTo(UNPAID_WITH_NEW_CARD, { before: UNPAID, answers: [PAYMENT_REFUSED] }) }, async ({ tab }) => {
        await saveNewCard(tab, lang);
        const seen = await look(tab, "Eine Meldung sagt beides", messageMatches(SAVED[lang], PAYMENT_FAILED[lang]));
        assert.ok(seen.text.includes(NEW_CARD));
        assert.doesNotMatch(seen.text, ACTIVE[lang]);
        await look(tab, "Der Kunde kann es mit einem anderen Zahlungsmittel versuchen", isUsable(CHANGE[lang]));
      });
    });
  }

  test("Die Bank verlangt eine Freigabe: Erst danach geht derselbe Auftrag noch einmal hinaus, dann ist das Abo aktiv", async () => {
    const answers = confirmingLeadsTo([UNPAID_WITH_NEW_CARD, WITH_NEW_CARD], { before: UNPAID, answers: [needsApproval(PAYMENT_SECRET), DONE] });
    await visit(answers, async ({ tab, methodRequests, setupRequests }) => {
      await saveNewCard(tab);
      assert.deepEqual(await bankAsksForApproval(tab), [PAYMENT_SECRET]);
      await tab.settle();
      assert.deepEqual(methodRequests, [ORDER_FOR_OPEN_PAYMENT], "Der Auftrag geht schon vor der Freigabe ein zweites Mal hinaus");
      await finishApproval(tab, { approved: true });
      const seen = await newCardIsShown(tab);
      assert.match(seen.text, ACTIVE.de);
      assert.deepEqual(methodRequests, [ORDER_FOR_OPEN_PAYMENT, ORDER_FOR_OPEN_PAYMENT]);
      assert.equal(setupRequests.length, 1);
    });
  });

  test("Zwei Rechnungen sind offen, und die Bank verlangt für jede eine Freigabe: Beide öffnen sich nacheinander, dann ist das Abo aktiv", async () => {
    const answers = confirmingLeadsTo([UNPAID_WITH_NEW_CARD, UNPAID_WITH_NEW_CARD, WITH_NEW_CARD], {
      before: UNPAID,
      answers: [needsApproval(PAYMENT_SECRET), needsApproval(SECOND_PAYMENT_SECRET), DONE],
    });
    await visit(answers, async ({ tab }) => {
      await saveNewCard(tab);
      await bankAsksForApproval(tab);
      await finishApproval(tab, { approved: true });
      assert.deepEqual(await bankAsksForApproval(tab, BOTH_APPROVALS), [PAYMENT_SECRET, SECOND_PAYMENT_SECRET]);
      await finishApproval(tab, { approved: true });
      assert.match((await newCardIsShown(tab)).text, ACTIVE.de);
    });
  });

  test("Der Kunde gibt die Zahlung nicht frei: Das neue Zahlungsmittel ist gespeichert, die Zahlung bleibt offen, und die Seite versucht es nicht von selbst noch einmal", async () => {
    await visit(confirmingLeadsTo(UNPAID_WITH_NEW_CARD, { before: UNPAID, answers: [needsApproval(PAYMENT_SECRET)] }), async ({ tab, methodRequests }) => {
      await saveNewCard(tab);
      await bankAsksForApproval(tab);
      await finishApproval(tab, { approved: false });
      const seen = await look(tab, "Eine Meldung sagt beides", messageMatches(SAVED.de, PAYMENT_FAILED.de));
      assert.doesNotMatch(seen.text, ACTIVE.de);
      assert.deepEqual(methodRequests, [ORDER_FOR_OPEN_PAYMENT]);
    });
  });

  test("Die Lastschrift ist noch unterwegs (processing): Die Seite sagt, dass die Zahlung noch läuft, nicht dass sie gescheitert ist", async () => {
    const answers = confirmingLeadsTo(UNPAID_WITH_NEW_CARD, { before: UNPAID, answers: [json(HTTP.ok, { status: "processing" })] });
    await visit(answers, async ({ tab, methodRequests }) => {
      await saveNewCard(tab);
      const seen = await look(tab, "Eine Meldung sagt, dass die Zahlung noch läuft", messageMatches(PAYMENT_RUNNING));
      assert.doesNotMatch(seen.messages.join(" "), PAYMENT_FAILED.de);
      assert.deepEqual(methodRequests, [ORDER_FOR_OPEN_PAYMENT]);
    });
  });

  for (const [what, answer] of [["502", UNAVAILABLE], ["Keine Antwort", NO_ANSWER]]) {
    test(`${what}, aber die Zahlung ist schon beglichen: Das Abo ist aktiv, und keine Fehlermeldung steht da`, async () => {
      await visit(confirmingLeadsTo(WITH_NEW_CARD, { before: UNPAID, answers: [answer] }), async ({ tab }) => {
        await saveNewCard(tab);
        const seen = await newCardIsShown(tab);
        assert.match(seen.text, ACTIVE.de);
        assert.doesNotMatch(seen.text, PAYMENT_FAILED.de);
      });
    });
  }

  test("502, das neue Zahlungsmittel gilt, die Zahlung ist noch offen: Die Seite behauptet nicht, die Zahlung sei gescheitert, sondern nennt den Kontakt", async () => {
    await visit(confirmingLeadsTo(UNPAID_WITH_NEW_CARD, { before: UNPAID, answers: [UNAVAILABLE] }), async ({ tab }) => {
      await saveNewCard(tab);
      const seen = await look(tab, "Das neue Zahlungsmittel und eine Meldung stehen da", `${showsCard(NEW_CARD)} && ${SHOWN}.messages.length > 0`);
      assertMessageWithContact(seen);
      assert.doesNotMatch(seen.messages.join(" "), PAYMENT_FAILED.de, "Niemand weiß, ob Stripe gerade abbucht");
      assert.ok(!(await tab.evaluate(textMatches(ACTIVE.de))));
    });
  });
});

const BECOMES_DUE = [
  { what: "Das Abo war aktiv, die Zahlung ist inzwischen fällig", before: RUNNING_SUBSCRIPTION, announced: 0, due: { subscription: UNPAID, cents: DUE_CENTS }, amounts: ["6,12"] },
  { what: "Eine Zahlung war offen, eine zweite ist dazugekommen", before: UNPAID, announced: DUE_CENTS, due: { subscription: UNPAID_TWICE, cents: DUE_CENTS + EARLIER_INVOICE.amountCents }, amounts: ["6,12", "8,31"] },
];

describe("/neu/app/bezahlen: Nach dem Laden der Seite wird mehr fällig, als sie dem Kunden genannt hat", { skip: SKIP }, () => {
  for (const { what, before, announced, due, amounts } of BECOMES_DUE) {
    test(`${what}: Speichern bucht nichts ab, sondern zeigt Betrag und „sofort“, erst der neue Klick bucht ab`, async () => {
      const server = serverChargesOnlyAnnounced({ before, due });
      await visit(server.answers, async ({ tab }) => {
        await openField(tab);
        server.paymentBecomesDue();
        await pressWithKeyboard(tab, SAVE.de);
        await newClickChargesTheShownAmounts(tab, { charged: server.charged, amounts, cents: due.cents });
      });
    });

    test(`${what}, während der Kunde bei seinem Zahlungsdienst war: Die Rückkehr bucht nichts ab, erst der neue Klick`, async () => {
      const server = serverChargesOnlyAnnounced({ before, due });
      await visit(server.answers, async ({ tab, methodRequests }) => {
        await openField(tab);
        await redirectAtStripe(tab, "succeeded");
        server.paymentBecomesDue();
        await pressWithKeyboard(tab, SAVE.de);
        await tab.until("Die Seite ist vom Zahlungsdienst zurück", `performance.getEntriesByType("navigation")[0].name.includes("setup_intent=")`);
        await newClickChargesTheShownAmounts(tab, { charged: server.charged, amounts, cents: due.cents });
        assert.equal(methodRequests[0].body.announcedCents, announced);
      });
    });
  }
});

describe("/neu/app/bezahlen: Das neue Zahlungsmittel sieht aus wie das alte (gleiche Karte, gleiche letzte vier Stellen)", { skip: SKIP }, () => {
  for (const [what, answer] of [["502", UNAVAILABLE], ["Keine Antwort", NO_ANSWER]]) {
    for (const [state, after] of [["die Zahlung ist beglichen", RUNNING_SUBSCRIPTION], ["die Zahlung steht noch als offen da", UNPAID]]) {
      test(`Der Kunde gibt bei der Bank frei, danach ${what}, ${state}: Die Seite sagt, dass das neue Zahlungsmittel gespeichert ist`, async () => {
        const answers = confirmingLeadsTo([UNPAID, after], { before: UNPAID, answers: [needsApproval(PAYMENT_SECRET), answer] });
        await visit(answers, async ({ tab }) => {
          await saveNewCard(tab);
          await bankAsksForApproval(tab);
          await finishApproval(tab, { approved: true });
          const { messages } = await look(tab, "Eine Meldung steht da", `${SHOWN}.messages.length > 0 && ${isUsable(CHANGE.de)}`);
          assert.match(messages.join(" "), SAVED.de);
          assert.doesNotMatch(messages.join(" "), NOT_SAVED, "Die Seite sagt, es habe nicht geklappt, obwohl das Zahlungsmittel gespeichert ist");
        });
      });
    }
  }
});

const LOOKS_THE_SAME = [
  { what: "Karte durch Karte mit denselben letzten vier Stellen", kind: { type: "card", last4: OLD_CARD } },
  { what: "PayPal durch PayPal", kind: { type: "paypal", last4: null } },
];

describe("/neu/app/bezahlen: Der Kunde ersetzt sein Zahlungsmittel durch eines, das gleich aussieht, und der Auftrag endet ohne klare Antwort", { skip: SKIP }, () => {
  for (const { what, kind } of LOOKS_THE_SAME) {
    const before = runningSubscription({ paymentMethod: { id: "pm_bisher", ...kind } });
    const replaced = runningSubscription({ paymentMethod: { id: "pm_neu", ...kind } });
    for (const [failure, answer] of [["502", UNAVAILABLE], ["Keine Antwort", NO_ANSWER]]) {
      const messagesAfterSaving = (after, check) =>
        visit(confirmingLeadsTo(after, { before, answers: [answer] }), async ({ tab }) => {
          await saveNewCard(tab);
          const { messages } = await look(tab, "Eine Meldung steht da", `${SHOWN}.messages.length > 0 && ${isUsable(CHANGE.de)}`);
          check(messages.join(" "));
        });

      test(`${what}, ${failure}, das neue gilt schon: Die Seite sagt, dass es gespeichert ist`, async () => {
        await messagesAfterSaving(replaced, (messages) => {
          assert.match(messages, SAVED.de);
          assert.doesNotMatch(messages, NOT_SAVED);
        });
      });

      test(`${what}, ${failure}, das bisherige gilt weiter: Die Seite sagt, dass es nicht geklappt hat`, async () => {
        await messagesAfterSaving(before, (messages) => {
          assert.match(messages, NOT_SAVED);
          assert.doesNotMatch(messages, SAVED.de);
        });
      });
    }
  }
});

const RESTORED_FROM_CACHE = `dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))`;
const STAYS_ON_PAGE = Object.freeze({ status: 204 });
const STORAGE_LOCKED = `Object.defineProperty(window, "sessionStorage", { get() { throw new DOMException("gesperrt", "SecurityError"); } });`;
const CANCEL_NOW = /^Jetzt kündigen$/i;
const SIGN_IN_TO_CANCEL = /^Zum Kündigen anmelden$/i;
const RETRY = /erneut/i;
const MS_PER_MINUTE = 60_000;
const SIGN_IN_DEADLINE_MS = 15_000;
const SHORTLY_BEFORE_EXPIRY = 14;
const SHORTLY_AFTER_EXPIRY = 16;

async function atSignIn(tab) {
  await tab.until("Der Browser ist bei der Anmeldung", `location.pathname === "/auth/login"`);
  await tab.settle();
  const search = await tab.evaluate("location.search");
  assert.match(search, /^\?tarif=\w+$/, "Ohne Tarif führt die Anmeldung nicht zurück auf diese Seite");
  return `${PAGE}${search}`;
}

async function returnSignedOut({ tab, answerWith }) {
  await openField(tab);
  await redirectAtStripe(tab, "succeeded");
  answerWith({ subscription: ANONYMOUS });
  await pressWithKeyboard(tab, SAVE.de);
}

async function signInAfterReturn(visitor, answers) {
  await returnSignedOut(visitor);
  const pageAfterSignIn = await atSignIn(visitor.tab);
  assert.deepEqual(visitor.methodRequests, [], "Ohne Anmeldung geht schon ein Auftrag hinaus");
  visitor.answerWith(answers);
  return pageAfterSignIn;
}

const minutesPass = (tab, minutes) =>
  tab.cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: `{
      const RealDate = Date;
      const later = () => RealDate.now() + ${minutes * MS_PER_MINUTE};
      window.Date = class extends RealDate {
        constructor(...given) { super(...(given.length > 0 ? given : [later()])); }
        static now() { return later(); }
      };
    }`,
  });

async function nothingIsTakenOver({ tab, methodRequests }, page) {
  await tab.open(page);
  const seen = await shownManagement(tab);
  assert.ok(seen.text.includes(OLD_CARD), "Das bisherige Zahlungsmittel steht nicht da");
  assert.deepEqual(methodRequests, [], "Die Seite übernimmt das Zahlungsmittel, obwohl der Kunde es nicht mehr erwartet");
}

describe("/neu/app/bezahlen: Die Anmeldung läuft ab, während der Kunde sein Zahlungsmittel ändert", { skip: SKIP }, () => {
  for (const { what, before, order } of [
    { what: "Nichts ist offen", before: RUNNING_SUBSCRIPTION, order: ORDER },
    { what: "Eine Zahlung ist offen", before: UNPAID, order: ORDER_FOR_OPEN_PAYMENT },
  ]) {
    test(`${what}, der Kunde kommt abgemeldet vom Zahlungsdienst zurück: Nach der Anmeldung wird das neue Zahlungsmittel genau einmal übernommen, mit dem vorher genannten Betrag`, async () => {
      await visit({ subscription: before }, async (visitor) => {
        const { tab, methodRequests } = visitor;
        await tab.open(await signInAfterReturn(visitor, confirmingLeadsTo(WITH_NEW_CARD, { before })));
        assert.match((await newCardIsShown(tab)).messages.join(" "), SAVED.de);
        assert.deepEqual(methodRequests, [order]);
        await tab.reload();
        await newCardIsShown(tab);
        assert.deepEqual(methodRequests, [order], "Neu laden übernimmt das Zahlungsmittel ein zweites Mal");
      });
    });

    for (const [way, press] of [["ohne Umleitung", saveNewCard], ["nach der Rückkehr vom Zahlungsdienst", saveAndReturnFromStripe]]) {
      test(`${what}, erst das Übernehmen antwortet mit 401 (${way}): Nach der Anmeldung geht derselbe Auftrag genau einmal hinaus`, async () => {
        await visit(confirmingLeadsTo(ANONYMOUS, { before, answers: [ANONYMOUS] }), async ({ tab, methodRequests, answerWith }) => {
          await press(tab);
          const pageAfterSignIn = await atSignIn(tab);
          assert.deepEqual(methodRequests, [order]);
          answerWith(confirmingLeadsTo(WITH_NEW_CARD, { before }));
          await tab.open(pageAfterSignIn);
          await newCardIsShown(tab);
          assert.deepEqual(methodRequests, [order, order], "Das eben eingegebene Zahlungsmittel geht mit der Anmeldung verloren");
          await tab.reload();
          await newCardIsShown(tab);
          assert.deepEqual(methodRequests, [order, order], "Neu laden übernimmt das Zahlungsmittel ein weiteres Mal");
        });
      });
    }
  }

  for (const { what, before, announced, due, amounts } of BECOMES_DUE) {
    test(`${what}, während der Kunde sich neu anmeldet: Nichts wird abgebucht, erst der neue Klick`, async () => {
      const server = serverChargesOnlyAnnounced({ before, due });
      await visit({ subscription: before }, async (visitor) => {
        const { tab, methodRequests } = visitor;
        const pageAfterSignIn = await signInAfterReturn(visitor, server.answers);
        server.paymentBecomesDue();
        await tab.open(pageAfterSignIn);
        await tab.until("Die Seite sagt, dass das neue Zahlungsmittel nicht gespeichert ist", `${SHOWN}.messages.length > 0`);
        assert.deepEqual(methodRequests, [orderAnnouncing(announced)], "Der Auftrag nennt nicht den Betrag, den der Kunde vor der Umleitung gesehen hat");
        await newClickChargesTheShownAmounts(tab, { charged: server.charged, amounts, cents: due.cents });
      });
    });
  }

  test("Der Stand lädt nach der Anmeldung erst beim zweiten Versuch: „Erneut versuchen“ übernimmt das neue Zahlungsmittel genau einmal", async () => {
    await visit({}, async (visitor) => {
      const { tab, methodRequests, answerWith } = visitor;
      await tab.open(await signInAfterReturn(visitor, { subscription: json(HTTP.serverError, { error: "internal" }) }));
      await tab.until("„Erneut versuchen“ steht da", isUsable(RETRY));
      answerWith(confirmingLeadsTo(WITH_NEW_CARD));
      await pressWithKeyboard(tab, RETRY);
      await newCardIsShown(tab);
      assert.deepEqual(methodRequests, [ORDER]);
    });
  });

  test("Der Kunde meldet sich kurz vor Ablauf von 15 Minuten an: Das neue Zahlungsmittel wird übernommen", async () => {
    await visit({}, async (visitor) => {
      const { tab, methodRequests } = visitor;
      const pageAfterSignIn = await signInAfterReturn(visitor, confirmingLeadsTo(WITH_NEW_CARD));
      await minutesPass(tab, SHORTLY_BEFORE_EXPIRY);
      await tab.open(pageAfterSignIn);
      await newCardIsShown(tab);
      assert.deepEqual(methodRequests, [ORDER]);
    });
  });
});

describe("/neu/app/bezahlen: Nach abgelaufener Anmeldung übernimmt die Seite nichts, was der Kunde nicht mehr erwartet oder schon gespeichert ist", { skip: SKIP }, () => {
  test("Der Kunde meldet sich erst nach mehr als 15 Minuten an: Nichts wird übernommen", async () => {
    await visit({}, async (visitor) => {
      const pageAfterSignIn = await signInAfterReturn(visitor, confirmingLeadsTo(WITH_NEW_CARD));
      await minutesPass(visitor.tab, SHORTLY_AFTER_EXPIRY);
      await nothingIsTakenOver(visitor, pageAfterSignIn);
    });
  });

  test("Der Kunde bricht die Anmeldung ab und meldet sich später doch an: Nichts wird übernommen", async () => {
    await visit({}, async (visitor) => {
      const { tab, answerWith } = visitor;
      const page = await signInAfterReturn(visitor, { subscription: ANONYMOUS });
      await tab.open(page);
      await shownOrder(tab);
      answerWith(confirmingLeadsTo(WITH_NEW_CARD));
      await nothingIsTakenOver(visitor, page);
    });
  });

  test("Der Kunde bricht die Anmeldung mit „Zurück“ ab, und die Seite kommt aus dem Zwischenspeicher: Sie schickt ihn nicht wieder zur Anmeldung und übernimmt auch später nichts", async () => {
    await visit({ signIn: STAYS_ON_PAGE }, async (visitor) => {
      const { tab, answerWith } = visitor;
      const signInRequests = () => tab.requests.filter((url) => new URL(url).pathname === "/auth/login").length;
      await returnSignedOut(visitor);
      const end = Date.now() + SIGN_IN_DEADLINE_MS;
      while (signInRequests() === 0 && Date.now() < end) await tab.settle();
      assert.equal(signInRequests(), 1, "Die Seite führt nicht zur Anmeldung");
      await tab.evaluate(RESTORED_FROM_CACHE);
      await shownOrder(tab);
      assert.equal(signInRequests(), 1, "Die Seite schickt den Kunden wieder zur Anmeldung, die er gerade abgebrochen hat");
      answerWith(confirmingLeadsTo(WITH_NEW_CARD));
      await nothingIsTakenOver(visitor, PAGE);
    });
  });

  for (const { what, before, answers, orders: sent } of [
    { what: "Das Übernehmen hat geklappt, erst das Nachlesen antwortet mit 401", before: RUNNING_SUBSCRIPTION, answers: [DONE], orders: [ORDER] },
    { what: "Die Bank hat freigegeben, erst der wiederholte Auftrag antwortet mit 401", before: UNPAID, answers: [needsApproval(PAYMENT_SECRET), ANONYMOUS], orders: [ORDER_FOR_OPEN_PAYMENT, ORDER_FOR_OPEN_PAYMENT] },
  ]) {
    test(`${what}: Das Zahlungsmittel ist schon gespeichert, nach der Anmeldung geht kein weiterer Auftrag hinaus`, async () => {
      await visit(confirmingLeadsTo(ANONYMOUS, { before, answers }), async ({ tab, methodRequests, answerWith }) => {
        await saveNewCard(tab);
        if (answers.length > 1) {
          await bankAsksForApproval(tab);
          await finishApproval(tab, { approved: true });
        }
        const pageAfterSignIn = await atSignIn(tab);
        answerWith({ subscription: WITH_NEW_CARD });
        await tab.open(pageAfterSignIn);
        await newCardIsShown(tab);
        assert.deepEqual(methodRequests, sent);
      });
    });
  }

  test("Der Kunde wollte vorher kündigen: Nach der Anmeldung öffnet sich der Kündigungsbereich, und das neue Zahlungsmittel wird auch später nicht übernommen", async () => {
    await visit({ search: "#kuendigen", subscription: ANONYMOUS }, async (visitor) => {
      const { tab, methodRequests, answerWith } = visitor;
      await tab.until("Der Verweis zum Anmelden steht da", `Boolean(${visibleControl(SIGN_IN_TO_CANCEL)})`);
      await pressWithKeyboard(tab, SIGN_IN_TO_CANCEL);
      await atSignIn(tab);
      await tab.open(`${PAGE}${BACK_FROM_STRIPE}`);
      const pageAfterSignIn = await atSignIn(tab);
      answerWith(confirmingLeadsTo(WITH_NEW_CARD));
      await tab.open(pageAfterSignIn);
      await tab.until("Der Kündigungsbereich ist offen", isUsable(CANCEL_NOW));
      await tab.settle();
      assert.deepEqual(methodRequests, []);
      await nothingIsTakenOver(visitor, pageAfterSignIn);
    });
  });

  test("Der Browser sperrt den Speicher: Die Seite führt zur Anmeldung und zeigt danach das Abo, ohne etwas zu übernehmen", async () => {
    await visit({ beforeScripts: [STORAGE_LOCKED] }, async (visitor) => {
      await nothingIsTakenOver(visitor, await signInAfterReturn(visitor, confirmingLeadsTo(WITH_NEW_CARD)));
    });
  });
});

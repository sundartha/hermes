import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import {
  ACCOUNT_EXISTS,
  CLIENT_SECRET,
  COMPLAINT,
  CONSENT,
  CONSENT_AFTER_NEW_TERMS,
  EMAIL,
  HTTP,
  KASSE,
  NAME,
  NO_COMPLAINT,
  PHONE,
  READY_TO_PAY,
  RETURN_URL,
  RUNNING_SUBSCRIPTION,
  SHOWN,
  SKIP,
  STARTER,
  WITHOUT_SUBSCRIPTION,
  assertAmounts,
  assertMessageWithContact,
  assertNoOrder,
  buy,
  buyButton,
  checkoutReady,
  complaintAtField,
  confirmedPurchases,
  field,
  fill,
  json,
  paymentPage,
  pressWithKeyboard,
  sessionOf,
  shownManagement,
  shownMessage,
  shownOrder,
  visibleControl,
  wordsAtField,
} from "./bezahlseite.js";
import { NO_ANSWER, UNKNOWN_ADDRESS } from "./neue-seite-im-browser.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";
import { STRIPE_CONFIRMATION, STRIPE_JS, amount, declineAtStripe, endSessionAtStripe, failPaymentField, seenByStripe } from "./stripe-attrappe.js";

const STARTER_SEARCH = { search: "?tarif=starter" };
const COMPLETE = { name: NAME, email: EMAIL, consent: true };
const OTHER_EMAIL = "moritz@kunde.example";
const STEPS_IN_A_MINUTE = 6;
const STEP_MS = 10_000;
const MOST_ORDERS_WITHOUT_LOOP = 2;
const TWO_VISITS = 2;
const DECLINED = "Deine Karte wurde abgelehnt (Wortlaut von Stripe).";
const NEW_CONSENT = Object.freeze({ text: "Neuer Wortlaut der Zustimmung vom Server.", fassung: "fedcba9876543210" });
const SECOND_KASSE = "cs_test_zweite";
const CONSENT_CHANGED = "Der Zustimmungstext hat sich geändert. Bitte lies ihn und setz den Haken neu.";
const SESSION_EXPIRED = "Deine Sitzung war abgelaufen. Bitte gib dein Zahlungsmittel noch einmal ein.";

const CONSENT_OUTDATED = json(HTTP.conflict, { error: "consent_outdated", zustimmung: NEW_CONSENT });
const TERMS_CHANGED = json(HTTP.conflict, { error: "consent_outdated", zustimmung: CONSENT_AFTER_NEW_TERMS });
const CHECKOUT_EXPIRED = json(HTTP.conflict, { error: "checkout_expired" });
const ALREADY_PAID = json(HTTP.conflict, { error: "already_paid", rueckkehr: RETURN_URL });
const EMAIL_INVALID = json(HTTP.badRequest, { error: "email_invalid" });
const subscriptionExists = (zustand) => json(HTTP.conflict, { error: "subscription_exists", zustand });

const DISTURBANCES = [
  ["502", json(HTTP.badGateway, { error: "billing_unavailable" })],
  ["keine Antwort", NO_ANSWER],
];

const visit = paymentPage();

const inputs = (tab) => tab.evaluate(`({ name: ${field("name")}?.value, email: ${field("email")}?.value, consent: ${field("consent")}?.checked })`);

function assertNotPaid(tab) {
  assert.ok(!tab.requests.includes(STRIPE_CONFIRMATION), "Bei Stripe wird trotzdem bezahlt");
}

async function answered(tab, readyRequests, count = 1) {
  await tab.until("Der Kaufknopf ist nach der Antwort wieder frei", `${buyButton("de")}?.disabled === false`);
  await tab.settle();
  assert.equal(readyRequests.length, count, "Je Klick geht genau ein checkout-bereit an den Server");
}

async function messageLike(tab, what, pattern) {
  await tab.until(what, `${SHOWN}.messages.some((message) => ${pattern}.test(message))`);
  return tab.evaluate(SHOWN);
}

async function shownSubscription(tab) {
  const { title } = await shownManagement(tab);
  assert.match(title, /Starter/, "Der Tarif des laufenden Abos fehlt");
}

async function assertRetryIsOffered(tab) {
  await tab.until("Eine Meldung mit „Erneut versuchen“ steht da", `(({ messages, buttons }) => messages.length > 0 && buttons.some((label) => /erneut/i.test(label)))(${SHOWN})`);
  const seen = await tab.evaluate(SHOWN);
  assert.equal(seen.paymentFields, 0, "Das alte Zahlungsfeld steht noch da");
  assert.equal(await tab.evaluate(`Boolean(${buyButton("de")})`), false, "Ohne Zahlungsfeld steht der Kaufknopf da");
}

describe("/app/bezahlen: Zur E-Mail gibt es schon ein Konto", { skip: SKIP }, () => {
  test("Abgebucht wurde nichts, und „Anmelden und weiter“ behält den Tarif Starter", async () => {
    await visit({ ...STARTER_SEARCH, ready: ACCOUNT_EXISTS }, async ({ tab }) => {
      await shownOrder(tab);
      await fill(tab, COMPLETE);
      await buy(tab);
      const { text } = await messageLike(tab, "Die Meldung nennt das vorhandene Konto", /schon ein Konto/i);
      assert.match(text, /abgebucht wurde nichts/i);
      assertNotPaid(tab);

      await pressWithKeyboard(tab, /^Anmelden und weiter$/);
      await tab.until("Der Browser geht zur Anmeldung", `location.pathname === "/auth/login"`);
      assert.equal(await tab.evaluate("location.search"), "?tarif=starter");
      assertNotPaid(tab);
    });
  });

  test("Ändert der Käufer die E-Mail, verschwindet die Meldung, und er kauft mit der neuen", async () => {
    await visit({ ...STARTER_SEARCH, ready: ACCOUNT_EXISTS }, async ({ tab, answerWith }) => {
      await shownOrder(tab);
      await fill(tab, COMPLETE);
      await buy(tab);
      await messageLike(tab, "Die Meldung nennt das vorhandene Konto", /schon ein Konto/i);

      await fill(tab, { email: OTHER_EMAIL });
      await tab.until("Die Meldung und „Anmelden und weiter“ sind weg", `(({ messages, text }) => !messages.some((message) => /schon ein Konto/i.test(message)) && !/abgebucht wurde nichts|Anmelden und weiter/i.test(text))(${SHOWN})`);
      answerWith({ ready: READY_TO_PAY });
      await buy(tab);
      const [{ email, name }] = await confirmedPurchases(tab);
      assert.deepEqual({ email, name }, { email: OTHER_EMAIL, name: NAME });
    });
  });

  test("Englisch auf dem Handy (320 px): dieselbe Meldung auf Englisch, nichts ragt über den Rand", async () => {
    await visit({ ...STARTER_SEARCH, browserLanguage: "en-US", size: PHONE, ready: ACCOUNT_EXISTS }, async ({ tab }) => {
      await shownOrder(tab);
      await fill(tab, COMPLETE);
      await buy(tab, "en");
      const seen = await messageLike(tab, "Die englische Meldung nennt das vorhandene Konto", /already.*account|account.*already/i);
      assert.match(seen.text, /nothing (?:was|has been) charged/i);
      assert.equal(await tab.evaluate(`Boolean(${visibleControl(/^Sign in and continue$/)})`), true, "„Sign in and continue“ fehlt");
      assert.ok(seen.overflow <= 0, `waagrechter Überlauf von ${seen.overflow} px`);
      assertNotPaid(tab);
    });
  });
});

describe("/app/bezahlen: Nach dem Klick geht etwas schief, der Käufer kommt weiter", { skip: SKIP }, () => {
  test("Stripe lehnt die Karte ab: Die Meldung von Stripe steht da, alle Eingaben bleiben, ein zweiter Klick versucht es erneut", async () => {
    await visit(STARTER_SEARCH, async ({ tab }) => {
      await shownOrder(tab);
      await declineAtStripe(tab, DECLINED);
      await fill(tab, COMPLETE);
      await buy(tab);
      await tab.until("Die Meldung von Stripe steht da", `${SHOWN}.messages.some((message) => message.includes(${JSON.stringify(DECLINED)}))`);
      assert.deepEqual(await inputs(tab), COMPLETE);
      assert.equal((await tab.evaluate(SHOWN)).paymentFields, 1, "Das Zahlungsfeld ist weg");

      await declineAtStripe(tab, null);
      await buy(tab);
      await tab.until("Stripe bekommt den zweiten Versuch", "window.__stripeAttrappe.confirmations.length === 2");
      assert.ok(!(await tab.evaluate(SHOWN)).text.includes(DECLINED), "Die alte Ablehnung steht beim neuen Versuch noch da");
    });
  });

  test("Der Zustimmungstext ist veraltet: Der neue steht mit einer Meldung da, der Haken ist weg, und erst nach neuer Zustimmung wird bezahlt", async () => {
    await visit({ ...STARTER_SEARCH, ready: CONSENT_OUTDATED }, async ({ tab, readyRequests, answerWith }) => {
      await shownOrder(tab);
      await fill(tab, COMPLETE);
      await buy(tab);
      await tab.until("Am Haken steht der neue Text", `${wordsAtField("consent")}.includes(${JSON.stringify(NEW_CONSENT.text)})`);
      await answered(tab, readyRequests);
      const seen = await tab.evaluate(SHOWN);
      assert.ok(!seen.text.includes(CONSENT.text), "Der alte Zustimmungstext steht noch da");
      assert.ok(seen.messages.length > 0, "Keine Meldung erklärt, warum noch nicht bezahlt ist");
      assert.deepEqual(await inputs(tab), { ...COMPLETE, consent: false });

      answerWith({ ready: READY_TO_PAY });
      await buy(tab);
      await tab.settle();
      assertNotPaid(tab);
      assert.equal(readyRequests.length, 1, "Ohne neuen Haken geht nichts an den Server");

      await fill(tab, { consent: true });
      await buy(tab);
      assert.equal((await confirmedPurchases(tab)).length, 1);
      assert.deepEqual(readyRequests.map(({ body }) => body.zustimmung.fassung), [CONSENT.fassung, NEW_CONSENT.fassung]);
    });
  });

  test("Nur die AGB haben sich geändert, der Text am Haken ist gleich geblieben: Nichts wird bezahlt, der Haken ist weg, eine Meldung bittet um einen neuen, und damit klappt der Kauf", async () => {
    await visit({ ...STARTER_SEARCH, ready: TERMS_CHANGED }, async ({ tab, readyRequests, answerWith }) => {
      await shownOrder(tab);
      await fill(tab, COMPLETE);
      await buy(tab);
      await answered(tab, readyRequests);
      assert.deepEqual((await tab.evaluate(SHOWN)).messages, [CONSENT_CHANGED]);
      assert.deepEqual(await inputs(tab), { ...COMPLETE, consent: false });
      assertNotPaid(tab);

      answerWith({ ready: READY_TO_PAY });
      await fill(tab, { consent: true });
      await buy(tab);
      assert.equal((await confirmedPurchases(tab)).length, 1);
      assert.deepEqual(readyRequests.map(({ body }) => body.zustimmung.fassung), [CONSENT.fassung, CONSENT_AFTER_NEW_TERMS.fassung]);
    });
  });

  test("Der Server hält die E-Mail für ungültig: Fokus und Hinweis stehen am E-Mail-Feld, nach der Berichtigung klappt der Kauf", async () => {
    await visit({ ...STARTER_SEARCH, ready: EMAIL_INVALID }, async ({ tab, readyRequests, answerWith }) => {
      await shownOrder(tab);
      await fill(tab, COMPLETE);
      const before = await tab.evaluate(wordsAtField("email"));
      await buy(tab);
      await tab.until("Am E-Mail-Feld steht ein Hinweis", `${wordsAtField("email")}.length > ${before.length}`);
      await answered(tab, readyRequests);
      assert.equal(await tab.evaluate(`document.activeElement === ${field("email")}`), true, "Das E-Mail-Feld hat nicht den Fokus");
      assertNotPaid(tab);

      answerWith({ ready: READY_TO_PAY });
      await fill(tab, { email: OTHER_EMAIL });
      await buy(tab);
      const [{ email }] = await confirmedPurchases(tab);
      assert.equal(email, OTHER_EMAIL);
    });
  });

  test("Der Server hält die E-Mail für ungültig: Trägt der Kunde eine andere gültige Adresse ein, verschwindet die Meldung schon vor dem nächsten Klick", async () => {
    await visit({ ...STARTER_SEARCH, ready: EMAIL_INVALID }, async ({ tab, readyRequests }) => {
      await shownOrder(tab);
      await fill(tab, COMPLETE);
      await buy(tab);
      await answered(tab, readyRequests);
      assert.deepEqual(await complaintAtField(tab, "email"), COMPLAINT.email, "Nach der Ablehnung des Servers fehlt die Meldung");

      await fill(tab, { email: OTHER_EMAIL });
      assert.deepEqual(await complaintAtField(tab, "email"), NO_COMPLAINT);
    });
  });
});

describe("/app/bezahlen: Die Sitzung ist beim Klick abgelaufen", { skip: SKIP }, () => {
  test("Die Sitzung ist abgelaufen, auch Stripe nimmt für sie nichts mehr an: Mit neuer Sitzung, neuen Beträgen und neuem Zahlungsfeld geht es weiter, Name, E-Mail und Haken bleiben", async () => {
    const newAmounts = { month: amount("5,15 €"), setup: amount("2,24 €"), today: amount("7,39 €") };
    const ready = ({ kasse }) => (kasse === SECOND_KASSE ? READY_TO_PAY : CHECKOUT_EXPIRED);
    await visit({ ...STARTER_SEARCH, ready }, async ({ tab, orders, readyRequests, answerWith }) => {
      await shownOrder(tab);
      await fill(tab, COMPLETE);
      answerWith({ checkout: checkoutReady(null, { kasse: SECOND_KASSE }), session: sessionOf(newAmounts) });
      await endSessionAtStripe(tab);
      await buy(tab);
      await tab.until("Die Seite legt ein zweites Zahlungsfeld an", "window.__stripeAttrappe.paymentElements.length === 2");
      const seen = await messageLike(tab, "Die Seite bittet, das Zahlungsmittel noch einmal einzugeben", /(?:karte|zahlungsmittel|zahlungsdaten).*(?:erneut|noch einmal|neu)|(?:erneut|noch einmal|neu).*(?:karte|zahlungsmittel|zahlungsdaten)/i);
      assert.equal(seen.paymentFields, 1, "Es steht genau ein Zahlungsfeld da");
      assertAmounts(seen, newAmounts);
      assert.deepEqual(await inputs(tab), COMPLETE);
      assertNotPaid(tab);
      assert.deepEqual(orders.map(({ body }) => body.plan), ["starter", "starter"]);

      await buy(tab);
      const [{ total }] = await confirmedPurchases(tab);
      assert.equal(total, newAmounts.today.amount);
      assert.deepEqual(readyRequests.map(({ body }) => body.kasse), [KASSE, SECOND_KASSE]);
      const { clientSecrets, confirmedSecrets } = await seenByStripe(tab);
      const secondSecret = `${SECOND_KASSE}_secret_attrappe`;
      assert.deepEqual({ clientSecrets, confirmedSecrets }, { clientSecrets: [CLIENT_SECRET, secondSecret], confirmedSecrets: [secondSecret] });
    });
  });

  test("Die Sitzung ist abgelaufen, und inzwischen haben sich die AGB geändert: An der neuen Sitzung ist der Haken weg, obwohl der Text daneben gleich ist, und bezahlt wird nichts", async () => {
    await visit({ ...STARTER_SEARCH, ready: CHECKOUT_EXPIRED }, async ({ tab, answerWith }) => {
      await shownOrder(tab);
      await fill(tab, COMPLETE);
      answerWith({ checkout: checkoutReady(null, { kasse: SECOND_KASSE, zustimmung: CONSENT_AFTER_NEW_TERMS }) });
      await buy(tab);
      await tab.until("Die Seite meldet die abgelaufene Sitzung", `${SHOWN}.messages.includes(${JSON.stringify(SESSION_EXPIRED)})`);
      assert.deepEqual(await inputs(tab), { ...COMPLETE, consent: false });
      assertNotPaid(tab);
    });
  });

  test("Die Sitzung ist abgelaufen, und die neue kommt nicht, weil der Server nicht antwortet: „Erneut versuchen“ führt zum Kauf, Name, E-Mail und Haken bleiben", async () => {
    await visit({ ...STARTER_SEARCH, ready: CHECKOUT_EXPIRED }, async ({ tab, answerWith }) => {
      await shownOrder(tab);
      await fill(tab, COMPLETE);
      answerWith({ checkout: NO_ANSWER });
      await buy(tab);
      await assertRetryIsOffered(tab);
      assertMessageWithContact(await tab.evaluate(SHOWN));
      assertNotPaid(tab);

      answerWith({ checkout: checkoutReady(null, { kasse: SECOND_KASSE }), ready: READY_TO_PAY });
      await pressWithKeyboard(tab, /erneut/i);
      await shownOrder(tab);
      assert.deepEqual(await inputs(tab), COMPLETE);
      await buy(tab);
      assert.equal((await confirmedPurchases(tab)).length, 1);
      assert.deepEqual((await seenByStripe(tab)).confirmedSecrets, [`${SECOND_KASSE}_secret_attrappe`]);
    });
  });
});

describe("/app/bezahlen: Der Server ist beim Klick gestört", { skip: SKIP }, () => {
  for (const [what, ready] of DISTURBANCES) {
    test(`Der Server ist gestört (${what}): Meldung, keine Zahlung, die Eingaben bleiben, und der nächste Klick bezahlt`, async () => {
      await visit({ ...STARTER_SEARCH, ready }, async ({ tab, readyRequests, answerWith }) => {
        await shownOrder(tab);
        await fill(tab, COMPLETE);
        await buy(tab);
        await tab.until("Eine Meldung steht da", `${SHOWN}.messages.length > 0`);
        await answered(tab, readyRequests);
        assertNotPaid(tab);
        assert.deepEqual(await inputs(tab), COMPLETE);

        answerWith({ ready: READY_TO_PAY });
        await buy(tab);
        assert.equal((await confirmedPurchases(tab)).length, 1);
      });
    });
  }
});

describe("/app/bezahlen: Ein Kauf endet, und die Seite bleibt offen", { skip: SKIP }, () => {
  test("Die Verbindung zu Stripe bricht beim Bezahlen ab: Eine Meldung bittet um einen neuen Versuch, die Eingaben bleiben, und der nächste Klick bezahlt", async () => {
    await visit({ ...STARTER_SEARCH, confirmationReply: NO_ANSWER }, async ({ tab, readyRequests, answerWith }) => {
      await shownOrder(tab);
      await fill(tab, COMPLETE);
      await buy(tab);
      await messageLike(tab, "Die Meldung bittet um einen neuen Versuch", /nicht geklappt.*noch einmal/i);
      await answered(tab, readyRequests);
      assert.deepEqual(await inputs(tab), COMPLETE);

      answerWith({ confirmationReply: null });
      await buy(tab);
      await tab.until("Stripe bekommt den zweiten Versuch", "window.__stripeAttrappe.confirmations.length === 2");
      await tab.settle();
      assert.deepEqual((await tab.evaluate(SHOWN)).messages, [], "Die alte Meldung steht beim neuen Versuch noch da");
    });
  });

  test("Scheitert ein Kauf erst, wenn auf der neu geladenen Kasse schon der nächste läuft, bleibt der Kaufknopf gesperrt, und niemand zahlt doppelt", async () => {
    const firstPurchase = Promise.withResolvers();
    const secondPurchase = Promise.withResolvers();
    const ready = ({ kasse }) => (kasse === KASSE ? firstPurchase.promise : secondPurchase.promise);
    await visit({ ...STARTER_SEARCH, ready }, async ({ tab, readyRequests, answerWith }) => {
      await shownOrder(tab);
      await fill(tab, COMPLETE);
      await buy(tab);
      await failPaymentField(tab);
      await assertRetryIsOffered(tab);
      answerWith({ checkout: checkoutReady(null, { kasse: SECOND_KASSE }) });
      await pressWithKeyboard(tab, /erneut/i);
      await shownOrder(tab);
      assert.deepEqual(await inputs(tab), COMPLETE);
      await buy(tab);

      firstPurchase.resolve(json(HTTP.unavailable, {}));
      await tab.until("Der erste Kauf ist gescheitert", `window.__stripeAttrappe.serverUpdates.includes("error")`);
      await tab.settle();
      assert.deepEqual((await tab.evaluate(SHOWN)).messages, [], "Das Scheitern des alten Kaufs steht am neuen");
      await buy(tab);
      secondPurchase.resolve(READY_TO_PAY);
      await confirmedPurchases(tab);
      assert.deepEqual((await seenByStripe(tab)).confirmedSecrets, [`${SECOND_KASSE}_secret_attrappe`]);
      assert.deepEqual(readyRequests.map(({ body }) => body.kasse), [KASSE, SECOND_KASSE], "Der gesperrte Kaufknopf startet einen dritten Kauf");
    });
  });

  test("Nach einer gescheiterten Zahlung verschwindet deren Meldung beim nächsten Klick, auch wenn noch Angaben fehlen", async () => {
    await visit({ search: "?tarif=starter&sub=failed" }, async ({ tab }) => {
      await shownOrder(tab);
      await messageLike(tab, "Die Meldung zur gescheiterten Zahlung steht da", /zahlung.*nicht geklappt/i);
      await buy(tab);
      await tab.until("Das Feld name hat den Fokus", `document.activeElement === ${field("name")}`);
      assert.doesNotMatch((await tab.evaluate(SHOWN)).text, /zahlung.*nicht geklappt/i);
    });
  });
});

describe("/app/bezahlen: Schon bezahlt oder schon ein Abo", { skip: SKIP }, () => {
  test("Schon bezahlt, beim Öffnen gemeldet: Der Browser geht zur Rückkehr-Adresse, ohne Zahlungsfeld", async () => {
    await visit({ ...STARTER_SEARCH, checkout: ALREADY_PAID }, async ({ tab }) => {
      await tab.until("Der Browser ist auf der Rückkehr-Adresse vom Server", `location.href === ${JSON.stringify(RETURN_URL)}`);
      assert.ok(!tab.requests.includes(STRIPE_JS), "Für einen bezahlten Kauf wird ein Zahlungsfeld geladen");
    });
  });

  test("Schon bezahlt, am Kaufknopf gemeldet: Der Browser geht zur Rückkehr-Adresse, ohne neue Zahlung", async () => {
    await visit({ ...STARTER_SEARCH, ready: ALREADY_PAID }, async ({ tab }) => {
      await shownOrder(tab);
      await fill(tab, COMPLETE);
      await buy(tab);
      await tab.until("Der Browser ist auf der Rückkehr-Adresse vom Server", `location.href === ${JSON.stringify(RETURN_URL)}`);
      assertNotPaid(tab);
    });
  });

  test("Das Abo entsteht, während die Bestellung offen ist: Nach dem Klick steht das Abo da, kein Kaufformular", async () => {
    await visit({ ...STARTER_SEARCH, subscription: WITHOUT_SUBSCRIPTION, checkout: checkoutReady(EMAIL), ready: subscriptionExists("aktiv") }, async ({ tab, answerWith }) => {
      await shownOrder(tab);
      await fill(tab, { consent: true });
      answerWith({ subscription: RUNNING_SUBSCRIPTION });
      await buy(tab);
      await shownSubscription(tab);
      assertNotPaid(tab);
    });
  });

  test("Das Abo entsteht, während die Seite öffnet: Statt der Bestellung steht das Abo da", async () => {
    let asked = 0;
    const subscription = () => {
      asked += 1;
      return asked === 1 ? WITHOUT_SUBSCRIPTION : RUNNING_SUBSCRIPTION;
    };
    await visit({ ...STARTER_SEARCH, subscription, checkout: subscriptionExists("aktiv") }, async ({ tab }) => {
      await shownSubscription(tab);
    });
  });

  test("Der Kauf meldet ein Abo, die Abfrage des Stands kennt es noch nicht: Meldung statt Kaufformular, und die Seite fragt nicht endlos nach", { timeout: ZEITGRENZE_MS }, async () => {
    await visit({ ...STARTER_SEARCH, testuhr: true, subscription: WITHOUT_SUBSCRIPTION, checkout: subscriptionExists(null) }, async ({ tab, orders }) => {
      await shownMessage(tab);
      for (let step = 0; step < STEPS_IN_A_MINUTE; step += 1) await uhrVorstellen(tab, STEP_MS);
      assertNoOrder(await shownMessage(tab));
      assert.ok(orders.length <= MOST_ORDERS_WITHOUT_LOOP, `Die Seite bestellt ${orders.length} Sitzungen`);
    });
  });
});

describe("/app/bezahlen: Stripe lädt nicht", { skip: SKIP }, () => {
  async function retryAndBuy(tab) {
    await pressWithKeyboard(tab, /erneut/i);
    assertAmounts(await shownOrder(tab), STARTER);
    await fill(tab, { name: NAME, email: EMAIL });
    assert.equal((await inputs(tab)).consent, false, "Der Haken sitzt, obwohl der Käufer noch nichts bestätigt hat");
    await fill(tab, { consent: true });
    await buy(tab);
    assert.equal((await confirmedPurchases(tab)).length, 1);
  }

  test("Stripe.js lädt nicht: Meldung mit „Erneut versuchen“ ohne Kaufknopf, danach klappt der Kauf", async () => {
    await visit({ ...STARTER_SEARCH, stripeJs: NO_ANSWER }, async ({ tab, answerWith }) => {
      await assertRetryIsOffered(tab);
      answerWith({ stripeJs: null });
      await retryAndBuy(tab);
    });
  });

  test("Das Zahlungsfeld lädt nicht: Meldung mit „Erneut versuchen“ ohne Kaufknopf, danach klappt der Kauf", async () => {
    await visit(STARTER_SEARCH, async ({ tab }) => {
      await shownOrder(tab);
      await failPaymentField(tab);
      await assertRetryIsOffered(tab);
      await retryAndBuy(tab);
    });
  });
});

describe("/app/bezahlen: Rückkehr nach einem Zahlungsversuch", { skip: SKIP }, () => {
  test("?sub=failed: Die Zahlung hat nicht geklappt, und das Formular ist da", async () => {
    await visit({ search: "?tarif=starter&sub=failed" }, async ({ tab }) => {
      await shownOrder(tab);
      await messageLike(tab, "Die Meldung zur gescheiterten Zahlung steht da", /zahlung.*nicht geklappt/i);
      await fill(tab, COMPLETE);
      await buy(tab);
      assert.equal((await confirmedPurchases(tab)).length, 1);
    });
  });

  test("?sub=account_exists: Hinweis auf das vorhandene Konto mit Anmelden und Kontakt, aber nie eine zweite Bestellung", async () => {
    await visit({ search: "?tarif=starter&sub=account_exists" }, async ({ tab, orders }) => {
      const seen = await messageLike(tab, "Die Meldung nennt das vorhandene Konto", /schon ein Konto/i);
      assertMessageWithContact(seen);
      assertNoOrder(seen);
      assert.doesNotMatch(seen.text, /abgebucht wurde nichts/i, "Die Zahlung ist hier schon erfolgt");
      const signIn = seen.links.map(({ href }) => new URL(href)).find(({ pathname }) => pathname === "/auth/login");
      assert.ok(signIn, "Der Verweis zur Anmeldung fehlt");
      assert.equal(signIn.searchParams.get("tarif"), null, "Mit Tarif führt die Anmeldung wieder zum Kauf");
      assert.deepEqual(orders, [], "Es wird trotzdem eine Stripe-Sitzung bestellt");
    });
  });

  test("?sub=account_exists auf Englisch auf dem Handy (320 px): englische Meldung, nichts ragt über den Rand", async () => {
    await visit({ search: "?tarif=starter&sub=account_exists", browserLanguage: "en-US", size: PHONE }, async ({ tab }) => {
      const seen = await messageLike(tab, "Die englische Meldung steht da", /already.*account|account.*already/i);
      assertNoOrder(seen);
      assert.ok(seen.overflow <= 0, `waagrechter Überlauf von ${seen.overflow} px`);
    });
  });
});

describe("/app/bezahlen: Browser, die sich anders verhalten", { skip: SKIP }, () => {
  test("Nach „Zurück“ ist der Haken nicht gesetzt, weil der Käufer dem neu geladenen Text noch nicht zugestimmt hat", async () => {
    await visit(STARTER_SEARCH, async ({ tab, orders, answerWith }) => {
      await shownOrder(tab);
      await fill(tab, COMPLETE);
      answerWith({ checkout: checkoutReady(null, { zustimmung: NEW_CONSENT }) });
      await tab.open(UNKNOWN_ADDRESS);
      const before = tab.loads();
      await tab.back("/app/bezahlen");
      await shownOrder(tab);
      assert.ok(tab.loads() > before, "Der Browser hat die Seite nicht neu geladen, der Test misst nichts");
      assert.equal(orders.length, TWO_VISITS, "Die Seite hat den Text nicht neu geholt, der Test misst nichts");
      const words = await tab.evaluate(wordsAtField("consent"));
      assert.ok(words.includes(NEW_CONSENT.text), `Der neue Text fehlt (gesehen: „${words}“)`);
      assert.equal((await inputs(tab)).consent, false, "Der Haken steht schon an einem Text, den der Käufer nicht bestätigt hat");
    });
  });

  test("Ein Browser ohne Element.checkVisibility (etwa älteres Safari) kann kaufen", async () => {
    await visit(STARTER_SEARCH, async ({ tab }) => {
      await shownOrder(tab);
      await fill(tab, COMPLETE);
      await tab.evaluate(`(() => {
        const button = ${buyButton("de")};
        const { checkVisibility } = Element.prototype;
        delete Element.prototype.checkVisibility;
        button.click();
        Element.prototype.checkVisibility = checkVisibility;
      })()`);
      assert.equal((await confirmedPurchases(tab)).length, 1);
    });
  });
});

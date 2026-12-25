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
  PLANS,
  PLAN_PRICES,
  PRO_UNTIL_STARTER,
  PUBLISHABLE_KEY,
  RUNNING_SUBSCRIPTION,
  SHOWN,
  SKIP,
  UPGRADE_PREVIEW,
  assertMessageWithContact,
  assertNoOrder,
  json,
  paymentPage,
  pressWithKeyboard,
  runningSubscription,
  shownManagement,
  upgradePreview,
  visibleControl,
} from "./bezahlseite.js";
import { NO_ANSWER } from "./neue-seite-im-browser.js";
import { STRIPE_JS, bankAsksForApproval, finishApproval, seenByStripe } from "./stripe-attrappe.js";

const BROWSER_LANGUAGE = Object.freeze({ de: "de-DE", en: "en-US" });
const SUBSCRIPTION_PATH = "/api/self-service/billing/subscription";
const FIRST_DATE = 1_799_000_123;
const SECOND_DATE = 1_799_000_987;
const FIRST_CENTS = 355;
const SECOND_CENTS = 348;
const FIRST_PREVIEW = upgradePreview(FIRST_CENTS, FIRST_DATE);
const SECOND_PREVIEW = upgradePreview(SECOND_CENTS, SECOND_DATE);
const FIRST_AMOUNT = Object.freeze({ de: "3,55 €", en: "€3.55" });
const PRO_PRICE = Object.freeze({ de: "10,31 €", en: "€10.31" });
const PAYMENT_SECRET = "pi_attrappe_secret_attrappe";

const SWITCH = Object.freeze({ de: /^Jetzt für\s3,55\s€\szu Pro wechseln$/i, en: /^Switch to Pro now for\s€3\.55$/i });
const SWITCH_AT_NEW_AMOUNT = /^Jetzt für\s3,48\s€\szu Pro wechseln$/i;
const ANY_SWITCH = /zu Pro wechseln|switch to Pro/i;
const LIFTS_CANCELLATION = Object.freeze({
  de: /heb\w*.{0,60}Kündigung.{0,30}\bauf\b|Kündigung.{0,60}(?:aufgehoben|zurückgenommen|entfällt)/i,
  en: /(?:undo|lift|withdraw|remove|reverse|cancel)\w*.{0,30}cancellation|cancellation.{0,60}(?:undone|lifted|withdrawn|removed|reversed|no longer)/i,
});
const PAYMENT_FAILED = Object.freeze({ de: /Zahlung hat nicht geklappt/i, en: /payment (?:did not|didn[’']t) (?:go through|work)/i });
const STARTER_STAYS = Object.freeze({ de: /Starter bleibt|bleibst (?:du )?(?:bei|auf) (?:Hermes )?Starter/i, en: /(?:stay|remain)\w* on (?:Hermes )?Starter|Starter (?:stays|remains|continues)/i });
const SAYS_CANCELLED = Object.freeze({ de: /gekündigt/i, en: /cancell?ed/i });
const PAYMENT_RUNNING = Object.freeze({ de: /Zahlung läuft noch/i, en: /payment is still/i });
const OTHER_METHOD = /ander\w* Zahlungsmittel/i;
const ENDS = /Endet am/i;
const OPEN_CANCEL = /^Verträge hier kündigen$/i;
const CANCEL_NOW = /^Jetzt kündigen$/i;

const PRO_FELDER = Object.freeze({ planSlug: "business", priceCents: 1031, nextCharge: { amountCents: 1227, currency: "eur", at: 1_800_000_000 } });
const PRO_RUNNING = runningSubscription(PRO_FELDER);
const PRO_CANCELLED = runningSubscription({ ...PRO_FELDER, ...CANCELLED });
const STARTER_CANCELLED = runningSubscription(CANCELLED);
const UNAVAILABLE = json(HTTP.badGateway, { error: "billing_unavailable" });
const SERVER_ERROR = json(HTTP.serverError, { error: "internal" });
const PAYMENT_REFUSED = json(HTTP.paymentRequired, { error: "payment_failed" });
const PROCESSING = json(HTTP.ok, { status: "processing" });
const NEEDS_APPROVAL = json(HTTP.ok, { status: "requires_action", clientSecret: PAYMENT_SECRET });
const conflict = (error) => json(HTTP.conflict, { error });

const LONGEST_TIMER_MS = 20;
const SHORT_WAITS = `(() => {
  for (const name of ["setTimeout", "setInterval"]) {
    const original = window[name].bind(window);
    window[name] = (run, ms = 0, ...rest) => original(run, Math.min(ms, ${LONGEST_TIMER_MS}), ...rest);
  }
})()`;
const QUIET_MS = 1000;
const LONGEST_WATCH_MS = 15_000;
const ASKED_SEVERAL_TIMES = 2;

const visitPaymentSite = paymentPage("bezahlen-wechsel-");
const visit = ({ lang = "de", ...given }, check) =>
  visitPaymentSite(
    { subscription: RUNNING_SUBSCRIPTION, state: json(HTTP.forbidden, { error: "tenant_not_active" }), plans: PLAN_PRICES, preview: FIRST_PREVIEW, browserLanguage: BROWSER_LANGUAGE[lang], ...given },
    check,
  );

function orderLeadsTo(after, { before = RUNNING_SUBSCRIPTION, answer = DONE, newPreview = FIRST_PREVIEW } = {}) {
  let ordered = false;
  return {
    subscription: () => (ordered ? after : before),
    preview: () => (ordered ? newPreview : FIRST_PREVIEW),
    upgrade() {
      ordered = true;
      return answer;
    },
  };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const timesAsked = (tab, path) => tab.requests.filter((url) => new URL(url).pathname === path).length;
const isThere = (pattern) => `Boolean(${visibleControl(pattern)})`;
const messageMatches = (...patterns) => `${SHOWN}.messages.some((message) => ${patterns.map((pattern) => `${pattern}.test(message)`).join(" && ")})`;
const showsPlan = (name) => `/\\b${name}\\b/.test(${SHOWN}.title)`;

async function serverWasAsked(tab, path) {
  const end = Date.now() + LONGEST_WATCH_MS;
  while (timesAsked(tab, path) === 0) {
    assert.ok(Date.now() < end, `Die Seite fragt nicht nach ${path}`);
    await pause(LONGEST_TIMER_MS);
  }
  await tab.settle();
}

async function look(tab, what, condition) {
  await tab.until(what, condition);
  return shownManagement(tab);
}

const offerShown = (tab, pattern = SWITCH.de) => look(tab, `Der Knopf ${pattern} steht da`, `${visibleControl(pattern)}?.disabled === false`);

const offerText = (tab, pattern) =>
  tab.evaluate(`((button) => {
    const area = button.closest("section, form, [role=region]");
    const words = [...(area?.querySelectorAll("button") ?? [])].reduce((text, { innerText }) => text.replace(innerText, ""), area?.innerText ?? "");
    return words.replace(/\\s+/g, " ").trim();
  })(${visibleControl(pattern)})`);

async function order(tab, pattern = SWITCH.de) {
  await offerShown(tab, pattern);
  await pressWithKeyboard(tab, pattern);
}

const datesOf = (requests) => requests.map(({ body }) => body.prorationDate);
const bodiesOf = (requests) => requests.map(({ body }) => body);
const orderAt = (prorationDate, liftsCancellation) => ({ prorationDate, liftsCancellation });

async function shownPro(tab, lang = "de") {
  const seen = await look(tab, "Das Abo ist jetzt Pro", showsPlan("Pro"));
  assert.ok(seen.text.includes(PRO_PRICE[lang]), `Der Monatspreis von Pro fehlt (gesehen: ${seen.text})`);
  assertNoSwitch(seen);
  assertNoFailure(seen);
  assert.doesNotMatch(seen.text, PAYMENT_RUNNING[lang]);
  return seen;
}

function assertNoSwitch(seen) {
  assert.deepEqual(seen.choices.filter((label) => ANY_SWITCH.test(label)), [], "Die Seite bietet den Wechsel zu Pro an");
}

function assertNoFailure(seen) {
  for (const pattern of [...Object.values(PAYMENT_FAILED), ...Object.values(STARTER_STAYS)]) assert.doesNotMatch(seen.text, pattern, "Die Seite sagt, der Wechsel sei gescheitert, obwohl er es nicht ist oder niemand es weiß");
}

describe("/neu/app/bezahlen: Ein Starter-Kunde sieht das Angebot für Pro", { skip: SKIP }, () => {
  for (const { lang, size } of [{ lang: "de" }, { lang: "en", size: PHONE }]) {
    test(`${lang}, nur mit der Tastatur: Text und Knopf nennen den Betrag für heute, dazu steht der Monatspreis von Pro da. Der Klick bestellt genau diesen Betrag, danach läuft Pro`, async () => {
      await visit({ lang, size, ...orderLeadsTo(PRO_RUNNING) }, async ({ tab, upgradeRequests, orders }) => {
        const seen = await offerShown(tab, SWITCH[lang]);
        assert.ok(seen.overflow <= 0, `waagrechter Überlauf von ${seen.overflow} px`);
        const text = await offerText(tab, SWITCH[lang]);
        assert.ok(text.includes(FIRST_AMOUNT[lang]), `Der Text neben dem Knopf nennt den Betrag für heute nicht (gesehen: ${text})`);
        assert.ok(text.includes(PRO_PRICE[lang]), `Das Angebot nennt nicht den Monatspreis, den der Server für Pro angibt (gesehen: ${text})`);
        assert.doesNotMatch(text, LIFTS_CANCELLATION[lang], "Ohne Kündigung gibt es nichts aufzuheben");
        assert.deepEqual(upgradeRequests, [], "Schon das Ansehen bestellt Pro");

        await pressWithKeyboard(tab, SWITCH[lang]);
        await shownPro(tab, lang);
        assert.deepEqual(upgradeRequests, [{ method: "POST", body: { prorationDate: FIRST_DATE, liftsCancellation: false } }]);
        assert.deepEqual(orders, [], "Der Wechsel legt eine zweite Bestellung an");
        assert.ok(!tab.requests.includes(STRIPE_JS), "Stripe.js wird geladen, obwohl die Bank nichts verlangt");
      });
    });
  }

  test("Ein Doppelklick bestellt nur einmal", async () => {
    await visit(orderLeadsTo(PRO_RUNNING), async ({ tab, upgradeRequests }) => {
      await offerShown(tab);
      await tab.evaluate(`((button) => { button.click(); button.click(); })(${visibleControl(SWITCH.de)})`);
      await shownPro(tab);
      assert.equal(upgradeRequests.length, 1);
    });
  });

  for (const { what, path, ...given } of [
    { what: "Die Vorschau scheitert (502)", path: UPGRADE_PREVIEW, preview: UNAVAILABLE },
    { what: "Ein Wechsel ist nicht möglich (409)", path: UPGRADE_PREVIEW, preview: conflict("upgrade_not_possible") },
    { what: "Die Vorschau antwortet nicht", path: UPGRADE_PREVIEW, preview: NO_ANSWER },
    { what: "Der Monatspreis von Pro lädt nicht", path: PLANS, plans: SERVER_ERROR },
  ]) {
    test(`${what}: Es gibt keinen Knopf zum Wechseln, der Rest des Abos steht da`, async () => {
      await visit(given, async ({ tab }) => {
        await shownManagement(tab);
        await serverWasAsked(tab, path);
        const seen = await shownManagement(tab);
        assertNoSwitch(seen);
        assert.match(seen.title, /\bStarter\b/);
      });
    });
  }

  for (const [what, subscription] of [
    ["Ohne veröffentlichbaren Schlüssel, die Freigabe der Bank könnte sich nicht öffnen", runningSubscription({ publishableKey: null })],
    ["Pro läuft schon", PRO_RUNNING],
    ["Pro läuft, Starter ist vorgemerkt, die Vorschau nennt 0 €", runningSubscription(PRO_UNTIL_STARTER)],
    ["Eine Zahlung ist offen", runningSubscription(PAYMENT_OPEN)],
  ]) {
    test(`${what}: Die Seite bietet den Wechsel zu Pro nicht an`, async () => {
      await visit({ subscription, preview: upgradePreview(0, FIRST_DATE) }, async ({ tab }) => {
        await shownManagement(tab);
        assertNoSwitch(await shownManagement(tab));
      });
    });
  }

  for (const lang of ["de", "en"]) {
    test(`Gekündigter Starter (${lang}): Das Angebot sagt vorher, dass der Wechsel die Kündigung aufhebt, danach läuft Pro ohne Ende`, async () => {
      await visit({ lang, ...orderLeadsTo(PRO_RUNNING, { before: STARTER_CANCELLED }) }, async ({ tab, upgradeRequests }) => {
        await offerShown(tab, SWITCH[lang]);
        assert.match(await offerText(tab, SWITCH[lang]), LIFTS_CANCELLATION[lang]);
        await order(tab, SWITCH[lang]);
        const seen = await shownPro(tab, lang);
        assert.ok(seen.text.includes(PERIOD_END_DAY[lang]), "Die nächste Abbuchung fehlt");
        assert.deepEqual(bodiesOf(upgradeRequests), [orderAt(FIRST_DATE, true)], "Der Kunde hat den Hinweis gesehen, und der Server erfährt es nicht");
      });
    });
  }
});

function approvalNeeded({ before = RUNNING_SUBSCRIPTION, approvedState = PRO_RUNNING, repeated = DONE, final = PRO_RUNNING } = {}) {
  let current = before;
  let timesOrdered = 0;
  return {
    approve: () => {
      current = approvedState;
    },
    answers: {
      subscription: () => current,
      upgrade() {
        timesOrdered += 1;
        if (timesOrdered === 1) return NEEDS_APPROVAL;
        current = final;
        return repeated;
      },
    },
  };
}

describe("/neu/app/bezahlen: Die Bank verlangt für den Wechsel eine Freigabe", { skip: SKIP }, () => {
  test("Freigegeben: Erst danach geht derselbe Auftrag noch einmal hinaus, das hebt auch die Kündigung auf", async () => {
    const { answers, approve } = approvalNeeded({ before: STARTER_CANCELLED, approvedState: PRO_CANCELLED });
    await visit(answers, async ({ tab, upgradeRequests }) => {
      await order(tab);
      assert.deepEqual(await bankAsksForApproval(tab), [PAYMENT_SECRET]);
      assert.deepEqual((await seenByStripe(tab)).keys, [PUBLISHABLE_KEY]);
      await tab.settle();
      assertNoFailure(await tab.evaluate(SHOWN));
      assert.equal(await tab.evaluate(`${visibleControl(ANY_SWITCH)}?.disabled ?? true`), true, "Während der Freigabe lässt sich der Wechsel noch einmal bestellen");
      assert.deepEqual(datesOf(upgradeRequests), [FIRST_DATE], "Der Auftrag geht schon vor der Freigabe ein zweites Mal hinaus");

      approve();
      await finishApproval(tab, { approved: true });
      await tab.until("Die Kündigung ist aufgehoben", `${showsPlan("Pro")} && !${ENDS}.test(${SHOWN}.text)`);
      await shownPro(tab);
      assert.deepEqual(bodiesOf(upgradeRequests), [orderAt(FIRST_DATE, true), orderAt(FIRST_DATE, true)]);
      assert.equal((await seenByStripe(tab)).approvals.length, 1);
    });
  });

  test("Freigegeben, aber der zweite Auftrag scheitert (502): Pro ist bezahlt und steht da, nicht dass Starter bleibt", async () => {
    const { answers, approve } = approvalNeeded({ repeated: UNAVAILABLE });
    await visit(answers, async ({ tab, downgradeRequests, abortRequests }) => {
      await order(tab);
      await bankAsksForApproval(tab);
      approve();
      await finishApproval(tab, { approved: true });
      await shownPro(tab);
      assert.deepEqual([...downgradeRequests, ...abortRequests], []);
    });
  });

  for (const lang of ["de", "en"]) {
    test(`Nicht freigegeben (${lang}): Die Seite sagt, dass Starter bleibt, und bricht den Wechsel ab, damit ihn später kein neues Zahlungsmittel bezahlt`, async () => {
      await visit({ lang, ...approvalNeeded().answers, abortUpgrade: DONE }, async ({ tab, upgradeRequests, downgradeRequests, abortRequests }) => {
        await order(tab, SWITCH[lang]);
        await bankAsksForApproval(tab);
        await finishApproval(tab, { approved: false });
        const seen = await look(tab, "Eine Meldung sagt, dass Starter bleibt", messageMatches(STARTER_STAYS[lang]));
        assert.match(seen.title, /\bStarter\b/);
        assert.equal(upgradeRequests.length, 1, "Ein zweiter Auftrag wäre ein neuer Zahlungsversuch");
        assert.deepEqual(abortRequests.map(({ method }) => method), ["POST"], "Die offene Rechnung für Pro bleibt bei Stripe bezahlbar");
        assert.deepEqual(downgradeRequests, [], "Wird Pro in diesem Moment doch bezahlt, merkt dieser Auftrag ungefragt Starter vor");
      });
    });
  }

  test("Nicht freigegeben, und der Wechsel lässt sich nicht abbrechen (502): Die Seite verspricht nicht, dass Starter bleibt, sondern nennt den Kontakt", async () => {
    await visit({ ...approvalNeeded().answers, abortUpgrade: UNAVAILABLE }, async ({ tab, abortRequests }) => {
      await order(tab);
      await bankAsksForApproval(tab);
      await finishApproval(tab, { approved: false });
      const seen = await look(tab, "Eine Meldung mit Kontakt steht da", `${SHOWN}.messages.length > 0 && ${SHOWN}.links.some(({ href }) => href.startsWith("mailto:"))`);
      assertMessageWithContact(seen);
      assert.doesNotMatch(seen.text, STARTER_STAYS.de);
      assert.equal(abortRequests.length, 1);
    });
  });

  test("Nicht freigegeben, aber Pro wird bezahlt, während die Seite den Wechsel abbricht: Pro steht da, und Starter ist nicht vorgemerkt", async () => {
    const { answers, approve } = approvalNeeded();
    const paidMeanwhile = () => {
      approve();
      return conflict("already_on_plan");
    };
    await visit({ ...answers, abortUpgrade: paidMeanwhile }, async ({ tab, downgradeRequests, abortRequests }) => {
      await order(tab);
      await bankAsksForApproval(tab);
      await finishApproval(tab, { approved: false });
      await shownPro(tab);
      assert.equal(abortRequests.length, 1);
      assert.deepEqual(downgradeRequests, [], "Der Kunde hat Pro bezahlt, und die Seite bestellt Starter");
    });
  });

  test("Stripe meldet bei der Freigabe einen Fehler, aber Pro ist schon bezahlt: Pro steht da und wird nicht wieder zu Starter", async () => {
    const { answers, approve } = approvalNeeded();
    await visit({ ...answers, abortUpgrade: conflict("already_on_plan") }, async ({ tab, downgradeRequests }) => {
      await order(tab);
      await bankAsksForApproval(tab);
      approve();
      await finishApproval(tab, { approved: false });
      await shownPro(tab);
      assert.deepEqual(downgradeRequests, [], "Der Kunde hat Pro bezahlt, und die Seite bestellt Starter");
    });
  });

  test("Stripe.js lädt nicht: Die Freigabe kann sich nicht öffnen, also bleibt Starter und der Wechsel ist abgebrochen", async () => {
    await visit({ ...approvalNeeded().answers, abortUpgrade: DONE, stripeJs: NO_ANSWER }, async ({ tab, upgradeRequests, abortRequests }) => {
      await order(tab);
      await look(tab, "Eine Meldung sagt, dass Starter bleibt", messageMatches(STARTER_STAYS.de));
      assert.equal(upgradeRequests.length, 1);
      assert.equal(abortRequests.length, 1);
    });
  });
});

describe("/neu/app/bezahlen: Der Wechsel zu Pro klappt nicht", { skip: SKIP }, () => {
  test("Die Vorschau ist abgelaufen (409): Der neue Betrag steht mit einer Meldung da, bestellt wird erst mit einem neuen Klick", async () => {
    await visit(orderLeadsTo(RUNNING_SUBSCRIPTION, { answer: conflict("preview_expired"), newPreview: SECOND_PREVIEW }), async ({ tab, upgradeRequests, answerWith }) => {
      await order(tab);
      const seen = await offerShown(tab, SWITCH_AT_NEW_AMOUNT);
      assert.ok(seen.messages.length > 0, "Keine Meldung sagt, dass sich der Betrag geändert hat");
      assert.ok(!seen.text.includes(FIRST_AMOUNT.de), "Der alte Betrag steht noch da");
      assertNoFailure(seen);
      assert.deepEqual(datesOf(upgradeRequests), [FIRST_DATE], "Den neuen Betrag hat der Kunde noch nicht bestätigt");

      answerWith(orderLeadsTo(PRO_RUNNING));
      await pressWithKeyboard(tab, SWITCH_AT_NEW_AMOUNT);
      await shownPro(tab);
      assert.deepEqual(datesOf(upgradeRequests), [FIRST_DATE, SECOND_DATE]);
    });
  });

  test("Die Zahlung scheitert (402): „Die Zahlung hat nicht geklappt, Starter bleibt“, und ein neuer Versuch mit neuer Vorschau klappt", async () => {
    await visit(orderLeadsTo(RUNNING_SUBSCRIPTION, { answer: PAYMENT_REFUSED, newPreview: SECOND_PREVIEW }), async ({ tab, upgradeRequests, answerWith }) => {
      await order(tab);
      const seen = await look(tab, "Eine Meldung sagt, dass die Zahlung nicht geklappt hat und Starter bleibt", messageMatches(PAYMENT_FAILED.de, STARTER_STAYS.de));
      assert.match(seen.title, /\bStarter\b/);

      await offerShown(tab, SWITCH_AT_NEW_AMOUNT);
      answerWith(orderLeadsTo(PRO_RUNNING));
      await pressWithKeyboard(tab, SWITCH_AT_NEW_AMOUNT);
      await shownPro(tab);
      assert.deepEqual(datesOf(upgradeRequests), [FIRST_DATE, SECOND_DATE], "Mit der alten Vorschau versucht der Server die Zahlung nicht noch einmal");
    });
  });

  test("Die Zahlung scheitert (402), Englisch: Die Meldung sagt dasselbe", async () => {
    await visit({ lang: "en", ...orderLeadsTo(RUNNING_SUBSCRIPTION, { answer: PAYMENT_REFUSED }) }, async ({ tab }) => {
      await order(tab, SWITCH.en);
      await look(tab, "Eine Meldung sagt, dass die Zahlung nicht geklappt hat und Starter bleibt", messageMatches(PAYMENT_FAILED.en, STARTER_STAYS.en));
    });
  });

  test("Stripe lehnt den Wechsel mit diesem Zahlungsmittel ab (409 upgrade_rejected): Die Meldung rät zu einem anderen Zahlungsmittel", async () => {
    await visit(orderLeadsTo(RUNNING_SUBSCRIPTION, { answer: conflict("upgrade_rejected") }), async ({ tab }) => {
      await order(tab);
      const seen = await look(tab, "Eine Meldung rät zu einem anderen Zahlungsmittel", messageMatches(OTHER_METHOD));
      assert.match(seen.title, /\bStarter\b/);
    });
  });

  for (const [what, answer] of [["502", UNAVAILABLE], ["keine Antwort", NO_ANSWER]]) {
    test(`${what}, aber Pro ist schon bezahlt: Pro steht da und keine Fehlermeldung`, async () => {
      await visit(orderLeadsTo(PRO_RUNNING, { answer }), async ({ tab, upgradeRequests }) => {
        await order(tab);
        await shownPro(tab);
        assert.equal(upgradeRequests.length, 1);
      });
    });
  }

  for (const [what, answer, after] of [
    ["502, und der Stand nennt noch Starter", UNAVAILABLE, RUNNING_SUBSCRIPTION],
    ["Keine Antwort, und der Stand nennt noch Starter", NO_ANSWER, RUNNING_SUBSCRIPTION],
    ["Pro ist bezahlt, aber der neue Stand lädt nicht", DONE, SERVER_ERROR],
  ]) {
    test(`${what}: Vielleicht ist abgebucht, also nennt die Seite den Kontakt und bietet keinen zweiten Kauf an`, async () => {
      await visit(orderLeadsTo(after, { answer }), async ({ tab, upgradeRequests }) => {
        await order(tab);
        await tab.until("Eine Meldung mit Kontakt steht da, der Knopf zum Wechseln ist weg", `${SHOWN}.messages.length > 0 && ${SHOWN}.links.some(({ href }) => href.startsWith("mailto:")) && !${isThere(ANY_SWITCH)}`);
        await tab.settle();
        const seen = await tab.evaluate(SHOWN);
        assertMessageWithContact(seen);
        assertNoSwitch(seen);
        assertNoFailure(seen);
        assert.equal(upgradeRequests.length, 1);
      });
    });
  }

  test("Die Anmeldung ist abgelaufen (401): Die Seite führt zur Anmeldung, nicht zu einer neuen Bestellung", async () => {
    await visit(orderLeadsTo(ANONYMOUS, { answer: ANONYMOUS }), async ({ tab, orders }) => {
      await order(tab);
      await tab.until("Der Browser ist bei der Anmeldung, oder ein Verweis führt dorthin", `location.pathname === "/auth/login" || ${SHOWN}.links.some(({ href }) => new URL(href).pathname === "/auth/login")`);
      await tab.settle();
      if (await tab.evaluate(`Boolean(document.querySelector("main"))`)) assertNoOrder(await tab.evaluate(SHOWN));
      assert.deepEqual(orders, []);
    });
  });
});

describe("/neu/app/bezahlen: Der Kunde hat inzwischen in einem anderen Tab gekündigt und klickt hier auf den Wechsel zu Pro", { skip: SKIP }, () => {
  for (const lang of ["de", "en"]) {
    test(`${lang}, Starter ist inzwischen gekündigt (409 cancellation_pending): Die Seite sagt es, das Angebot nennt jetzt das Aufheben, und erst ein neuer Klick bestellt`, async () => {
      await visit({ lang, ...orderLeadsTo(STARTER_CANCELLED, { answer: conflict("cancellation_pending") }) }, async ({ tab, upgradeRequests, answerWith }) => {
        await order(tab, SWITCH[lang]);
        const seen = await look(tab, "Eine Meldung sagt, dass das Abo gekündigt ist", messageMatches(SAYS_CANCELLED[lang]));
        assert.ok(seen.text.includes(PERIOD_END_DAY[lang]), "Das Ende des Abos fehlt");
        assert.doesNotMatch(seen.text, PAYMENT_FAILED[lang], "Es wurde keine Zahlung versucht");
        await offerShown(tab, SWITCH[lang]);
        assert.match(await offerText(tab, SWITCH[lang]), LIFTS_CANCELLATION[lang]);
        assert.deepEqual(bodiesOf(upgradeRequests), [orderAt(FIRST_DATE, false)], "Das Aufheben hat der Kunde noch nicht bestätigt");

        answerWith(orderLeadsTo(PRO_RUNNING, { before: STARTER_CANCELLED }));
        await pressWithKeyboard(tab, SWITCH[lang]);
        await shownPro(tab, lang);
        assert.deepEqual(bodiesOf(upgradeRequests), [orderAt(FIRST_DATE, false), orderAt(FIRST_DATE, true)]);
      });
    });
  }

  test("409 cancellation_pending, aber die Kündigung ist beim Nachlesen schon zurückgenommen: Die Seite behauptet keine Kündigung, und ein neuer Klick klappt", async () => {
    await visit(orderLeadsTo(RUNNING_SUBSCRIPTION, { answer: conflict("cancellation_pending"), newPreview: SECOND_PREVIEW }), async ({ tab, upgradeRequests, answerWith }) => {
      await order(tab);
      const seen = await offerShown(tab, SWITCH_AT_NEW_AMOUNT);
      assert.ok(seen.messages.length > 0, "Keine Meldung sagt, dass der Klick nichts bestellt hat");
      assert.doesNotMatch(seen.text, SAYS_CANCELLED.de);
      assert.doesNotMatch(await offerText(tab, SWITCH_AT_NEW_AMOUNT), LIFTS_CANCELLATION.de);

      answerWith(orderLeadsTo(PRO_RUNNING));
      await pressWithKeyboard(tab, SWITCH_AT_NEW_AMOUNT);
      await shownPro(tab);
      assert.deepEqual(bodiesOf(upgradeRequests), [orderAt(FIRST_DATE, false), orderAt(SECOND_DATE, false)]);
    });
  });

  test("Alter Starter-Tab, Pro läuft inzwischen und ist gekündigt (409 cancellation_pending): Die Seite zeigt Pro mit Kündigung und hebt sie nicht auf", async () => {
    await visit(orderLeadsTo(PRO_CANCELLED, { answer: conflict("cancellation_pending") }), async ({ tab, upgradeRequests }) => {
      await order(tab);
      const seen = await look(tab, "Eine Meldung sagt, dass Pro gilt und gekündigt ist", `${showsPlan("Pro")} && ${messageMatches(SAYS_CANCELLED.de)}`);
      assert.match(seen.text, ENDS);
      assertNoSwitch(seen);
      assert.deepEqual(bodiesOf(upgradeRequests), [orderAt(FIRST_DATE, false)]);
    });
  });

  test("Der Kunde kündigt in einem anderen Tab, während die Bank auf die Freigabe wartet (409 cancellation_pending): Auch der zweite Auftrag hebt sie nicht auf, die Seite zeigt die Kündigung", async () => {
    const { answers, approve } = approvalNeeded({ approvedState: STARTER_CANCELLED, repeated: conflict("cancellation_pending"), final: STARTER_CANCELLED });
    await visit(answers, async ({ tab, upgradeRequests, abortRequests }) => {
      await order(tab);
      await bankAsksForApproval(tab);
      approve();
      await finishApproval(tab, { approved: true });
      const seen = await look(tab, "Eine Meldung sagt, dass das Abo gekündigt ist", messageMatches(SAYS_CANCELLED.de));
      assert.match(seen.text, ENDS);
      assert.deepEqual(bodiesOf(upgradeRequests), [orderAt(FIRST_DATE, false), orderAt(FIRST_DATE, false)], "Beim Klick stand kein Hinweis auf eine Kündigung da");
      assert.deepEqual(abortRequests, []);
    });
  });
});

describe("/neu/app/bezahlen: Die Zahlung für Pro läuft noch", { skip: SKIP }, () => {
  const paymentRunning = (tab, lang = "de") => look(tab, "Eine Meldung sagt, dass die Zahlung noch läuft", messageMatches(PAYMENT_RUNNING[lang]));

  for (const lang of ["de", "en"]) {
    test(`${lang}: Die Seite sagt es, bietet keinen zweiten Kauf an und zeigt Pro von selbst, sobald es gilt`, async () => {
      await visit({ lang, upgrade: PROCESSING }, async ({ tab, upgradeRequests, answerWith }) => {
        await order(tab, SWITCH[lang]);
        const seen = await paymentRunning(tab, lang);
        assertNoSwitch(seen);
        assertNoFailure(seen);
        answerWith({ subscription: PRO_RUNNING });
        await shownPro(tab, lang);
        assert.equal(upgradeRequests.length, 1, "Solange die Zahlung läuft, kann ein weiterer Auftrag eine zweite auslösen");
      });
    });
  }

  test("Die Zahlung bleibt lange aus: Die Seite fragt einige Male nach und hört dann auf. Hinweis und Kontakt bleiben stehen, der Knopf bleibt weg", async () => {
    await visit({ beforeScripts: [SHORT_WAITS], upgrade: PROCESSING }, async ({ tab, upgradeRequests }) => {
      await offerShown(tab);
      const before = timesAsked(tab, SUBSCRIPTION_PATH);
      await order(tab);
      await paymentRunning(tab);
      const end = Date.now() + LONGEST_WATCH_MS;
      for (let last = -1; last !== timesAsked(tab, SUBSCRIPTION_PATH); await pause(QUIET_MS)) {
        assert.ok(Date.now() < end, "Die Seite fragt ohne Ende nach");
        last = timesAsked(tab, SUBSCRIPTION_PATH);
      }
      assert.ok(timesAsked(tab, SUBSCRIPTION_PATH) - before >= ASKED_SEVERAL_TIMES, "Die Seite fragt nicht mehrmals nach");
      const seen = await paymentRunning(tab);
      assertMessageWithContact(seen);
      assertNoSwitch(seen);
      assert.equal(upgradeRequests.length, 1);
    });
  });

  test("Gekündigter Starter: Gilt Pro, geht derselbe Auftrag noch einmal hinaus, erst das hebt die Kündigung auf", async () => {
    let current = STARTER_CANCELLED;
    const upgrade = () => {
      if (current === STARTER_CANCELLED) return PROCESSING;
      current = PRO_RUNNING;
      return DONE;
    };
    await visit({ subscription: () => current, upgrade }, async ({ tab, upgradeRequests }) => {
      await order(tab);
      await paymentRunning(tab);
      assert.equal(upgradeRequests.length, 1);
      current = PRO_CANCELLED;
      await tab.until("Pro läuft ohne Kündigung", `${showsPlan("Pro")} && !${ENDS}.test(${SHOWN}.text)`);
      await shownPro(tab);
      assert.deepEqual(bodiesOf(upgradeRequests), [orderAt(FIRST_DATE, true), orderAt(FIRST_DATE, true)]);
    });
  });

  test("Der Kunde kündigt, während die Zahlung läuft: Gilt danach Pro, bleibt die Kündigung bestehen, und kein Auftrag hebt sie auf", async () => {
    let current = RUNNING_SUBSCRIPTION;
    const cancel = () => {
      current = STARTER_CANCELLED;
      return DONE;
    };
    const upgrade = () => {
      if (current === PRO_CANCELLED) current = PRO_RUNNING;
      return current === PRO_RUNNING ? DONE : PROCESSING;
    };
    await visit({ subscription: () => current, cancel, upgrade }, async ({ tab, upgradeRequests, cancelRequests }) => {
      await order(tab);
      await paymentRunning(tab);
      await pressWithKeyboard(tab, OPEN_CANCEL);
      await pressWithKeyboard(tab, CANCEL_NOW);
      await tab.until("Die Kündigung steht da", `${ENDS}.test(${SHOWN}.text)`);
      assert.equal(cancelRequests.length, 1);

      current = PRO_CANCELLED;
      const seen = await look(tab, "Das Abo ist jetzt Pro", showsPlan("Pro"));
      assert.match(seen.text, ENDS, "Die Kündigung ist weg, obwohl der Kunde sie nach der Bestellung ausgesprochen hat");
      assert.deepEqual(datesOf(upgradeRequests), [FIRST_DATE], "Ein zweiter Auftrag hebt die Kündigung auf");
    });
  });
});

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
  RUNNING_SUBSCRIPTION,
  SHOWN,
  SKIP,
  assertMessageWithContact,
  atSignIn,
  json,
  subscriptionWindow,
  pressWithKeyboard,
  runningSubscription,
  shownManagement,
  upgradePreview,
  visibleControl,
} from "./bezahlseite.js";
import { NO_ANSWER } from "./neue-seite-im-browser.js";
import { STRIPE_JS } from "./stripe-attrappe.js";

const BROWSER_LANGUAGE = Object.freeze({ de: "de-DE", en: "en-US" });
const LONGEST_WAIT_MS = 15_000;
const PAUSE_MS = 20;
const BOTH_TRIES = 2;
const PREVIEW_DATE = 1_799_000_123;
const UPGRADE_CENTS = 355;
const STARTER_PRICE = Object.freeze({ de: "5,11 €", en: "€5.11" });

const TO_STARTER = Object.freeze({ de: /^Zu Starter wechseln$/i, en: /^Switch to Starter$/i });
const STAY_ON_PRO = Object.freeze({ de: /^Bei Pro bleiben$/i, en: /^Stay on Pro$/i });
const STARTER_FROM = Object.freeze({ de: /Ab dem 15\. Januar gilt (?:Hermes )?Starter/i, en: /From January 15 you are on (?:Hermes )?Starter/i });
const PRO_UNTIL_THEN = Object.freeze({ de: /Bis dahin bleibt (?:Hermes )?Pro/i, en: /Until then you stay on (?:Hermes )?Pro/i });
const LIFTS_CANCELLATION = Object.freeze({
  de: /heb\w*.{0,60}Kündigung.{0,30}\bauf\b|Kündigung.{0,60}(?:aufgehoben|zurückgenommen|entfällt)/i,
  en: /(?:undo|lift|withdraw|remove|reverse|cancel)\w*.{0,30}cancellation|cancellation.{0,60}(?:undone|lifted|withdrawn|removed|reversed|no longer)/i,
});
const ENDS = Object.freeze({ de: /Endet am/i, en: /Ends on/i });
const FAILED = Object.freeze({ de: /nicht geklappt/i, en: /(?:did not|didn[’']t) work/i });
const NOT_POSSIBLE = /nicht möglich/i;
const ALREADY_STARTER = /(?:hast|bist|läuft|gilt).{0,30}Starter|Starter.{0,30}(?:läuft|gilt)/i;
const PRO_CONTINUES = /Pro (?:läuft|geht) weiter|Pro bleibt/i;
const CANCEL_NOW = /^Jetzt kündigen$/i;
const OPEN_CANCEL = /^Verträge hier kündigen$/i;
const PRO_STAYS = /Pro bleibt|bleibst (?:du )?(?:bei|auf) (?:Hermes )?Pro/i;

const PRO_FIELDS = Object.freeze({ planSlug: "business", priceCents: 999, nextCharge: { amountCents: 1189, currency: "eur", at: 1_800_000_000 } });
const PRO = runningSubscription(PRO_FIELDS);
const PRO_CANCELLED = runningSubscription({ ...PRO_FIELDS, ...CANCELLED });
const STARTER_NEXT = runningSubscription(PRO_UNTIL_STARTER);
const PRO_UNPAID = runningSubscription({ ...PRO_FIELDS, ...PAYMENT_OPEN });
const UNAVAILABLE = json(HTTP.badGateway, { error: "billing_unavailable" });
const SERVER_ERROR = json(HTTP.serverError, { error: "internal" });
const conflict = (error) => json(HTTP.conflict, { error });

const visitWindow = subscriptionWindow("neuer-kundenbereich-abo-wechsel-zu-starter-");
const visit = ({ lang = "de", ...given }, check) =>
  visitWindow(
    { subscription: PRO, plans: PLAN_PRICES, preview: upgradePreview(UPGRADE_CENTS, PREVIEW_DATE), browserLanguage: BROWSER_LANGUAGE[lang], ...given },
    check,
  );

function changesTo(before, after, { answer = DONE, order }) {
  let current = before;
  return {
    subscription: () => current,
    [order]() {
      current = after;
      return answer;
    },
  };
}
const downgradeLeadsTo = (after, { before = PRO, answer } = {}) => changesTo(before, after, { answer, order: "downgrade" });
const stayingLeadsTo = (after, answer) => changesTo(STARTER_NEXT, after, { answer, order: "keepPro" });

const isUsable = (pattern) => `${visibleControl(pattern)}?.disabled === false`;
const isThere = (pattern) => `Boolean(${visibleControl(pattern)})`;
const textMatches = (pattern) => `${pattern}.test(${SHOWN}.text)`;
const messageMatches = (pattern) => `${SHOWN}.messages.some((message) => ${pattern}.test(message))`;
const messageWithContact = `${SHOWN}.messages.length > 0 && ${SHOWN}.links.some(({ href }) => href.startsWith("mailto:"))`;
const doubleClick = (tab, pattern) => tab.evaluate(`((button) => { button.click(); button.click(); })(${visibleControl(pattern)})`);

async function look(tab, what, condition) {
  await tab.until(what, condition);
  return shownManagement(tab);
}

async function press(tab, pattern) {
  await look(tab, `Der Knopf ${pattern} steht da`, isUsable(pattern));
  await pressWithKeyboard(tab, pattern);
}

const offerText = (tab, pattern) =>
  tab.evaluate(`(${visibleControl(pattern)}.closest("section, form, [role=region], dl > div")?.innerText ?? "").replace(/\\s+/g, " ")`);

async function starterIsNext(tab, lang = "de") {
  const seen = await look(tab, "Es steht da, ab wann Starter gilt", textMatches(STARTER_FROM[lang]));
  assert.match(seen.title, /\bPro\b/, "Bis zum Ende des bezahlten Monats gilt Pro");
  assert.match(seen.text, PRO_UNTIL_THEN[lang]);
  assert.doesNotMatch(seen.text, FAILED[lang], "Die Seite sagt, der Wechsel sei gescheitert, obwohl er vorgemerkt ist");
  assert.equal(await tab.evaluate(isThere(TO_STARTER[lang])), false, "Starter ist vorgemerkt und wird trotzdem noch einmal angeboten");
  return seen;
}

async function proStays(tab, lang = "de") {
  const seen = await look(tab, "Starter ist nicht mehr vorgemerkt", `!${textMatches(STARTER_FROM[lang])} && ${SHOWN}.text.includes("€")`);
  assert.match(seen.title, /\bPro\b/);
  assert.doesNotMatch(seen.text, FAILED[lang], "Die Seite sagt, es habe nicht geklappt, obwohl Pro bleibt");
  assert.equal(await tab.evaluate(isThere(STAY_ON_PRO[lang])), false, "„Bei Pro bleiben“ steht noch da, obwohl nichts vorgemerkt ist");
  return seen;
}

async function plansWereAsked(tab) {
  const end = Date.now() + LONGEST_WAIT_MS;
  while (!tab.requests.some((url) => new URL(url).pathname === PLANS)) {
    assert.ok(Date.now() < end, `Die Seite fragt nicht nach ${PLANS}`);
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }
  await tab.settle();
}

describe("/app, Fenster „Dein Abo“: Ein Pro-Kunde wechselt zum Monatsende zu Starter", { skip: SKIP }, () => {
  for (const { lang, size } of [{ lang: "de" }, { lang: "en", size: PHONE }]) {
    test(`${lang}, nur mit der Tastatur: Vor dem Klick stehen der Preis von Starter und das Ende des bezahlten Monats da, danach, ab wann Starter gilt und dass Pro bis dahin bleibt`, async () => {
      await visit({ lang, size, ...downgradeLeadsTo(STARTER_NEXT) }, async ({ tab, downgradeRequests, keepProRequests, upgradeRequests, orders }) => {
        const seen = await look(tab, "Der Knopf zum Wechsel zu Starter steht da", isUsable(TO_STARTER[lang]));
        assert.ok(seen.overflow <= 0, `waagrechter Überlauf von ${seen.overflow} px`);
        const text = await offerText(tab, TO_STARTER[lang]);
        assert.ok(text.includes(STARTER_PRICE[lang]), `Das Angebot nennt nicht den Monatspreis, den der Server für Starter angibt (gesehen: ${text})`);
        assert.ok(text.includes(PERIOD_END_DAY[lang]), `Das Angebot nennt nicht, ab wann Starter gilt (gesehen: ${text})`);
        assert.doesNotMatch(text, LIFTS_CANCELLATION[lang], "Ohne Kündigung gibt es nichts aufzuheben");
        assert.deepEqual(downgradeRequests, [], "Schon das Ansehen bestellt Starter");

        await pressWithKeyboard(tab, TO_STARTER[lang]);
        const after = await starterIsNext(tab, lang);
        assert.ok(after.overflow <= 0, `waagrechter Überlauf von ${after.overflow} px`);
        assert.deepEqual(downgradeRequests, [{ method: "POST", body: { plan: "starter", liftsCancellation: false } }]);
        assert.deepEqual([...keepProRequests, ...upgradeRequests, ...orders], [], "Der Wechsel zu Starter bestellt noch etwas anderes");
        assert.ok(!tab.requests.includes(STRIPE_JS), "Stripe.js wird geladen, obwohl nichts bezahlt wird");
      });
    });
  }

  test("Ein Doppelklick bestellt nur einmal", async () => {
    await visit(downgradeLeadsTo(STARTER_NEXT), async ({ tab, downgradeRequests }) => {
      await look(tab, "Der Knopf zum Wechsel zu Starter steht da", isUsable(TO_STARTER.de));
      await doubleClick(tab, TO_STARTER.de);
      await starterIsNext(tab);
      assert.equal(downgradeRequests.length, 1);
    });
  });

  test("Ohne veröffentlichbaren Schlüssel geht der Wechsel trotzdem, denn er braucht kein Stripe im Browser", async () => {
    await visit({ subscription: runningSubscription({ ...PRO_FIELDS, publishableKey: null }) }, async ({ tab }) => {
      await look(tab, "Der Knopf zum Wechsel zu Starter steht da", isUsable(TO_STARTER.de));
    });
  });

  for (const lang of ["de", "en"]) {
    test(`Gekündigtes Pro (${lang}): Das Angebot sagt vorher, dass der Wechsel die Kündigung aufhebt, danach ist Starter vorgemerkt und das Abo endet nicht mehr`, async () => {
      await visit({ lang, ...downgradeLeadsTo(STARTER_NEXT, { before: PRO_CANCELLED }) }, async ({ tab, downgradeRequests }) => {
        await look(tab, "Der Knopf zum Wechsel zu Starter steht da", isUsable(TO_STARTER[lang]));
        assert.match(await offerText(tab, TO_STARTER[lang]), LIFTS_CANCELLATION[lang]);
        await pressWithKeyboard(tab, TO_STARTER[lang]);
        const { text } = await starterIsNext(tab, lang);
        assert.doesNotMatch(text, ENDS[lang], "Die Kündigung steht noch da");
        assert.deepEqual(downgradeRequests, [{ method: "POST", body: { plan: "starter", liftsCancellation: true } }]);
      });
    });
  }

  test("Der Preis von Starter lädt nicht: Es gibt keinen Knopf zum Wechseln, der Rest des Abos steht da", async () => {
    await visit({ plans: SERVER_ERROR }, async ({ tab }) => {
      await shownManagement(tab);
      await plansWereAsked(tab);
      const seen = await shownManagement(tab);
      assert.match(seen.title, /\bPro\b/);
      assert.equal(await tab.evaluate(isThere(TO_STARTER.de)), false, "Der Kunde soll wechseln, ohne den Preis zu kennen");
    });
  });

  for (const [what, subscription] of [
    ["Starter läuft schon", RUNNING_SUBSCRIPTION],
    ["Starter ist schon vorgemerkt", STARTER_NEXT],
    ["Eine Zahlung für Pro ist offen, der Server lehnt den Wechsel dann ab", PRO_UNPAID],
  ]) {
    test(`${what}: Die Seite bietet den Wechsel zu Starter nicht an`, async () => {
      await visit({ subscription }, async ({ tab }) => {
        await shownManagement(tab);
        await shownManagement(tab);
        assert.equal(await tab.evaluate(isThere(TO_STARTER.de)), false);
      });
    });
  }
});

describe("/app, Fenster „Dein Abo“: Der Wechsel zu Starter klappt nicht", { skip: SKIP }, () => {
  test("Der Kunde hat inzwischen in einem anderen Tab gekündigt (409 cancellation_pending): Die Kündigung bleibt, das Angebot sagt jetzt, dass der Wechsel sie aufhebt, und erst ein neuer Klick hebt sie auf", async () => {
    await visit(downgradeLeadsTo(PRO_CANCELLED, { answer: conflict("cancellation_pending") }), async ({ tab, downgradeRequests, answerWith }) => {
      await press(tab, TO_STARTER.de);
      const seen = await look(tab, "Das Ende des Abos und eine Meldung stehen da", `${textMatches(ENDS.de)} && ${SHOWN}.messages.length > 0`);
      assert.doesNotMatch(seen.text, STARTER_FROM.de);
      await look(tab, "Der Knopf zum Wechsel zu Starter steht wieder da", isUsable(TO_STARTER.de));
      assert.match(await offerText(tab, TO_STARTER.de), LIFTS_CANCELLATION.de);
      assert.deepEqual(downgradeRequests.map(({ body }) => body), [{ plan: "starter", liftsCancellation: false }]);

      answerWith(downgradeLeadsTo(STARTER_NEXT, { before: PRO_CANCELLED }));
      await press(tab, TO_STARTER.de);
      await starterIsNext(tab);
      assert.deepEqual(downgradeRequests.map(({ body }) => body), [{ plan: "starter", liftsCancellation: false }, { plan: "starter", liftsCancellation: true }]);
    });
  });

  test("Starter gilt inzwischen schon (409 already_on_plan): Die Meldung sagt es, und die Seite zeigt Starter", async () => {
    await visit(downgradeLeadsTo(RUNNING_SUBSCRIPTION, { answer: conflict("already_on_plan") }), async ({ tab }) => {
      await press(tab, TO_STARTER.de);
      const seen = await look(tab, "Eine Meldung sagt, dass Starter schon gilt", messageMatches(ALREADY_STARTER));
      assert.match(seen.title, /\bStarter\b/);
      assert.doesNotMatch(seen.text, FAILED.de);
    });
  });

  test("Inzwischen ist eine Zahlung offen (409 downgrade_not_possible): Die Meldung sagt, dass der Wechsel nicht möglich ist, und die Seite zeigt die offene Zahlung", async () => {
    await visit(downgradeLeadsTo(PRO_UNPAID, { answer: conflict("downgrade_not_possible") }), async ({ tab }) => {
      await press(tab, TO_STARTER.de);
      const seen = await look(tab, "Eine Meldung sagt, dass der Wechsel nicht möglich ist", messageMatches(NOT_POSSIBLE));
      assert.match(seen.text, /Zahlung offen/i, "Die Seite zeigt den alten Stand");
      assertMessageWithContact(seen);
    });
  });

  for (const { what, lang = "de", downgrade } of [
    { what: "502", downgrade: UNAVAILABLE },
    { what: "502, Englisch", lang: "en", downgrade: UNAVAILABLE },
    { what: "Keine Antwort", downgrade: NO_ANSWER },
  ]) {
    test(`${what}, und Starter ist nicht vorgemerkt: Eine Meldung mit Kontakt sagt, dass es nicht geklappt hat, und ein neuer Versuch klappt`, async () => {
      await visit({ lang, downgrade }, async ({ tab, downgradeRequests, answerWith }) => {
        await press(tab, TO_STARTER[lang]);
        const seen = await look(tab, "Eine Meldung sagt, dass es nicht geklappt hat", messageMatches(FAILED[lang]));
        assertMessageWithContact(seen);
        assert.match(seen.title, /\bPro\b/);
        assert.doesNotMatch(seen.text, STARTER_FROM[lang]);

        answerWith(downgradeLeadsTo(STARTER_NEXT));
        await press(tab, TO_STARTER[lang]);
        await starterIsNext(tab, lang);
        assert.equal(downgradeRequests.length, BOTH_TRIES);
      });
    });
  }

  for (const [what, answer] of [["502", UNAVAILABLE], ["Keine Antwort", NO_ANSWER]]) {
    test(`${what}, aber Starter ist vorgemerkt: Das steht da und keine Fehlermeldung`, async () => {
      await visit(downgradeLeadsTo(STARTER_NEXT, { answer }), async ({ tab, downgradeRequests }) => {
        await press(tab, TO_STARTER.de);
        await starterIsNext(tab);
        assert.equal(downgradeRequests.length, 1);
      });
    });
  }

  for (const [what, answer] of [["Der Auftrag ist angenommen", DONE], ["502", UNAVAILABLE]]) {
    test(`${what}, aber der neue Stand lädt nicht: Die Seite nennt den Kontakt und zeigt nicht den alten Stand als gültig`, async () => {
      await visit(downgradeLeadsTo(SERVER_ERROR, { answer }), async ({ tab }) => {
        await press(tab, TO_STARTER.de);
        await tab.until("Eine Meldung mit Kontakt steht da, das alte Angebot ist weg", `${messageWithContact} && !${isThere(TO_STARTER.de)}`);
        await tab.settle();
        const seen = await tab.evaluate(SHOWN);
        assertMessageWithContact(seen);
        assert.doesNotMatch(seen.text, FAILED.de, "Niemand weiß, ob der Wechsel vorgemerkt ist");
        assert.doesNotMatch(seen.text, PRO_STAYS, "Niemand weiß, ob der Wechsel vorgemerkt ist");
      });
    });
  }

  test("Die Anmeldung ist abgelaufen (401): Die Seite führt zur Anmeldung, nicht zu einer neuen Bestellung", async () => {
    await visit(downgradeLeadsTo(ANONYMOUS, { answer: ANONYMOUS }), async ({ tab, orders }) => {
      await press(tab, TO_STARTER.de);
      await atSignIn(tab);
      assert.deepEqual(orders, []);
    });
  });
});

describe("/app, Fenster „Dein Abo“: Starter ist vorgemerkt, der Kunde bleibt doch bei Pro", { skip: SKIP }, () => {
  for (const { lang, size } of [{ lang: "de" }, { lang: "en", size: PHONE }]) {
    test(`${lang}, nur mit der Tastatur: Nach „Bei Pro bleiben“ ist die Vormerkung weg, und Pro läuft ohne Abbuchung weiter`, async () => {
      await visit({ lang, size, ...stayingLeadsTo(PRO) }, async ({ tab, keepProRequests, upgradeRequests, downgradeRequests, orders }) => {
        const seen = await look(tab, "„Bei Pro bleiben“ steht da", isUsable(STAY_ON_PRO[lang]));
        assert.ok(seen.overflow <= 0, `waagrechter Überlauf von ${seen.overflow} px`);
        assert.deepEqual(keepProRequests, [], "Schon das Ansehen hebt die Vormerkung auf");

        await pressWithKeyboard(tab, STAY_ON_PRO[lang]);
        await proStays(tab, lang);
        assert.deepEqual(keepProRequests, [{ method: "POST", body: { plan: "business" } }]);
        assert.deepEqual([...upgradeRequests, ...downgradeRequests, ...orders], [], "„Bei Pro bleiben“ bestellt noch etwas anderes");
        assert.ok(!tab.requests.includes(STRIPE_JS), "Stripe.js wird geladen, obwohl nichts bezahlt wird");
      });
    });
  }

  test("Ein Doppelklick schickt nur einen Auftrag", async () => {
    await visit(stayingLeadsTo(PRO), async ({ tab, keepProRequests }) => {
      await look(tab, "„Bei Pro bleiben“ steht da", isUsable(STAY_ON_PRO.de));
      await doubleClick(tab, STAY_ON_PRO.de);
      await proStays(tab);
      assert.equal(keepProRequests.length, 1);
    });
  });

  test("Ohne Vormerkung gibt es kein „Bei Pro bleiben“", async () => {
    await visit({}, async ({ tab }) => {
      await shownManagement(tab);
      assert.equal(await tab.evaluate(isThere(STAY_ON_PRO.de)), false);
    });
  });

  test("Der Monat ist inzwischen zu Ende, und Starter gilt (409): Es wird kein Wechsel zu Pro bestellt, und die Seite zeigt Starter mit einer Meldung", async () => {
    await visit({ ...stayingLeadsTo(RUNNING_SUBSCRIPTION, conflict("already_on_plan")), preview: upgradePreview(0, PREVIEW_DATE) }, async ({ tab, upgradeRequests }) => {
      await press(tab, STAY_ON_PRO.de);
      await tab.until("Die Seite zeigt Starter und eine Meldung", `/\\bStarter\\b/.test(${SHOWN}.title) && ${SHOWN}.messages.length > 0`);
      await tab.settle();
      assert.deepEqual(upgradeRequests, [], "„Bei Pro bleiben“ bestellt Pro neu, etwa auf Kosten eines Guthabens");
    });
  });

  test("Der Kunde hat inzwischen in einem anderen Tab gekündigt: Die Seite zeigt die Kündigung und behauptet nicht, dass Pro weiterläuft", async () => {
    await visit(stayingLeadsTo(PRO_CANCELLED), async ({ tab, upgradeRequests }) => {
      await press(tab, STAY_ON_PRO.de);
      const seen = await look(tab, "Das Ende des Abos steht da", textMatches(ENDS.de));
      assert.doesNotMatch(seen.messages.join(" "), PRO_CONTINUES, "Pro endet, und die Meldung sagt das Gegenteil");
      assert.deepEqual(upgradeRequests, [], "Dieser Auftrag würde die Kündigung aufheben");
    });
  });

  for (const { what, lang = "de", keepPro } of [
    { what: "Der Auftrag scheitert (502)", keepPro: UNAVAILABLE },
    { what: "Der Auftrag scheitert (502), Englisch", lang: "en", keepPro: UNAVAILABLE },
    { what: "Der Auftrag bekommt keine Antwort", keepPro: NO_ANSWER },
  ]) {
    test(`${what}: Eine Meldung mit Kontakt sagt, dass es nicht geklappt hat, Starter bleibt vorgemerkt, und ein neuer Versuch klappt`, async () => {
      await visit({ lang, subscription: STARTER_NEXT, keepPro }, async ({ tab, keepProRequests, answerWith }) => {
        await press(tab, STAY_ON_PRO[lang]);
        const seen = await look(tab, "Eine Meldung sagt, dass es nicht geklappt hat", messageMatches(FAILED[lang]));
        assertMessageWithContact(seen);
        assert.match(seen.text, STARTER_FROM[lang]);
        assert.equal(keepProRequests.length, 1);

        answerWith(stayingLeadsTo(PRO));
        await press(tab, STAY_ON_PRO[lang]);
        await proStays(tab, lang);
        assert.equal(keepProRequests.length, BOTH_TRIES);
      });
    });
  }

  for (const [what, answer] of [["502", UNAVAILABLE], ["Keine Antwort", NO_ANSWER]]) {
    test(`${what}, aber die Vormerkung ist weg: Pro steht da und keine Fehlermeldung`, async () => {
      await visit(stayingLeadsTo(PRO, answer), async ({ tab, keepProRequests }) => {
        await press(tab, STAY_ON_PRO.de);
        await proStays(tab);
        assert.equal(keepProRequests.length, 1);
      });
    });
  }

  test("Die Anmeldung ist abgelaufen (401): Die Seite führt zur Anmeldung, nicht zu einer neuen Bestellung", async () => {
    await visit({ subscription: STARTER_NEXT }, async ({ tab, orders, answerWith }) => {
      await look(tab, "„Bei Pro bleiben“ steht da", isUsable(STAY_ON_PRO.de));
      answerWith({ subscription: ANONYMOUS, preview: ANONYMOUS, keepPro: ANONYMOUS });
      await pressWithKeyboard(tab, STAY_ON_PRO.de);
      await atSignIn(tab);
      assert.deepEqual(orders, []);
    });
  });
});

describe("/app, Fenster „Dein Abo“: Solange ein Auftrag läuft, lässt sich kein zweiter auslösen", { skip: SKIP }, () => {
  for (const { what, button, subscription, held, request } of [
    { what: "Bei Pro bleiben", button: STAY_ON_PRO.de, subscription: STARTER_NEXT, held: { keepPro: null }, request: /\/keep-pro$/ },
    { what: "Zu Starter wechseln", button: TO_STARTER.de, subscription: PRO, held: { downgrade: null }, request: /\/downgrade$/ },
  ]) {
    test(`„${what}“ läuft: „Jetzt kündigen“ löst nichts aus. Ist der Auftrag gescheitert, geht Kündigen sofort wieder`, async () => {
      await visit({ search: "#kuendigen", subscription, ...held }, async ({ tab, cancelRequests, answerWith }) => {
        await look(tab, "Der Knopf und „Jetzt kündigen“ stehen da", `${isUsable(button)} && ${isUsable(CANCEL_NOW)}`);
        const running = tab.hold(request);
        await pressWithKeyboard(tab, button);
        const end = Date.now() + LONGEST_WAIT_MS;
        while (running.count() === 0) {
          assert.ok(Date.now() < end, `Der Auftrag „${what}“ geht nicht hinaus`);
          await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
        }
        await tab.evaluate(`${visibleControl(CANCEL_NOW)}?.click()`);
        await tab.settle();
        assert.deepEqual(cancelRequests, [], "Zwei Aufträge laufen gleichzeitig, und niemand weiß, welcher gilt");

        running.release();
        await look(tab, "Eine Meldung sagt, dass es nicht geklappt hat", messageMatches(FAILED.de));
        answerWith(changesTo(subscription, PRO_CANCELLED, { order: "cancel" }));
        if (!(await tab.evaluate(isThere(CANCEL_NOW)))) await press(tab, OPEN_CANCEL);
        await press(tab, CANCEL_NOW);
        await look(tab, "Die Kündigung steht da", textMatches(ENDS.de));
        assert.equal(cancelRequests.length, 1);
      });
    });
  }
});

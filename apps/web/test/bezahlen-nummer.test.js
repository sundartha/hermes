import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  ANONYMOUS,
  BUY,
  DESKTOP,
  HTTP,
  PHONE,
  RETURN_URL,
  SHOWN,
  SKIP,
  assertMessageWithContact,
  checkoutReady,
  json,
  paymentPage,
  pressWithKeyboard,
  visibleControl,
} from "./bezahlseite.js";
import { LOOK_FUNCTIONS, MIN_SHAPE_CONTRAST, assertContrast, assertEveryControlShowsFocus, faintEdges } from "./lesbarkeit.js";
import { CLIPBOARD_ALLOWED, CLIPBOARD_REFUSED, NO_ANSWER, assertClearOfCutout } from "./neue-seite-im-browser.js";
import { EMAIL, LEAVE_TAB, LONG_EMAIL, NUMBER, NUMBER_SHOWN, RETURN_TO_TAB, SMALLEST_TOUCH_HEIGHT, TAB_AND_CLOCK, account, comeBackAfterAMinute } from "./neuer-kundenbereich-im-browser.js";
import { assertReadable, inPage } from "./startseite-im-browser.js";

const PAGE = "/neu/app/nummer";
const PENDING = "?sub=pending&tarif=starter";
const STATE_PATH = "/api/self-service/state";
const TYPED_EMAIL = "Richtig@Kunde.DE";
const SAVED_EMAIL = "richtig@kunde.de";
const OTHER_EMAIL = "ganz.richtig@kunde.example";
const MIN_FIELD_FONT_PX = 16;
const CAMERA_CUTOUT_PX = 47;
const PHONE_SIDEWAYS = Object.freeze({ width: 844, height: 390 });
const POLLED_AGAIN = 2;
const WAIT_MS = 50;
const MOST_WAITS = 300;
const LONG_ENOUGH_FOR_A_REQUEST_MS = 500;
const BROWSER_LANGUAGE = Object.freeze({ de: "de-DE", en: "en-US" });
const PLAN_NAMES = Object.freeze({ starter: "Starter", business: "Pro" });
const KNOWN_PLANS = Object.keys(PLAN_NAMES);

const customer = ({ emailBerichtigbar, ...options } = {}) => (language) =>
  json(HTTP.ok, { ...JSON.parse(account({ language, ...options }).body), emailBerichtigbar });
const correctable = (options) => customer({ emailBerichtigbar: true, ...options });
const NOT_ACTIVATED = json(HTTP.forbidden, { error: "tenant_not_active" });
const SERVER_ERROR = json(HTTP.serverError, { error: "internal" });
const ALREADY_PAID = json(HTTP.conflict, { error: "already_paid", rueckkehr: RETURN_URL });
const PAYMENT_RUNNING = json(HTTP.ok, { statusLine: "", hasCard: true, planSlug: "starter", status: "pending", numberSetupFeeCents: 299, currency: "eur" });
const billingStatusWith = (zustand) => json(HTTP.ok, { ...JSON.parse(PAYMENT_RUNNING.body), zustand });
const SUBSCRIPTION_ENDED = billingStatusWith("beendet");
const PAID = json(HTTP.ok, { planSlug: "starter", hasCard: true, status: "active" });
const PAYMENT_OPEN = customer({ zustand: "zahlung_offen" });
const PAYMENT_OPEN_WITHOUT_NUMBER = customer({ zustand: "zahlung_offen", numberStatus: "none" });
const ENDED_WITHOUT_NUMBER = customer({ zustand: "beendet", numberStatus: "none" });
const STAYS_ON_PAGE = Object.freeze({ status: 204 });
const RESTORED_FROM_CACHE = `dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))`;
const PAYMENT_IS_OPEN = /Zahlung.{0,20}offen|offene Zahlung|payment.{0,20}(?:outstanding|open|due)/i;
const PROMISES_CALLS = /kann dein Assistent anrufen|assistant can make/i;
const PAYMENT_STILL_RUNNING = /Zahlung läuft noch|payment is still/i;
const NO_SUBSCRIPTION = /kein(?:en)?\b.{0,20}\bAbo\b|\b(?:no|not|any)\b.{0,40}\bsubscription/i;
const NOT_WORKED = /nicht geklappt|did not work/i;
const NOT_SIGNED_IN_YET = { search: PENDING, state: ANONYMOUS, billingStatus: ANONYMOUS };

const visitPaymentSite = paymentPage("bezahlen-nummer-");
const visit = ({ lang = "de", ...given }, check) => visitPaymentSite({ page: PAGE, state: customer(), browserLanguage: BROWSER_LANGUAGE[lang], ...given }, check);

const SIGN_IN_LINK = `${SHOWN}.links.some(({ href }) => new URL(href).pathname === "/auth/login")`;
const textMatches = (pattern) => `${pattern}.test(${SHOWN}.text)`;
const showsText = (text) => `${SHOWN}.text.includes(${JSON.stringify(text)})`;
const EMAIL_FIELD = `[...document.querySelectorAll("main input")].find((input) => input.checkVisibility() && /e-?mail/i.test(input.ariaLabel ?? input.labels[0]?.innerText ?? ""))`;
const typedEmail = (tab) => tab.evaluate(`${EMAIL_FIELD}?.value`);
const inMain = (call) => inPage(call, { scope: "main", functions: LOOK_FUNCTIONS });

async function look(tab, what, condition) {
  await tab.until(what, condition);
  await tab.settle();
  return tab.evaluate(SHOWN);
}

const shownNumber = (tab) => look(tab, `Die Nummer steht als „${NUMBER_SHOWN}“ da`, showsText(NUMBER_SHOWN));
const shownPattern = (tab, pattern) => look(tab, `Auf der Seite steht ${pattern}`, textMatches(pattern));
const shownMessageLike = (tab, pattern) => look(tab, `Eine Meldung (role=alert, role=status oder aria-live) sagt ${pattern}`, `${SHOWN}.messages.some((message) => ${pattern}.test(message))`);

function assertLinkTo(seen, path) {
  const targets = seen.links.map(({ href }) => new URL(href)).map(({ pathname, hash }) => `${pathname}${hash}`);
  assert.ok(targets.includes(path), `Ein Verweis auf ${path} fehlt (gesehen: ${targets.join(" | ")})`);
}

function assertNoInvitationToBuy(seen) {
  const toCheckout = seen.links.filter(({ href }) => /\/bezahlen|#preise/.test(href));
  assert.deepEqual(toCheckout, [], "Die Seite schickt einen Kunden, der vielleicht schon bezahlt hat, wieder zum Kauf");
  assert.ok(!Object.values(BUY).some((label) => seen.buttons.includes(label)), "Die Seite zeigt den Kaufknopf");
  assert.equal(seen.paymentFields, 0, "Die Seite zeigt ein Zahlungsfeld");
}

function assertNoNumber(seen) {
  assert.ok(!seen.text.includes(NUMBER_SHOWN), "Die Seite zeigt eine Nummer, obwohl es keine gibt");
  assert.ok(!seen.buttons.some((label) => /kopieren|copy/i.test(label)), "Ohne Nummer gibt es nichts zu kopieren");
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stateRequests = (tab) => tab.requests.filter((url) => new URL(url).pathname === STATE_PATH).length;

async function waitUntil(reached, message) {
  for (let tries = 0; !reached() && tries < MOST_WAITS; tries += 1) await pause(WAIT_MS);
  assert.ok(reached(), message);
}

async function waitForMoreRequests(tab) {
  const before = stateRequests(tab);
  await waitUntil(() => stateRequests(tab) >= before + POLLED_AGAIN, "Die Seite fragt nicht weiter nach der Nummer");
}

async function leaveAndReturn(tab) {
  await tab.evaluate(LEAVE_TAB);
  await tab.evaluate(RETURN_TO_TAB);
}

async function asksAgainAfter(tab, action) {
  const before = stateRequests(tab);
  await action();
  await waitUntil(() => stateRequests(tab) > before, "Die Seite fragt bei der Rückkehr nicht nach dem frischen Stand");
}

const paymentNoLongerOpen = (tab) => look(tab, "„Eine Zahlung ist offen“ ist verschwunden", `!${textMatches(PAYMENT_IS_OPEN)}`);

async function click(tab, pattern) {
  assert.equal(await tab.evaluate(`(() => { const control = ${visibleControl(pattern)}; control?.click(); return Boolean(control); })()`), true, `Kein sichtbarer Knopf ${pattern}`);
}

async function enterEmail(tab, email) {
  await tab.until("Ein Feld mit der Beschriftung „E-Mail“ ist da", `Boolean(${EMAIL_FIELD})`);
  await tab.evaluate(`(() => { const input = ${EMAIL_FIELD}; input.focus(); input.select(); })()`);
  await tab.type(email);
}

async function changeEmail(tab, email) {
  if (!(await tab.evaluate(`Boolean(${EMAIL_FIELD})`))) await click(tab, /^Ändern$/);
  await enterEmail(tab, email);
  await click(tab, /^Speichern$/);
}

describe("/neu/app/nummer: Der Käufer sieht seine Nummer", { skip: SKIP }, () => {
  for (const { planSlug, lang, connect, signIn } of [
    { planSlug: "business", lang: "de", connect: "Assistenten verbinden", signIn: /Du meldest dich an mit/i },
    { planSlug: "starter", lang: "en", connect: "Connect your assistant", signIn: /You sign in with/i },
  ]) {
    test(`${PLAN_NAMES[planSlug]} (${lang}): Tarif, Nummer, E-Mail für die Anmeldung und der Weg zum Verbinden stehen da`, async () => {
      const [otherPlan] = KNOWN_PLANS.filter((slug) => slug !== planSlug);
      await visit({ lang, search: `?sub=ok&tarif=${otherPlan}`, state: customer({ planSlug }) }, async ({ tab }) => {
        const seen = await shownNumber(tab);
        assert.match(seen.text, new RegExp(`\\b${PLAN_NAMES[planSlug]}\\b`), "Der gebuchte Tarif fehlt");
        assert.doesNotMatch(seen.text, new RegExp(`\\b${PLAN_NAMES[otherPlan]}\\b`), "Der Tarif kommt aus der Adresse statt vom Server");
        assert.match(seen.text, signIn);
        assert.ok(seen.text.includes(EMAIL), `Die E-Mail für die Anmeldung fehlt (gesehen: ${seen.text})`);
        const link = seen.links.find(({ text }) => text === connect);
        assert.ok(link, `Der Verweis „${connect}“ fehlt`);
        assertLinkTo({ links: [link] }, "/app#verbinden");
        assert.equal(seen.lang, lang);
        assertNoInvitationToBuy(seen);
      });
    });
  }

  test("„Kopieren“ legt die Nummer ohne Leerzeichen in die Zwischenablage und bestätigt das", async () => {
    await visit({ beforeScripts: [CLIPBOARD_ALLOWED] }, async ({ tab }) => {
      await shownNumber(tab);
      await pressWithKeyboard(tab, /^Kopieren$/);
      await tab.until("Die Seite sagt „Kopiert“", textMatches(/Kopiert/));
      assert.deepEqual(await tab.evaluate("window.__kopiert"), [NUMBER]);
    });
  });

  test("Verweigert der Browser das Kopieren, ist die Nummer markiert, und die Seite sagt das statt „Kopiert“", async () => {
    await visit({ beforeScripts: [CLIPBOARD_REFUSED] }, async ({ tab }) => {
      await shownNumber(tab);
      await click(tab, /^Kopieren$/);
      const seen = await shownPattern(tab, /markiert/i);
      assert.doesNotMatch(seen.text, /Kopiert/);
      assert.equal((await tab.evaluate("String(getSelection())")).replace(/\s/g, ""), NUMBER, "Die Nummer ist nicht markiert");
    });
  });

  test("Kennt der Server keine E-Mail, steht an ihrer Stelle nichts, auch kein Beispielwert", async () => {
    await visit({ state: customer({ accountEmail: null }) }, async ({ tab }) => {
      const { text } = await shownNumber(tab);
      assert.doesNotMatch(text, /\bnull\b|undefined|\S@\S|Du meldest dich an mit/);
    });
  });
});

describe("/neu/app/nummer: Die Nummer ist da, aber eine Zahlung ist offen", { skip: SKIP }, () => {
  for (const lang of ["de", "en"]) {
    test(`Die Seite (${lang}) zeigt die Nummer und nennt die offene Zahlung, statt Anrufe zu versprechen, die der Server ablehnt`, async () => {
      await visit({ lang, state: PAYMENT_OPEN, billingStatus: PAYMENT_RUNNING }, async ({ tab }) => {
        const { text } = await shownNumber(tab);
        assert.match(text, PAYMENT_IS_OPEN, "Von der offenen Zahlung steht nichts da");
        assert.doesNotMatch(text, PROMISES_CALLS, "Die Seite verspricht Anrufe, obwohl eine Zahlung offen ist");
      });
    });
  }
});

const visitOldTab = (given, check) => visit({ beforeScripts: [TAB_AND_CLOCK], ...given }, check);
const paymentOpen = { state: correctable({ zustand: "zahlung_offen" }), billingStatus: PAYMENT_RUNNING };
const settled = { state: correctable(), billingStatus: PAID };

describe("/neu/app/nummer: Der Kunde kehrt in einen alten Tab zurück", { skip: SKIP }, () => {
  for (const [how, comeBack] of [
    ["in den Tab", leaveAndReturn],
    ["mit „Zurück“ aus dem Zwischenspeicher", (tab) => tab.evaluate(RESTORED_FROM_CACHE)],
  ]) {
    test(`Er hat die offene Zahlung woanders beglichen und kommt ${how} zurück: Der Hinweis verschwindet ohne Neuladen, die halb getippte E-Mail bleibt stehen`, async () => {
      await visitOldTab(paymentOpen, async ({ tab, answerWith }) => {
        await shownPattern(tab, PAYMENT_IS_OPEN);
        await click(tab, /^Ändern$/);
        await enterEmail(tab, "richtig@ku");
        answerWith(settled);
        await comeBack(tab);
        const { text } = await paymentNoLongerOpen(tab);
        assert.ok(text.includes(NUMBER_SHOWN), "Die Nummer ist verschwunden");
        assert.equal(await typedEmail(tab), "richtig@ku", "Die angefangene Eingabe ist weg");
        assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
      });
    });
  }

  test("Er war kurz vorher schon einmal da, als die Zahlung noch offen war: Auch die zweite Rückkehr zeigt sofort den frischen Stand", async () => {
    await visitOldTab(paymentOpen, async ({ tab, answerWith }) => {
      await shownPattern(tab, PAYMENT_IS_OPEN);
      await asksAgainAfter(tab, () => leaveAndReturn(tab));
      await pause(LONG_ENOUGH_FOR_A_REQUEST_MS);
      answerWith(settled);
      await leaveAndReturn(tab);
      await paymentNoLongerOpen(tab);
    });
  });

  for (const [what, broken] of [["antwortet mit 500", SERVER_ERROR], ["antwortet nicht", NO_ANSWER]]) {
    test(`Der Server ${what} bei der Rückkehr: Nummer und halb getippte E-Mail bleiben stehen, und die nächste Rückkehr zeigt den frischen Stand`, async () => {
      await visitOldTab(paymentOpen, async ({ tab, answerWith }) => {
        await shownPattern(tab, PAYMENT_IS_OPEN);
        await click(tab, /^Ändern$/);
        await enterEmail(tab, "richtig@ku");
        answerWith({ state: broken, billingStatus: broken });
        await asksAgainAfter(tab, () => leaveAndReturn(tab));
        await pause(LONG_ENOUGH_FOR_A_REQUEST_MS);
        const { text } = await tab.evaluate(SHOWN);
        assert.ok(text.includes(NUMBER_SHOWN), `Die Nummer ist nach dem Fehler verschwunden (gesehen: ${text})`);
        assert.equal(await typedEmail(tab), "richtig@ku", "Die angefangene Eingabe ist weg");

        answerWith(settled);
        await leaveAndReturn(tab);
        await paymentNoLongerOpen(tab);
        assert.equal(await typedEmail(tab), "richtig@ku", "Die angefangene Eingabe ist weg");
      });
    });
  }

  test("Ist er inzwischen abgemeldet, führt die Seite zur Anmeldung", async () => {
    await visitOldTab(paymentOpen, async ({ tab, answerWith }) => {
      await shownPattern(tab, PAYMENT_IS_OPEN);
      answerWith({ state: ANONYMOUS, billingStatus: ANONYMOUS });
      await leaveAndReturn(tab);
      const seen = await look(tab, "Ein Verweis zur Anmeldung steht da", SIGN_IN_LINK);
      assertNoNumber(seen);
      assertNoInvitationToBuy(seen);
    });
  });

  test("Ist alles in Ordnung, löst nicht jeder Wechsel zwischen Tabs eine Anfrage aus", async () => {
    await visitOldTab(settled, async ({ tab }) => {
      await shownNumber(tab);
      await asksAgainAfter(tab, () => comeBackAfterAMinute(tab));
      await pause(LONG_ENOUGH_FOR_A_REQUEST_MS);
      const before = stateRequests(tab);
      await leaveAndReturn(tab);
      await leaveAndReturn(tab);
      await pause(LONG_ENOUGH_FOR_A_REQUEST_MS);
      assert.equal(stateRequests(tab), before, "Kurz nach der letzten Prüfung wurde noch einmal nachgefragt");
    });
  });
});

describe("/neu/app/nummer: Der Kunde kehrt zweimal zurück, und die Antworten kommen verspätet an", { skip: SKIP }, () => {
  for (const { what, given, before, late } of [
    { what: "der Stand des Kontos", given: paymentOpen, before: PAYMENT_IS_OPEN, late: { request: "state", answer: PAYMENT_OPEN("de") } },
    { what: "der Stand der Zahlung", given: { ...paymentOpen, search: PENDING }, before: PAYMENT_STILL_RUNNING, late: { request: "billingStatus", answer: PAYMENT_RUNNING } },
  ]) {
    test(`Kommt ${what} von einer früheren Rückkehr verspätet an, überschreibt er die inzwischen gezeigte Nummer nicht`, async () => {
      await visitOldTab(given, async ({ tab, answerWith }) => {
        await shownPattern(tab, before);
        const arriving = Promise.withResolvers();
        const asked = Promise.withResolvers();
        answerWith({
          [late.request]() {
            asked.resolve();
            return arriving.promise;
          },
        });
        try {
          await leaveAndReturn(tab);
          await Promise.race([asked.promise, pause(MOST_WAITS * WAIT_MS).then(() => assert.fail("Die Seite fragt bei der Rückkehr nicht nach"))]);
          answerWith(settled);
          await leaveAndReturn(tab);
          await look(tab, "Die Nummer steht ohne Hinweis auf eine Zahlung da", `${showsText(NUMBER_SHOWN)} && !${textMatches(PAYMENT_IS_OPEN)}`);
        } finally {
          arriving.resolve(late.answer);
        }
        await pause(LONG_ENOUGH_FOR_A_REQUEST_MS);
        const { text } = await tab.evaluate(SHOWN);
        assert.ok(text.includes(NUMBER_SHOWN), `Die verspätete Antwort hat die Nummer verdrängt (gesehen: ${text})`);
        assert.doesNotMatch(text, PAYMENT_IS_OPEN, "Die verspätete Antwort zeigt die beglichene Zahlung wieder als offen");
      });
    });
  }

  test("Kommen beide Antworten verspätet an, die veraltete zuerst, gilt am Ende die frische", async () => {
    await visitOldTab(paymentOpen, async ({ tab, answerWith }) => {
      await shownPattern(tab, PAYMENT_IS_OPEN);
      const [outdated, fresh] = [Promise.withResolvers(), Promise.withResolvers()];
      try {
        for (const { promise } of [outdated, fresh]) {
          answerWith({ state: () => promise });
          await asksAgainAfter(tab, () => leaveAndReturn(tab));
        }
        outdated.resolve(PAYMENT_OPEN("de"));
        await pause(LONG_ENOUGH_FOR_A_REQUEST_MS);
      } finally {
        outdated.resolve(PAYMENT_OPEN("de"));
        fresh.resolve(correctable()("de"));
      }
      const { text } = await paymentNoLongerOpen(tab);
      assert.ok(text.includes(NUMBER_SHOWN), "Die Nummer ist verschwunden");
    });
  });
});

describe("/neu/app/nummer: Eine Zahlung ist offen, und es gibt noch keine Nummer", { skip: SKIP }, () => {
  for (const { lang, numberStatus, what } of [
    { lang: "de", numberStatus: "none", what: "keine zugeteilt" },
    { lang: "en", numberStatus: "none", what: "keine zugeteilt" },
    { lang: "de", numberStatus: "provisioning", what: "wird eingerichtet" },
  ]) {
    test(`Nummer: ${what} (${lang}): Die Seite nennt die offene Zahlung, damit der Kunde weiß, dass es an ihr liegt`, async () => {
      await visit({ lang, state: customer({ zustand: "zahlung_offen", numberStatus }), billingStatus: PAYMENT_RUNNING }, async ({ tab }) => {
        const seen = await look(tab, "Eine Meldung zur Nummer steht da", `${SHOWN}.messages.some((message) => /Nummer|number/i.test(message))`);
        assert.match(seen.text, PAYMENT_IS_OPEN, "Von der offenen Zahlung steht nichts da");
        assert.doesNotMatch(seen.text, PROMISES_CALLS, "Die Seite verspricht Anrufe, obwohl eine Zahlung offen ist");
        assertNoNumber(seen);
      });
    });
  }
});

describe("/neu/app/nummer: Der Server meldet den Käufer ab, während die Seite wartet", { skip: SKIP }, () => {
  for (const { what, waiting, given } of [
    { what: "Zahlung läuft noch, Konto nicht freigeschaltet", waiting: /Zahlung läuft noch/i, given: { search: PENDING, state: NOT_ACTIVATED, billingStatus: PAYMENT_RUNNING } },
    { what: "Zahlung läuft noch, Konto freigeschaltet", waiting: /Zahlung läuft noch/i, given: { search: PENDING, state: PAYMENT_OPEN_WITHOUT_NUMBER, billingStatus: PAYMENT_RUNNING } },
    { what: "Nummer wird eingerichtet, zurück von der Zahlung", waiting: /wird eingerichtet/, given: { search: PENDING, state: customer({ numberStatus: "provisioning" }), billingStatus: PAID } },
    { what: "Nummer wird eingerichtet", waiting: /wird eingerichtet/, given: { state: customer({ numberStatus: "provisioning" }), billingStatus: PAID } },
  ]) {
    test(`${what}: Die Seite führt zur Anmeldung, statt eine vielleicht gescheiterte Zahlung zu bestätigen, und zeigt die Nummer ohne Neuladen, sobald der Server sie wieder liefert`, async () => {
      await visit(given, async ({ tab, answerWith }) => {
        await shownPattern(tab, waiting);
        answerWith({ state: ANONYMOUS, billingStatus: ANONYMOUS });
        await tab.until("Die Seite wartet nicht mehr, sondern sagt etwas anderes", `!${textMatches(waiting)}`);
        for (const when of ["gleich nach der Abmeldung", "nach weiterem Nachfragen"]) {
          const seen = await tab.evaluate(SHOWN);
          assert.doesNotMatch(seen.text, /Zahlung ist da/i, `Die Seite bestätigt ${when} eine Zahlung, die gescheitert sein kann`);
          assert.equal(await tab.evaluate(SIGN_IN_LINK), true, `Der Weg zur Anmeldung fehlt ${when} (gesehen: ${seen.text})`);
          assertNoNumber(seen);
          assertNoInvitationToBuy(seen);
          await waitForMoreRequests(tab);
        }

        answerWith({ state: customer({ planSlug: "starter" }), billingStatus: PAID });
        await shownNumber(tab);
        assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
      });
    });
  }
});

describe("/neu/app/nummer: Die Nummer ist noch nicht da", { skip: SKIP }, () => {
  test("Wird sie eingerichtet, sagt die Seite das und zeigt sie ohne Neuladen, auch wenn der Server zwischendurch einmal ausfällt", async () => {
    await visit({ state: customer({ numberStatus: "provisioning" }) }, async ({ tab, answerWith }) => {
      assertNoNumber(await shownPattern(tab, /Deine Nummer wird eingerichtet/));

      let failures = 0;
      answerWith({
        state(language) {
          failures += 1;
          return failures === 1 ? SERVER_ERROR : customer()(language);
        },
      });
      const arrived = await shownNumber(tab);
      assert.ok(failures > 1, "Der Server ist nicht ausgefallen, der Test misst nichts");
      assert.doesNotMatch(arrived.text, /wird eingerichtet/, "Neben der fertigen Nummer steht noch, dass sie eingerichtet wird");
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    });
  });

  for (const [numberStatus, what] of [["failed", "Die Einrichtung ist fehlgeschlagen"], ["blocked", "Die Einrichtung ist gesperrt"], ["none", "Es ist keine Nummer zugeteilt"]]) {
    test(`${what}: Die Seite sagt es und nennt den Kontakt`, async () => {
      await visit({ state: customer({ numberStatus }) }, async ({ tab }) => {
        const seen = await look(tab, "Eine Meldung zur Nummer steht da", `${SHOWN}.messages.some((message) => /Nummer|Einrichtung/.test(message))`);
        assertMessageWithContact(seen);
        assertNoNumber(seen);
        assertNoInvitationToBuy(seen);
      });
    });
  }

  test("Wer nicht angemeldet ist, bekommt den Weg zur Anmeldung", async () => {
    await visit({ state: ANONYMOUS }, async ({ tab }) => {
      const seen = await look(tab, "Ein Verweis zur Anmeldung steht da", SIGN_IN_LINK);
      assertNoNumber(seen);
      assertNoInvitationToBuy(seen);
    });
  });

  test("Ist das Konto noch nicht freigeschaltet, steht eine Meldung mit Kontakt da statt einer leeren Seite", async () => {
    await visit({ state: NOT_ACTIVATED, billingStatus: PAYMENT_RUNNING }, async ({ tab }) => {
      const seen = await look(tab, "Eine Meldung mit Kontakt steht da", `(({ messages, links }) => messages.length > 0 && links.some(({ href }) => href.startsWith("mailto:")))(${SHOWN})`);
      assertNoNumber(seen);
      assertNoInvitationToBuy(seen);
    });
  });

  for (const [what, state] of [["antwortet mit 500", SERVER_ERROR], ["antwortet nicht", NO_ANSWER]]) {
    test(`Der Server ${what}: „Erneut versuchen“ zeigt die Nummer, sobald er wieder da ist`, async () => {
      await visit({ state }, async ({ tab, answerWith }) => {
        const seen = await look(tab, "Eine Meldung mit „Erneut versuchen“ steht da", `(({ messages, buttons }) => messages.length > 0 && buttons.some((label) => /erneut/i.test(label)))(${SHOWN})`);
        assertNoInvitationToBuy(seen);
        answerWith({ state: customer() });
        await pressWithKeyboard(tab, /erneut/i);
        await shownNumber(tab);
      });
    });
  }
});

describe("/neu/app/nummer: Der Käufer berichtigt seine E-Mail", { skip: SKIP }, () => {
  test("„Ändern“ und „Speichern“ gehen mit der Tastatur, danach steht die Adresse da, die der Server bestätigt, und sie lässt sich noch einmal ändern", async () => {
    await visit({ state: correctable(), changeEmail: json(HTTP.ok, { email: SAVED_EMAIL }) }, async ({ tab, emailRequests, answerWith }) => {
      await shownNumber(tab);
      await pressWithKeyboard(tab, /^Ändern$/);
      await enterEmail(tab, TYPED_EMAIL);
      await pressWithKeyboard(tab, /^Speichern$/);
      const { text } = await look(tab, "Die Adresse aus der Antwort steht da", showsText(SAVED_EMAIL));
      assert.deepEqual(emailRequests, [{ method: "POST", body: { email: TYPED_EMAIL } }]);
      assert.ok(!text.includes(EMAIL), "Die alte Adresse steht noch da");
      assert.ok(text.includes(NUMBER_SHOWN), "Die Nummer ist nach dem Ändern verschwunden");

      answerWith({ changeEmail: json(HTTP.ok, { email: OTHER_EMAIL }) });
      await changeEmail(tab, OTHER_EMAIL);
      await look(tab, "Die zweite Berichtigung steht da", showsText(OTHER_EMAIL));
    });
  });

  test("Ein Doppelklick auf „Speichern“ schickt die Änderung nur einmal", async () => {
    await visit({ state: correctable(), changeEmail: json(HTTP.ok, { email: SAVED_EMAIL }) }, async ({ tab, emailRequests }) => {
      await shownNumber(tab);
      await click(tab, /^Ändern$/);
      await enterEmail(tab, SAVED_EMAIL);
      await tab.evaluate(`(() => { const button = ${visibleControl(/^Speichern$/)}; button.click(); button.click(); })()`);
      await look(tab, "Die neue Adresse steht da", showsText(SAVED_EMAIL));
      assert.equal(emailRequests.length, 1);
    });
  });

  for (const [what, answer, message] of [
    ["Die neue Adresse gehört zu einem anderen Konto", json(HTTP.conflict, { error: "account_exists" }), /schon ein Konto/i],
    ["Die Adresse ist schon bestätigt", json(HTTP.conflict, { error: "email_confirmed" }), /bestätigt/i],
    ["Der Server hält die Adresse für ungültig", json(HTTP.badRequest, { error: "email_invalid" }), /prüf|gültig/i],
    ["Der Server kann sie nicht ändern (502)", json(HTTP.badGateway, { error: "email_change_failed" }), /nicht geklappt|noch einmal|erneut/i],
    ["Der Server antwortet nicht", NO_ANSWER, /nicht geklappt|noch einmal|erneut/i],
  ]) {
    test(`${what}: Die Seite sagt es, und die alte Adresse bleibt stehen`, async () => {
      await visit({ state: correctable(), changeEmail: answer }, async ({ tab }) => {
        await shownNumber(tab);
        await changeEmail(tab, OTHER_EMAIL);
        const seen = await shownMessageLike(tab, message);
        assert.ok(seen.text.includes(EMAIL), `Die alte Adresse, mit der er sich weiter anmeldet, fehlt (gesehen: ${seen.text})`);
        assert.ok(!seen.text.includes(OTHER_EMAIL), "Die abgelehnte Adresse steht da, als würde sie gelten");
      });
    });
  }

  test("Ist die Anmeldung beim Speichern abgelaufen, führt die Seite zur Anmeldung, statt „nicht geklappt“ zu sagen", async () => {
    await visit({ state: correctable(), changeEmail: ANONYMOUS }, async ({ tab, answerWith }) => {
      await shownNumber(tab);
      answerWith({ state: ANONYMOUS, billingStatus: ANONYMOUS });
      await changeEmail(tab, OTHER_EMAIL);
      const seen = await look(tab, "Ein Verweis zur Anmeldung steht da", SIGN_IN_LINK);
      assert.doesNotMatch(seen.text, NOT_WORKED);
      assertNoInvitationToBuy(seen);
    });
  });

  test("Nach einer Ablehnung klappt es mit einer anderen Adresse, und die Meldung ist weg", async () => {
    await visit({ state: correctable(), changeEmail: json(HTTP.conflict, { error: "account_exists" }) }, async ({ tab, answerWith }) => {
      await shownNumber(tab);
      await changeEmail(tab, OTHER_EMAIL);
      await shownMessageLike(tab, /schon ein Konto/i);
      answerWith({ changeEmail: json(HTTP.ok, { email: SAVED_EMAIL }) });
      await changeEmail(tab, SAVED_EMAIL);
      const { text } = await look(tab, "Die neue Adresse steht da", showsText(SAVED_EMAIL));
      assert.doesNotMatch(text, /schon ein Konto/i);
    });
  });

  for (const [what, typed] of [["ohne Eingabe", ""], ["ohne @", "richtig.kunde.example"]]) {
    test(`„Speichern“ ${what}: Es geht nichts an den Server, die Seite bittet um eine richtige Adresse, und der Fokus steht im Feld`, async () => {
      await visit({ state: correctable() }, async ({ tab, emailRequests }) => {
        await shownNumber(tab);
        await click(tab, /^Ändern$/);
        await enterEmail(tab, "x");
        await tab.evaluate(`${EMAIL_FIELD}.value = ""`);
        await tab.type(typed);
        await click(tab, /^Speichern$/);
        await shownPattern(tab, /prüf|gültig/i);
        assert.equal(await tab.evaluate(`document.activeElement === ${EMAIL_FIELD}`), true, "Der Fokus steht nicht im Feld");
        assert.deepEqual(emailRequests, []);
      });
    });
  }

  test("Wartet die Seite noch auf die Nummer, stört das Nachfragen beim Tippen der neuen Adresse nicht", async () => {
    await visit({ state: correctable({ numberStatus: "provisioning" }) }, async ({ tab }) => {
      await shownPattern(tab, /Deine Nummer wird eingerichtet/);
      await click(tab, /^Ändern$/);
      await enterEmail(tab, OTHER_EMAIL);
      await waitForMoreRequests(tab);
      assert.equal(await typedEmail(tab), OTHER_EMAIL, "Die angefangene Eingabe ist weg");
      assert.equal(await tab.evaluate(`document.activeElement === ${EMAIL_FIELD}`), true, "Der Fokus hat das Feld verlassen");
    });
  });

  for (const [what, emailBerichtigbar] of [["erlaubt es nicht", false], ["sagt nichts dazu", undefined]]) {
    test(`Der Server ${what}: Die E-Mail steht da, „Ändern“ fehlt`, async () => {
      await visit({ state: customer({ emailBerichtigbar }) }, async ({ tab }) => {
        const seen = await shownNumber(tab);
        assert.ok(seen.text.includes(EMAIL), "Die E-Mail für die Anmeldung fehlt");
        assert.doesNotMatch(seen.choices.join(" "), /Ändern|Speichern/);
      });
    });
  }
});

describe("/neu/app/nummer: Bezahlt, aber das Konto oder die Zahlung ist noch nicht fertig (?sub=pending)", { skip: SKIP }, () => {
  for (const { lang, paid, again } of [
    { lang: "de", paid: /Deine Zahlung ist da.*Nummer kommt gleich/i, again: /^Noch einmal prüfen$/ },
    { lang: "en", paid: /payment.*number/i, again: /check again/i },
  ]) {
    test(`Noch nicht angemeldet (${lang}): Die Zahlung ist da, „Noch einmal prüfen“ und Kontakt, kein Kauf und keine neue Kasse`, async () => {
      await visit({ ...NOT_SIGNED_IN_YET, lang }, async ({ tab, orders }) => {
        const seen = await shownMessageLike(tab, paid);
        assert.equal(await tab.evaluate(`Boolean(${visibleControl(again)})`), true, `Der Knopf ${again} fehlt`);
        assertMessageWithContact(seen);
        assertNoInvitationToBuy(seen);
        assert.deepEqual(orders, [], "Schon das Öffnen legt eine neue Kasse an");
      });
    });
  }

  for (const [what, state] of [
    ["Konto noch nicht freigeschaltet", NOT_ACTIVATED],
    ["Konto freigeschaltet, Zahlung offen", PAYMENT_OPEN_WITHOUT_NUMBER],
    ["Zahlung offen, Nummer schon da", PAYMENT_OPEN],
  ]) {
    test(`Angemeldet (${what}): „Die Zahlung läuft noch“, kein Kauf`, async () => {
      await visit({ search: PENDING, state, billingStatus: PAYMENT_RUNNING }, async ({ tab, orders }) => {
        const seen = await shownMessageLike(tab, /Zahlung läuft noch/i);
        assertNoInvitationToBuy(seen);
        assert.doesNotMatch(seen.text, PROMISES_CALLS, "Die Seite verspricht Anrufe, obwohl die Zahlung noch läuft");
        assert.deepEqual(orders, [], "Schon das Öffnen legt eine neue Kasse an");
      });
    });

    test(`Angemeldet (${what}): Ist die Zahlung durch, erscheint die Nummer ohne Neuladen, auch wenn der Server zwischendurch einmal ausfällt`, async () => {
      await visit({ search: PENDING, state, billingStatus: PAYMENT_RUNNING }, async ({ tab, answerWith }) => {
        await shownMessageLike(tab, /Zahlung läuft noch/i);
        let asked = 0;
        answerWith({
          state(language) {
            asked += 1;
            return asked === 1 ? SERVER_ERROR : customer({ planSlug: "starter" })(language);
          },
          billingStatus: () => (asked <= 1 ? SERVER_ERROR : PAID),
        });
        const { text } = await shownNumber(tab);
        assert.ok(asked > 1, "Der Server ist nicht ausgefallen, der Test misst nichts");
        assert.doesNotMatch(text, /Zahlung läuft noch/i, "Neben der Nummer steht noch, dass die Zahlung läuft");
        assert.doesNotMatch(text, PAYMENT_IS_OPEN, "Neben der Nummer steht eine offene Zahlung, obwohl bezahlt ist");
        assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
      });
    });
  }

  test("Ist die Zahlung inzwischen durch, zeigt dieselbe Adresse nach dem Neuladen die Nummer", async () => {
    await visit({ search: PENDING, state: NOT_ACTIVATED, billingStatus: PAYMENT_RUNNING }, async ({ tab, answerWith }) => {
      await shownMessageLike(tab, /Zahlung läuft noch/i);
      answerWith({ state: customer({ planSlug: "starter" }), billingStatus: PAID });
      await tab.reload();
      const { text } = await shownNumber(tab);
      assert.doesNotMatch(text, /Zahlung läuft noch/i, "Neben der Nummer steht noch, dass die Zahlung läuft");
    });
  });

  for (const [what, billingStatus] of [["antwortet mit 500", SERVER_ERROR], ["antwortet nicht", NO_ANSWER]]) {
    test(`Der Server ${what}: Es steht eine Meldung mit Kontakt da, kein Kauf`, async () => {
      await visit({ search: PENDING, state: billingStatus, billingStatus }, async ({ tab }) => {
        const seen = await look(tab, "Eine Meldung mit Kontakt steht da", `(({ messages, links }) => messages.length > 0 && links.some(({ href }) => href.startsWith("mailto:")))(${SHOWN})`);
        assertNoInvitationToBuy(seen);
      });
    });
  }

  for (const [what, state] of [["antwortet mit 500", SERVER_ERROR], ["antwortet nicht", NO_ANSWER]]) {
    test(`Der Kauf ist fertig, aber die Abfrage des Kontos ${what}: „Erneut versuchen“ statt „Die Zahlung läuft noch“, und der Knopf führt zur Nummer`, async () => {
      await visit({ search: PENDING, state, billingStatus: PAID }, async ({ tab, answerWith }) => {
        const seen = await look(tab, "Eine Meldung steht da", `${SHOWN}.messages.some((message) => !/Einen Moment/.test(message))`);
        assert.doesNotMatch(seen.text, /Zahlung läuft noch/i, "Ein Serverfehler erscheint als laufende Zahlung");
        assertMessageWithContact(seen);
        assertNoInvitationToBuy(seen);
        answerWith({ state: customer({ planSlug: "starter" }) });
        await pressWithKeyboard(tab, /^Erneut versuchen$/);
        await shownNumber(tab);
      });
    });
  }
});

describe("/neu/app/nummer: Zurück von der Zahlung, aber der Server kennt das Abo nur als beendet (?sub=pending)", { skip: SKIP }, () => {
  const ENDED_VIEWS = [
    { what: "Konto nicht freigeschaltet", state: NOT_ACTIVATED },
    { what: "Konto freigeschaltet", state: ENDED_WITHOUT_NUMBER },
  ];

  for (const { lang, now, doNotBookAgain } of [
    { lang: "de", now: /gerade|derzeit|aktuell|im Moment/i, doNotBookAgain: /nicht (?:noch einmal|nochmal|erneut)/i },
    { lang: "en", now: /right now|currently|at the moment/i, doNotBookAgain: /not (?:book|buy|subscribe|pay)\b.{0,20}\bagain/i },
  ]) {
    for (const { what, state } of ENDED_VIEWS) {
      test(`${what} (${lang}): Die Seite sieht gerade kein laufendes Abo, bittet, nicht noch einmal zu buchen, und nennt den Kontakt`, async () => {
        await visit({ lang, search: PENDING, state, billingStatus: SUBSCRIPTION_ENDED }, async ({ tab, orders }) => {
          const seen = await shownMessageLike(tab, NO_SUBSCRIPTION);
          assert.doesNotMatch(seen.text, PAYMENT_STILL_RUNNING, "Die Seite behauptet eine laufende Zahlung, obwohl das Abo beendet ist");
          assert.match(seen.text, now, "Die Seite stellt das Ende als endgültig dar, obwohl der Stand bei einem neuen Kauf veraltet sein kann");
          assert.match(seen.text, doNotBookAgain, "Die Bitte, nicht noch einmal zu buchen, fehlt");
          assertMessageWithContact(seen);
          assertNoNumber(seen);
          assertNoInvitationToBuy(seen);
          assert.deepEqual(orders, [], "Schon das Öffnen legt eine neue Kasse an");
        });
      });
    }
  }

  for (const { what, state } of ENDED_VIEWS) {
    test(`${what}: Wird die Zahlung doch fertig, erscheint die Nummer ohne Neuladen, auch wenn der Server zwischendurch einmal ausfällt`, async () => {
      await visit({ search: PENDING, state, billingStatus: SUBSCRIPTION_ENDED }, async ({ tab, answerWith }) => {
        await shownMessageLike(tab, NO_SUBSCRIPTION);
        let asked = 0;
        answerWith({
          state(language) {
            asked += 1;
            return asked === 1 ? SERVER_ERROR : customer({ planSlug: "starter" })(language);
          },
          billingStatus: () => (asked <= 1 ? SERVER_ERROR : PAID),
        });
        const { text } = await shownNumber(tab);
        assert.ok(asked > 1, "Der Server ist nicht ausgefallen, der Test misst nichts");
        assert.doesNotMatch(text, NO_SUBSCRIPTION, "Neben der Nummer steht noch, dass es kein Abo gibt");
        assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
      });
    });
  }

  test("Endet das Abo, während die Seite auf die Zahlung wartet, sagt sie nicht weiter „Die Zahlung läuft noch“", async () => {
    await visit({ search: PENDING, state: NOT_ACTIVATED, billingStatus: PAYMENT_RUNNING }, async ({ tab, answerWith }) => {
      await shownMessageLike(tab, PAYMENT_STILL_RUNNING);
      answerWith({ billingStatus: SUBSCRIPTION_ENDED });
      const seen = await shownMessageLike(tab, NO_SUBSCRIPTION);
      assert.doesNotMatch(seen.text, PAYMENT_STILL_RUNNING);
    });
  });

  for (const zustand of ["ohne_abo", "aktiv", "zahlung_offen", null]) {
    test(`Nennt der Server den Zustand „${zustand}“, bleibt es bei „Die Zahlung läuft noch“`, async () => {
      await visit({ search: PENDING, state: NOT_ACTIVATED, billingStatus: billingStatusWith(zustand) }, async ({ tab }) => {
        const seen = await shownMessageLike(tab, PAYMENT_STILL_RUNNING);
        assert.doesNotMatch(seen.text, NO_SUBSCRIPTION);
        assertNoInvitationToBuy(seen);
      });
    });
  }
});

describe("/neu/app/nummer: „Noch einmal prüfen“ nach dem Bezahlen (?sub=pending)", { skip: SKIP }, () => {
  const isUsable = `${visibleControl(/^Noch einmal prüfen$/)}?.disabled === false`;

  async function leaveViaCheckAgain(tab) {
    await shownMessageLike(tab, /Zahlung ist da/i);
    await click(tab, /^Noch einmal prüfen$/);
    await waitUntil(() => tab.requests.includes(RETURN_URL), "Der Browser geht nicht auf die Rückkehr");
    await tab.settle();
  }

  test("Zurück-Taste danach, die Seite kommt aus dem Zwischenspeicher: Der Knopf ist wieder bedienbar und prüft noch einmal", async () => {
    await visit({ ...NOT_SIGNED_IN_YET, checkout: ALREADY_PAID, returnPage: STAYS_ON_PAGE }, async ({ tab, orders }) => {
      await leaveViaCheckAgain(tab);
      await tab.evaluate(RESTORED_FROM_CACHE);
      await tab.until("„Noch einmal prüfen“ ist wieder bedienbar", isUsable);
      await click(tab, /^Noch einmal prüfen$/);
      await waitUntil(() => orders.length > 1, "Der zweite Klick prüft nicht noch einmal");
    });
  });

  test("Zurück-Taste danach, und die Nummer ist inzwischen da: Die Seite zeigt sie ohne Neuladen", async () => {
    await visit({ ...NOT_SIGNED_IN_YET, checkout: ALREADY_PAID, returnPage: STAYS_ON_PAGE }, async ({ tab, answerWith }) => {
      await leaveViaCheckAgain(tab);
      answerWith({ state: customer({ planSlug: "starter" }), billingStatus: PAID });
      await tab.evaluate(RESTORED_FROM_CACHE);
      await shownNumber(tab);
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    });
  });

  for (const [search, plans] of [
    [PENDING, ["starter"]],
    ["?sub=pending&tarif=business", ["business"]],
    ["?sub=pending", KNOWN_PLANS],
    ["?sub=pending&tarif=unbekannt", KNOWN_PLANS],
  ]) {
    test(`„${search}“: „Noch einmal prüfen“ fragt mit ${plans.join(" oder ")}, und ist der Kauf fertig, geht der Browser auf die Rückkehr`, async () => {
      await visit({ ...NOT_SIGNED_IN_YET, search, checkout: ALREADY_PAID }, async ({ tab, orders }) => {
        await shownMessageLike(tab, /Zahlung ist da/i);
        await pressWithKeyboard(tab, /^Noch einmal prüfen$/);
        await tab.until("Der Browser geht auf die Rückkehr", `location.href === ${JSON.stringify(RETURN_URL)}`);
        assert.equal(orders.length, 1);
        const [{ method, body }] = orders;
        assert.equal(method, "POST");
        assert.ok(plans.includes(body.plan), `Der Server nimmt nur bekannte Tarife an, bekommen hat er „${body.plan}“`);
        assert.equal(body.sprache, "de");
      });
    });
  }

  for (const [what, checkout] of [
    ["eine neue Kasse", checkoutReady()],
    ["401", ANONYMOUS],
    ["subscription_exists", json(HTTP.conflict, { error: "subscription_exists", zustand: null })],
    ["429", json(HTTP.tooMany, { error: "too_many_requests" })],
    ["502", json(HTTP.badGateway, { error: "billing_unavailable" })],
    ["keine Antwort", NO_ANSWER],
  ]) {
    test(`„Noch einmal prüfen“ bringt ${what}: Der Text bleibt und verweist auf Anmelden und Kontakt, kein Kauf, und der Knopf geht weiter`, async () => {
      await visit({ ...NOT_SIGNED_IN_YET, checkout }, async ({ tab, answerWith }) => {
        await shownMessageLike(tab, /Zahlung ist da/i);
        await click(tab, /^Noch einmal prüfen$/);
        const seen = await look(tab, "Der Verweis zur Anmeldung steht da, und der Knopf ist wieder frei", `${SIGN_IN_LINK} && ${visibleControl(/^Noch einmal prüfen$/)}?.disabled === false`);
        assert.match(seen.text, /Zahlung ist da/i);
        assertMessageWithContact(seen);
        assertNoInvitationToBuy(seen);
        assert.deepEqual(tab.foreign, [], "Die Seite lädt Stripe, obwohl hier nicht bezahlt wird");

        answerWith({ checkout: ALREADY_PAID });
        await click(tab, /^Noch einmal prüfen$/);
        await tab.until("Der Browser geht auf die Rückkehr", `location.href === ${JSON.stringify(RETURN_URL)}`);
      });
    });
  }
});

const VIEWS = [
  { what: "Nummer da", given: { state: correctable({ accountEmail: LONG_EMAIL }) }, reach: shownNumber },
  { what: "Nummer da, Zahlung offen", given: { state: PAYMENT_OPEN, billingStatus: PAYMENT_RUNNING }, reach: (tab) => shownPattern(tab, PAYMENT_IS_OPEN) },
  { what: "Zahlung offen, keine Nummer", given: { state: PAYMENT_OPEN_WITHOUT_NUMBER, billingStatus: PAYMENT_RUNNING }, reach: (tab) => shownPattern(tab, PAYMENT_IS_OPEN) },
  {
    what: "E-Mail ändern, Adresse vergeben",
    given: { state: correctable({ accountEmail: LONG_EMAIL }), changeEmail: json(HTTP.conflict, { error: "account_exists" }) },
    async reach(tab) {
      await shownNumber(tab);
      await click(tab, /^(?:Ändern|Change)$/);
      await enterEmail(tab, OTHER_EMAIL);
      await click(tab, /^(?:Speichern|Save)$/);
      await shownMessageLike(tab, /schon ein Konto|already.*account|account.*already/i);
    },
  },
  { what: "Nummer wird eingerichtet", given: { state: customer({ numberStatus: "provisioning" }) }, reach: (tab) => shownPattern(tab, /wird eingerichtet|being set up/i) },
  { what: "Einrichtung gesperrt", given: { state: customer({ numberStatus: "blocked" }) }, reach: (tab) => shownMessageLike(tab, /Nummer|Einrichtung|number|setup/i) },
  { what: "Bezahlt, noch nicht angemeldet", given: NOT_SIGNED_IN_YET, reach: (tab) => shownMessageLike(tab, /Zahlung|payment/i) },
  { what: "Zahlung läuft noch", given: { search: PENDING, state: NOT_ACTIVATED, billingStatus: PAYMENT_RUNNING }, reach: (tab) => shownMessageLike(tab, /Zahlung|payment/i) },
  { what: "Zurück von der Zahlung, Abo beendet", given: { search: PENDING, state: NOT_ACTIVATED, billingStatus: SUBSCRIPTION_ENDED }, reach: (tab) => shownMessageLike(tab, NO_SUBSCRIPTION) },
  { what: "Nicht angemeldet", given: { state: ANONYMOUS }, reach: (tab) => look(tab, "Der Verweis zur Anmeldung steht da", `Boolean(${visibleControl(/anmelden|sign in/i)})`) },
];
const SAME_IN_BOTH_LANGUAGES = [NUMBER_SHOWN, EMAIL, LONG_EMAIL, "Hermes", "by Sundartha", "Starter", "Pro", "kontakt@sundartha.com"];

function assertTranslated(german, english) {
  const words = ({ texts, spoken, title }) => [title, ...spoken, ...texts.map(({ text }) => text)].filter((text) => /\p{L}/u.test(text));
  const inEnglish = new Set(words(english));
  const same = words(german).filter((text) => inEnglish.has(text) && !SAME_IN_BOTH_LANGUAGES.includes(text));
  assert.deepEqual(same, [], "Diese Texte stehen auf Deutsch und Englisch gleich da, sind also nicht übersetzt");
}

describe("/neu/app/nummer: Lesbar und bedienbar auf Handy und Desktop, Deutsch und Englisch", { skip: SKIP }, () => {
  for (const { what, given, reach } of VIEWS) {
    test(`${what}: Kein Text ist abgeschnitten, blass oder unübersetzt, und die Seite fragt nichts Fremdes an`, async () => {
      const seen = {};
      for (const { size, lang } of [{ size: PHONE, lang: "de" }, { size: PHONE, lang: "en" }, { size: DESKTOP, lang: "de" }]) {
        await visit({ ...given, size, lang }, async ({ tab }) => {
          await reach(tab);
          await tab.settle();
          const where = `${what}, ${size.width} px, ${lang}`;
          assertContrast(await tab.evaluate(inMain("textLooks()")), where);
          seen[lang] = await tab.evaluate(inMain("whatIsShown()"));
          assertReadable(seen[lang], where);
          assert.equal((await tab.evaluate(SHOWN)).noindex, "noindex", "Die Seite trägt kein noindex");
          assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Inhaltsrichtlinie");
          assert.deepEqual(tab.foreign, [], "Die Seite fragt einen fremden Ursprung an");
        });
      }
      assertTranslated(seen.de, seen.en);
    });
  }

  test("Auf dem Handy sind Knöpfe und E-Mail-Feld groß genug zum Tippen", async () => {
    await visit({ size: PHONE, state: correctable() }, async ({ tab }) => {
      await shownNumber(tab);
      const heightOf = (element) => tab.evaluate(`Math.round(${element}?.getBoundingClientRect().height ?? 0)`);
      for (const pattern of [/^Kopieren$/, /^Assistenten verbinden$/]) {
        const height = await heightOf(visibleControl(pattern));
        assert.ok(height >= SMALLEST_TOUCH_HEIGHT, `${pattern} ist nur ${height} px hoch, nötig sind ${SMALLEST_TOUCH_HEIGHT} px`);
      }
      await click(tab, /^Ändern$/);
      await tab.until("Das Feld für die E-Mail ist da", `Boolean(${EMAIL_FIELD})`);
      const height = await heightOf(EMAIL_FIELD);
      assert.ok(height >= SMALLEST_TOUCH_HEIGHT, `Das E-Mail-Feld ist nur ${height} px hoch, nötig sind ${SMALLEST_TOUCH_HEIGHT} px`);
      const font = await tab.evaluate(`parseFloat(getComputedStyle(${EMAIL_FIELD}).fontSize)`);
      assert.ok(font >= MIN_FIELD_FONT_PX, `Bei ${font} px Schrift vergrößert das iPhone die Seite beim Tippen, nötig sind ${MIN_FIELD_FONT_PX} px`);
    });
  });

  test("Quer gehaltenes Handy mit Kamera-Aussparung: Kein Text liegt darunter", async () => {
    await visit({ size: PHONE_SIDEWAYS, cutout: CAMERA_CUTOUT_PX, state: correctable({ accountEmail: LONG_EMAIL }) }, async ({ tab }) => {
      await shownNumber(tab);
      assertClearOfCutout(await tab.evaluate(inMain("whatIsShown()")), { path: PAGE, cutout: CAMERA_CUTOUT_PX });
    });
  });

  test("Mit der Tabulatortaste ist jedes Bedienelement erreichbar und sieht mit Fokus anders aus als ohne", async () => {
    await visit({ state: correctable() }, async ({ tab }) => {
      await shownNumber(tab);
      await assertEveryControlShowsFocus(tab);
    });
  });

  test("Bei abgeschalteten Bewegungen läuft keine Animation", async () => {
    await visit({ reducedMotion: true }, async ({ tab }) => {
      await shownNumber(tab);
      assert.deepEqual(await tab.motions(), []);
    });
  });
});

describe("/neu/app/nummer: Kontrastdesign von Windows", { skip: SKIP }, () => {
  for (const [what, contrastTheme] of [["helles", "light"], ["dunkles", "dark"]]) {
    test(`${what} Design: Das E-Mail-Feld und die Hauptknöpfe haben einen sichtbaren Rand`, async () => {
      const faint = [];
      await visit({ contrastTheme, state: correctable() }, async ({ tab }) => {
        await shownNumber(tab);
        await click(tab, /^Ändern$/);
        await tab.until("Das Feld für die E-Mail ist da", `Boolean(${EMAIL_FIELD})`);
        await tab.evaluate("document.activeElement.blur()");
        faint.push(...(await faintEdges(tab, { "E-Mail": EMAIL_FIELD, "Assistenten verbinden": visibleControl(/^Assistenten verbinden$/) })));
      });
      await visit({ ...NOT_SIGNED_IN_YET, contrastTheme }, async ({ tab }) => {
        await shownMessageLike(tab, /Zahlung ist da/i);
        faint.push(...(await faintEdges(tab, { "Noch einmal prüfen": visibleControl(/^Noch einmal prüfen$/) })));
      });
      assert.deepEqual(faint, [], `Im Kontrastdesign nicht zu erkennen, nötig ${MIN_SHAPE_CONTRAST}:1`);
    });
  }
});

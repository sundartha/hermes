import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import {
  ANONYMOUS, DONE, HTTP, PAID_INVOICES, PAYMENT_OPEN, PLAN_PRICES, SKIP,
  accountMatching, json, paymentPage, runningSubscription, upgradePreview,
} from "./bezahlseite.js";
import { NO_SHEET } from "./neuer-kundenbereich-blatt.js";
import { CARD_TEXT, DESKTOP, IN_PAGE, PHONE, TAB_AND_CLOCK, assertTranslated, cardSays, clickLanguage, comeBackAfterAMinute, lookWhen, planLineBecomes } from "./neuer-kundenbereich-im-browser.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";
import { STRIPE_JS, seenByStripe } from "./stripe-attrappe.js";

const PAGE = "/app";
const BROWSER_LANGUAGE = Object.freeze({ de: "de-DE", en: "en-US" });
const SETUP_ID = "seti_attrappe";
const SETUP_SECRET = `${SETUP_ID}_secret_attrappe`;
const PRORATION_DATE = 1_799_000_123;
const DIFFERENCE_CENTS = 355;
const FIRST_CHECK_MS = 3000;
const MINUTES = Object.freeze({ included: 30, left: 11, percentLeft: "37" });

const OPENER = /^(?:Verwalten|Klären|Manage|Resolve)$/;
const OPEN_CANCEL = /^Verträge hier kündigen$/;
const CANCEL_NOW = /^Jetzt kündigen$/;
const TO_PRO = /^Jetzt für\s3,55\s€\szu Pro wechseln$/;
const CHANGE_METHOD = /^(?:Zahlungsmittel )?ändern$/i;
const SAVE_METHOD = /^(?:Zahlungsmittel )?speichern$/i;
const PRO_IS_VALID = /Pro gilt jetzt/i;

const EXPIRED = "Deine Anmeldung ist abgelaufen";
const CANCELLATION_NOT_SAVED = /Kündigung ist nicht gespeichert/i;
const UNCLEAR = /nicht eindeutig zuordnen/i;
const NO_CALLS_UNTIL_PAID = /(?:telefoniert|ruft).{0,40}(?:nicht|niemand)/i;
const PURCHASE = /zahlungspflichtig|Konto anlegen/i;

const STRIPE_SHADOW_PX = 4;
const OLD_CARD = "4242";
const CARD_CHANGED_ELSEWHERE = "1881";
const cardEnding = (last4) => ({ id: `pm_${last4}`, type: "card", last4 });

const PRO = Object.freeze({ planSlug: "business", priceCents: 999, nextCharge: { amountCents: 1189, currency: "eur", at: 1_800_000_000 } });
const UNAVAILABLE = json(HTTP.badGateway, { error: "billing_unavailable" });

const inPage = (expression) => `(() => { ${IN_PAGE};
  const sheet = [...document.querySelectorAll("dialog[open]")].find(isShown) ?? null;
  const inSheet = (selector) => (sheet ? [...sheet.querySelectorAll(selector)].filter(isShown) : []);
  const button = (pattern) => inSheet("button").find((one) => !one.matches(":disabled") && pattern.test(oneLine(one.innerText)));
  const opener = [...document.querySelectorAll("aside button")].find((one) => isShown(one) && ${OPENER}.test(oneLine(one.innerText)));
  return ${expression};
})()`;
const WINDOW = inPage(`sheet && {
  text: oneLine(sheet.innerText),
  messages: inSheet('[role="alert"], [role="status"], [aria-live]').map((one) => oneLine(one.innerText)).filter(Boolean),
  links: inSheet("a[href]").map(({ href }) => href),
  stripeFields: inSheet("iframe").length,
}`);
const PAGE_TEXT = inPage(`shownTexts().join(" ")`);
const STRIPE_FIELD_SHOWN = inPage(`inSheet("iframe").length === 1`);
const SIDES_IN_WINDOW = inPage(`(() => {
  const sides = (one, shadowPx) => {
    const { left, right } = one.getBoundingClientRect();
    return { left: Math.round(left + shadowPx), right: Math.round(right - shadowPx) };
  };
  const [frame] = inSheet("iframe");
  return { paymentField: sides(frame, ${STRIPE_SHADOW_PX}), heading: sides(frame.closest("section").querySelector("h3"), 0) };
})()`);
const windowSays = (text) => inPage(`Boolean(sheet) && oneLine(sheet.innerText).includes(${JSON.stringify(text)})`);
const windowMatches = (pattern) => inPage(`Boolean(sheet) && ${pattern}.test(oneLine(sheet.innerText))`);
const messageMatches = (pattern) => inPage(`inSheet('[role="alert"], [role="status"], [aria-live]').some((one) => ${pattern}.test(oneLine(one.innerText)))`);
const isUsable = (pattern) => inPage(`Boolean(button(${pattern}))`);
const EVERYTHING_IN_DOCUMENT = `document.body.textContent + [...document.querySelectorAll("a[href]")].map(({ href }) => href.replace(location.origin, "")).join(" ")`;

const visitPage = paymentPage();

async function withSubscription(given, check, { lang = "de", size = DESKTOP, talkTime, beforeScripts, ...answers } = {}) {
  let current = runningSubscription(given);
  const serverSays = (reply) => {
    current = reply;
  };
  const becomes = (next) => () => {
    serverSays(runningSubscription(next));
    return DONE;
  };
  const signedIn = { subscription: () => current, state: (language) => accountMatching(current, language, { includedMinutes: MINUTES.included, remainingMinutes: MINUTES.left, ...talkTime }) };
  const visitor = {
    page: PAGE,
    size,
    beforeScripts,
    browserLanguage: BROWSER_LANGUAGE[lang],
    ...signedIn,
    plans: PLAN_PRICES,
    preview: upgradePreview(DIFFERENCE_CENTS, PRORATION_DATE),
    setup: json(HTTP.ok, { clientSecret: SETUP_SECRET }),
    ...answers,
  };
  await visitPage(visitor, (visit) => check({ ...visit, serverSays, becomes }));
}

async function openWindow(tab) {
  await tab.until("In der Karte steht der Knopf „Verwalten“ oder „Klären“", inPage("Boolean(opener)"));
  await tab.settle();
  await tab.evaluate(inPage("(opener.focus(), opener.click())"));
  await tab.until("Das Abo-Fenster ist offen", inPage("Boolean(sheet)"));
  await tab.settle();
}

async function openSubscription(tab) {
  await openWindow(tab);
  await tab.until("Das Fenster zeigt das Abo", windowMatches(/€/));
  await tab.settle();
}

async function press(tab, pattern) {
  await tab.until(`Im Fenster lässt sich ${pattern} drücken`, isUsable(pattern));
  await tab.settle();
  await tab.evaluate(inPage(`button(${pattern})?.focus()`));
  assert.ok(await tab.evaluate(inPage(`Boolean(button(${pattern})) && button(${pattern}) === document.activeElement`)), `${pattern} nimmt den Fokus nicht an`);
  await tab.press("Enter");
}

async function openStripeField(tab) {
  await openSubscription(tab);
  await press(tab, CHANGE_METHOD);
  await tab.until("Das Zahlungsfeld von Stripe steht im Fenster", STRIPE_FIELD_SHOWN);
  await tab.until("Speichern geht", isUsable(SAVE_METHOD));
}

async function look(tab, what, condition) {
  await tab.until(what, condition);
  await tab.settle();
  return tab.evaluate(WINDOW);
}

const cardShows = (tab, text) => tab.until(`„${text}“ steht in der Karte`, cardSays(text));
const linksToCancelPage = ({ links }) => links.some((href) => new URL(href).pathname === "/kuendigen/");
const linksToContact = ({ links }) => links.some((href) => href.startsWith("mailto:kontakt@sundartha.com"));

function contentTests() {
  test("Auf dem Handy öffnet „Verwalten“ das Fenster auf /app mit Tarif, Preis, nächster Abbuchung, Zahlungsmittel, Rechnungen mit PDF und dem Weg zum Kündigen", async () => {
    await withSubscription({ ...PRO, invoices: PAID_INVOICES }, async ({ tab, orders }) => {
      await openSubscription(tab);
      const seen = await tab.evaluate(WINDOW);
      for (const text of ["Pro", "9,99 €", "15. Januar", "11,89 €", OLD_CARD, "15. Dezember 2026", "6,12 €", "15. November 2026", "8,31 €"]) {
        assert.ok(seen.text.includes(text), `Im Fenster fehlt „${text}“ (gesehen: ${seen.text})`);
      }
      assert.deepEqual(seen.links.filter((href) => href.startsWith("https://pay.stripe.test/")), PAID_INVOICES.map(({ pdfUrl }) => pdfUrl));
      assert.ok(await tab.evaluate(isUsable(OPEN_CANCEL)), "„Verträge hier kündigen“ fehlt im Fenster");
      assert.doesNotMatch(seen.text, /undefined|null|NaN|Invalid|1970|\{\w+\}/, "Statt einer Angabe steht ein Platzhalter da");
      assert.doesNotMatch(seen.text, PURCHASE, "Ein Kunde mit Abo wird zu einem zweiten Kauf eingeladen");
      assert.equal(await tab.evaluate("location.pathname"), PAGE);
      assert.deepEqual(orders, []);
      assert.ok(!tab.requests.includes(STRIPE_JS), "Stripe.js lädt, bevor der Kunde sein Zahlungsmittel ändern will");
      assert.deepEqual(await tab.violations(), []);
      assert.deepEqual(tab.scriptErrors, []);
    }, { size: PHONE });
  });

  test("Karte und Fenster nennen für die Gesprächszeit nie zwei verschiedene Prozentzahlen", async () => {
    await withSubscription({}, async ({ tab }) => {
      await openSubscription(tab);
      const percentages = [...(await tab.evaluate(PAGE_TEXT)).matchAll(/(\d+)\s?%/g)].map(([, number]) => number);
      assert.deepEqual([...new Set(percentages)], [MINUTES.percentLeft]);
    });
  });

  test("Zahlung offen, „Klären“: Das Fenster nennt den offenen Betrag, bietet ein anderes Zahlungsmittel an und sagt, dass Hermes bis dahin nicht telefoniert", async () => {
    await withSubscription(PAYMENT_OPEN, async ({ tab }) => {
      await cardShows(tab, "Klären");
      await openSubscription(tab);
      const { text } = await tab.evaluate(WINDOW);
      assert.ok(text.includes("6,12 €"), `Der offene Betrag fehlt (gesehen: ${text})`);
      assert.match(text, NO_CALLS_UNTIL_PAID);
      assert.ok(await tab.evaluate(isUsable(CHANGE_METHOD)), "Das Zahlungsmittel lässt sich nicht ändern");
      assert.ok(await tab.evaluate(isUsable(OPEN_CANCEL)), "Mit offener Zahlung lässt sich nicht kündigen");
    });
  });

  test("Nach dem Sprachwechsel steht auch im Fenster kein englischer Text mehr", async () => {
    await withSubscription({ ...PRO, invoices: PAID_INVOICES }, async ({ tab }) => {
      await openSubscription(tab);
      const english = await lookWhen(tab, "Die Seite ist englisch", `document.documentElement.lang === "en"`);
      await tab.press("Escape");
      await tab.until("Das Fenster ist zu", NO_SHEET);
      await tab.evaluate(clickLanguage("DE"));
      await cardShows(tab, "Verwalten");
      await openSubscription(tab);
      const german = await lookWhen(tab, "Der deutsche Weg zum Kündigen steht im Fenster", isUsable(OPEN_CANCEL));
      assertTranslated(german, english, ["PDF", "kontakt@sundartha.com", "Hermes Pro", "Hermes Starter"]);
    }, { lang: "en" });
  });
}

function cancelTests() {
  test("Scheitert die Kündigung, sagt das Fenster es, und die Karte behauptet kein Ende", async () => {
    await withSubscription({}, async ({ tab }) => {
      await openSubscription(tab);
      await press(tab, OPEN_CANCEL);
      await press(tab, CANCEL_NOW);
      await look(tab, "Die Meldung steht im Fenster", messageMatches(CANCELLATION_NOT_SAVED));
      await planLineBecomes(tab, "Starter");
      const card = await tab.evaluate(CARD_TEXT);
      assert.ok(!card.includes("Endet"), `Die Karte passt nicht zum laufenden Abo (gesehen: ${card})`);
    }, { cancel: UNAVAILABLE });
  });

  test("Schließt der Kunde das Fenster, während die Kündigung noch läuft, erfährt er trotzdem, dass sie gescheitert ist", async () => {
    const { promise: cancelAnswered, resolve: answerCancel } = Promise.withResolvers();
    const { promise: cancelArrived, resolve: noteArrival } = Promise.withResolvers();
    const cancel = () => {
      noteArrival();
      return cancelAnswered;
    };
    await withSubscription({}, async ({ tab }) => {
      await openSubscription(tab);
      await press(tab, OPEN_CANCEL);
      await press(tab, CANCEL_NOW);
      await cancelArrived;
      await tab.press("Escape");
      answerCancel(UNAVAILABLE);
      await tab.until("Die Seite sagt, dass die Kündigung nicht gespeichert ist", inPage(`${CANCELLATION_NOT_SAVED}.test(shownTexts().join(" "))`));
    }, { cancel });
  });
}

function changeTests() {
  test("Zu Pro wechseln: Genau ein Auftrag geht hinaus, die Meldung steht im Fenster, und die Karte zeigt „Pro“ ohne Neuladen", async () => {
    await withSubscription({}, async ({ tab, upgradeRequests, answerWith, becomes }) => {
      answerWith({ upgrade: becomes(PRO) });
      await openSubscription(tab);
      const loads = tab.loads();
      await press(tab, TO_PRO);
      await look(tab, "Die Meldung steht im Fenster", messageMatches(PRO_IS_VALID));
      await planLineBecomes(tab, "Pro");
      assert.deepEqual(upgradeRequests.map(({ body }) => body), [{ plan: "business", prorationDate: PRORATION_DATE, creditCents: 0, liftsCancellation: false }]);
      assert.equal(tab.loads(), loads, "Die Seite wurde neu geladen");
    });
  });

  test("Zu Pro, die Zahlung geht erst etwas später durch: Danach zeigt auch die Karte Pro, ohne Neuladen", { timeout: ZEITGRENZE_MS }, async () => {
    await withSubscription({}, async ({ tab, serverSays }) => {
      await openSubscription(tab);
      await press(tab, TO_PRO);
      await look(tab, "Das Fenster sagt, dass die Zahlung noch läuft", messageMatches(/Zahlung läuft noch/i));
      const loads = tab.loads();
      serverSays(runningSubscription(PRO));
      await uhrVorstellen(tab, FIRST_CHECK_MS);
      await look(tab, "Das Fenster sagt, dass Pro gilt", messageMatches(PRO_IS_VALID));
      await planLineBecomes(tab, "Pro");
      assert.equal(tab.loads(), loads, "Die Seite wurde neu geladen");
    }, { testuhr: true, upgrade: json(HTTP.ok, { status: "processing" }) });
  });
}

function paymentMethodTests() {
  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px, Zahlungsmittel ändern: Das Kartenfeld von Stripe füllt im Fenster dieselbe Breite wie die Überschrift darüber`, async () => {
      await withSubscription({}, async ({ tab }) => {
        await openStripeField(tab);
        const { paymentField, heading } = await tab.evaluate(SIDES_IN_WINDOW);
        assert.deepEqual(paymentField, heading, "Kanten des Kartenfelds gegen Kanten der Überschrift");
      }, { size });
    });
  }
}

function expiredSessionTests() {
  test("Läuft die Anmeldung bei offenem Fenster ab, geht es zu, und Zahlungsmittel und Rechnungen stehen auch unsichtbar nicht mehr im Dokument", async () => {
    await withSubscription({ invoices: PAID_INVOICES }, async ({ tab, serverSays }) => {
      await openSubscription(tab);
      serverSays(ANONYMOUS);
      await comeBackAfterAMinute(tab);
      await tab.until(`„${EXPIRED}“ steht da, und kein Fenster liegt darüber`, `${NO_SHEET} && ${inPage(`shownTexts().join(" ").includes(${JSON.stringify(EXPIRED)})`)}`);
      assert.doesNotMatch(await tab.evaluate(EVERYTHING_IN_DOCUMENT), /4242|6,12|pay\.stripe\.test/);
    }, { beforeScripts: [TAB_AND_CLOCK] });
  });
}

function closingTests() {
  test("Fenster mit offenem Stripe-Feld schließen: Nichts wird gespeichert, erneutes Öffnen zeigt den frischen Stand ohne Feld, und Ändern geht wieder", async () => {
    await withSubscription({}, async ({ tab, serverSays, methodRequests }) => {
      await openStripeField(tab);
      await tab.press("Escape");
      await tab.until("Das Fenster ist zu", NO_SHEET);
      await tab.until("Der Fokus steht wieder auf dem Knopf in der Karte", inPage("Boolean(opener) && opener === document.activeElement"));
      assert.deepEqual((await seenByStripe(tab)).setupConfirmations, []);
      serverSays(runningSubscription({ paymentMethod: cardEnding(CARD_CHANGED_ELSEWHERE) }));
      await openWindow(tab);
      const seen = await look(tab, "Das Fenster zeigt den frischen Stand", windowSays(CARD_CHANGED_ELSEWHERE));
      assert.equal(seen.stripeFields, 0, "Das alte Zahlungsfeld steht noch da");
      await press(tab, CHANGE_METHOD);
      await tab.until("Das Zahlungsfeld von Stripe steht wieder da", STRIPE_FIELD_SHOWN);
      assert.deepEqual(methodRequests, []);
    }, { size: PHONE });
  });

  test("Kommt der Kunde aus seiner Bank-App zurück und die Seite holt einen neuen Stand, bleiben Fenster und Stripe-Feld offen", async () => {
    const talkTime = { remainingMinutes: MINUTES.left };
    await withSubscription({}, async ({ tab }) => {
      await openStripeField(tab);
      talkTime.remainingMinutes = 0;
      await comeBackAfterAMinute(tab);
      await cardShows(tab, "0 %");
      await tab.settle();
      assert.ok(await tab.evaluate(STRIPE_FIELD_SHOWN), "Das Zahlungsfeld ist weg");
    }, { talkTime, beforeScripts: [TAB_AND_CLOCK] });
  });
}

function failureTests() {
  test("Der Server kann das Abo nicht zuordnen: Das Fenster sagt es, nennt den Kontakt und führt zu /kuendigen/, ohne etwas zu verkaufen", async () => {
    await withSubscription({}, async ({ tab, orders }) => {
      await openWindow(tab);
      const seen = await look(tab, `Das Fenster sagt ${UNCLEAR}`, windowMatches(UNCLEAR));
      assert.ok(linksToContact(seen), "Der Kontakt fehlt");
      assert.ok(linksToCancelPage(seen), "Der Weg zu /kuendigen/ fehlt");
      assert.doesNotMatch(seen.text, PURCHASE);
      assert.deepEqual(orders, []);
    }, { subscription: json(HTTP.conflict, { error: "subscription_unclear" }) });
  });
}

describe("Kundenbereich /app: Das Abo öffnet im Fenster", { skip: SKIP }, () => {
  contentTests();
  cancelTests();
  changeTests();
  paymentMethodTests();
  expiredSessionTests();
  closingTests();
  failureTests();
});

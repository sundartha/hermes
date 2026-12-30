import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  ANONYMOUS,
  CLIENT_SECRET,
  DESKTOP,
  HTTP,
  OTHERS_GET_US_NUMBER,
  PHONE,
  PUBLISHABLE_KEY,
  SHOWN,
  SKIP,
  STARTER,
  STARTER_EN,
  WITHOUT_SUBSCRIPTION,
  assertAmounts,
  assertMessageWithContact,
  assertNoOrder,
  inOneLine,
  json,
  monthItem,
  paymentPage,
  sessionOf,
  setupItem,
  shownMessage,
  shownOrder,
} from "./bezahlseite.js";
import { PLAN_CATALOG, formatPlanPrice } from "../src/lib/plans.js";
import { NO_ANSWER, UNKNOWN_ADDRESS } from "./neue-seite-im-browser.js";
import { STRIPE_JS, TAX_READY, amount, changeAtStripe, seenByStripe, stripeSession } from "./stripe-attrappe.js";

const PAGE_WITHOUT_ORDER = UNKNOWN_ADDRESS;
const FOREIGN_SCRIPT = "https://fremd.example/skript.js";
const MOST_TAB_STOPS = 30;

const PLUS = { month: amount("8,11 €"), setup: amount("2,22 €"), today: amount("10,33 €") };
const PRO = { month: amount("10,31 €"), setup: amount("2,22 €"), today: amount("12,53 €") };
const PUBLIC_SITES = ["https://sundartha.com", "https://app.sundartha.com"];
const visit = paymentPage();

const TALK_TIME = `document.querySelector(".menge").innerText.replace(/\\s+/g, " ").trim()`;
const TALK_TIME_BARS = `[...document.querySelectorAll(".menge .balken i")].map((bar) => getComputedStyle(bar).backgroundColor === "rgba(0, 0, 0, 0)" ? "leer" : "voll")`;

const leadsToPrices = ({ href }) => /^#(?:preise|pricing)$/.test(new URL(href).hash) || new URL(href).pathname === "/preise";

function pricesInWindow(prices) {
  const texts = [...document.querySelectorAll("body *")].filter((element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim()));
  const inWindow = texts.filter((element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.top >= 0 && box.bottom <= innerHeight;
  });
  return prices.some((price) => inWindow.some((element) => element.innerText.includes(price)));
}

describe("/app/bezahlen: Bestellung mit Tarif und Beträgen", { skip: SKIP }, () => {
  for (const { search, name, plan, others, amounts } of [
    { search: "?tarif=starter", name: "Starter", plan: "starter", others: /\b(?:Plus|Pro)\b/, amounts: STARTER },
    { search: "?tarif=plus", name: "Plus", plan: "plus", others: /\b(?:Starter|Pro)\b/, amounts: PLUS },
    { search: "?tarif=business", name: "Pro", plan: "business", others: /\b(?:Starter|Plus)\b/, amounts: PRO },
    { search: "", name: "Plus", plan: "plus", others: /\b(?:Starter|Pro)\b/, amounts: PLUS },
    { search: "?tarif=gibtsnicht", name: "Plus", plan: "plus", others: /\b(?:Starter|Pro)\b/, amounts: PLUS },
  ]) {
    test(`Besucher ohne Anmeldung, Adresse „${search}“: ${name} mit den Beträgen der Stripe-Sitzung und dem Zahlungsfeld, ohne Tarifumschalter`, async () => {
      await visit({ search, session: sessionOf(amounts) }, async ({ tab, orders }) => {
        const seen = await shownOrder(tab);
        assertAmounts(seen, amounts);
        assert.match(seen.title, new RegExp(`\\b${name}\\b`), "Die Überschrift nennt den Tarif");
        assert.doesNotMatch(seen.title, others, "Die Überschrift nennt einen anderen Tarif");
        assert.deepEqual(seen.choices.filter((choice) => /\b(?:starter|plus|pro|business)\b/i.test(choice)), [], "Der Tarif steht fest, es gibt keinen Umschalter");
        assert.deepEqual(orders, [{ method: "POST", body: { plan, sprache: "de" } }], "Beim Server wird genau eine Sitzung für diesen Tarif bestellt");
        const { keys, clientSecrets } = await seenByStripe(tab);
        assert.deepEqual({ keys, clientSecrets }, { keys: [PUBLISHABLE_KEY], clientSecrets: [CLIENT_SECRET] }, "Stripe bekommt Schlüssel und Sitzung vom Server");
      });
    });
  }

  test("Angemeldeter Kunde ohne Abo sieht dieselbe Bestellung", async () => {
    await visit({ search: "?tarif=starter", subscription: WITHOUT_SUBSCRIPTION }, async ({ tab }) => {
      const seen = await shownOrder(tab);
      assertAmounts(seen, STARTER);
      assert.match(seen.title, /\bStarter\b/);
    });
  });

  test("Englischer Browser auf dem Handy (320 px): Bestellung auf Englisch mit dem Hinweis zum Land der Nummer, nichts ragt über den Rand", async () => {
    await visit({ search: "?tarif=starter", size: PHONE, browserLanguage: "en-US", session: sessionOf(STARTER_EN) }, async ({ tab, orders }) => {
      const seen = await shownOrder(tab);
      assertAmounts(seen, STARTER_EN, "en");
      assert.equal(seen.lang, "en");
      assert.equal(orders[0].body.sprache, "en", "Der Server legt die Sitzung auf Englisch an");
      assert.match(seen.text, OTHERS_GET_US_NUMBER.en, "Der Hinweis zum Land der Nummer fehlt");
      assert.ok(seen.overflow <= 0, `waagrechter Überlauf von ${seen.overflow} px`);
    });
  });

  test("Deutsch auf dem Handy (320 px): Der Hinweis zum Land der Nummer steht da, und nichts ragt über den Rand", async () => {
    await visit({ size: PHONE, session: sessionOf(PRO) }, async ({ tab }) => {
      const seen = await shownOrder(tab);
      assert.equal(seen.lang, "de");
      assert.match(seen.text, OTHERS_GET_US_NUMBER.de, "Der Hinweis zum Land der Nummer fehlt");
      assert.ok(seen.overflow <= 0, `waagrechter Überlauf von ${seen.overflow} px`);
    });
  });

  test("Kommt Steuer obendrauf, stehen Monat und Setup mit Steuer da und ergeben den Betrag für heute", async () => {
    const session = stripeSession(
      [
        setupItem(amount("2,00 €"), { tax: amount("0,38 €"), gross: amount("2,38 €") }),
        monthItem(amount("5,00 €"), { tax: amount("0,95 €"), gross: amount("5,95 €") }),
      ],
      { subtotal: amount("7,00 €"), total: amount("8,33 €"), taxStatus: TAX_READY, taxExclusive: amount("1,33 €") },
    );
    await visit({ search: "?tarif=starter", session }, async ({ tab }) => {
      assertAmounts(await shownOrder(tab), { month: amount("5,95 €"), setup: amount("2,38 €"), today: amount("8,33 €") });
    });
  });

  test("Ändert Stripe die Beträge bei offener Seite, stehen die neuen da und die alten nicht mehr", async () => {
    await visit({ search: "?tarif=starter" }, async ({ tab }) => {
      assertAmounts(await shownOrder(tab), STARTER);
      const changed = { month: amount("5,15 €"), setup: amount("2,24 €"), today: amount("7,39 €") };
      await changeAtStripe(tab, sessionOf(changed));
      await tab.until("Der neue Betrag für heute steht da", `${SHOWN}.amounts.some(({ amount }) => amount === "7,39 €")`);
      const seen = await tab.evaluate(SHOWN);
      assertAmounts(seen, changed);
      for (const old of Object.values(STARTER)) assert.ok(!seen.text.includes(inOneLine(old)), `Der alte Betrag ${inOneLine(old)} steht noch da`);
      assert.equal(seen.paymentFields, 1, "Das Zahlungsfeld bleibt stehen");
    });
  });
});

describe("/app/bezahlen: Was der Tarif enthält und der Weg zurück", { skip: SKIP }, () => {
  for (const { lang, browserLanguage, size, tarif, sentence, filled } of [
    { lang: "de", browserLanguage: "de-DE", size: DESKTOP, tarif: "starter", sentence: "Gesprächszeit für jeden Monat", filled: "2 von 10" },
    { lang: "de", browserLanguage: "de-DE", size: DESKTOP, tarif: "plus", sentence: "2,5-mal so viel Gesprächszeit wie Starter, jeden Monat", filled: "5 von 10" },
    { lang: "en", browserLanguage: "en-US", size: PHONE, tarif: "business", sentence: "5 times as much talk time as Starter, every month", filled: "10 von 10" },
  ]) {
    test(`${lang}, ${size.width} px: Die Bestellung von ${tarif} sagt „${sentence}“, füllt ${filled} Balken und nennt keine Minutenzahl`, async () => {
      await visit({ search: `?tarif=${tarif}`, browserLanguage, size }, async ({ tab }) => {
        const { text } = await shownOrder(tab);
        assert.equal(await tab.evaluate(TALK_TIME), sentence);
        assert.doesNotMatch(text, /\d\s*(?:Minuten|minutes)/, "Die Bestellung nennt eine Minutenzahl");
        const bars = await tab.evaluate(TALK_TIME_BARS);
        assert.equal(`${bars.filter((bar) => bar === "voll").length} von ${bars.length}`, filled, "gefüllte Balken");
      });
    });
  }

  for (const { lang, browserLanguage, size, back } of [
    { lang: "de", browserLanguage: "de-DE", size: DESKTOP, back: /^Zurück zu den Preisen$/ },
    { lang: "en", browserLanguage: "en-US", size: PHONE, back: /^Back to pricing$/ },
  ]) {
    test(`${lang}, ${size.width} px: Wer den falschen Tarif gewählt hat, kommt mit einem Verweis zurück zu den Preisen der Startseite`, async () => {
      await visit({ search: "?tarif=starter", browserLanguage, size }, async ({ tab }) => {
        const { links } = await shownOrder(tab);
        const found = links.filter(({ text }) => back.test(text));
        assert.equal(found.length, 1, `Es gibt nicht genau einen Verweis ${back} (gesehen: ${links.map(({ text }) => text).join(" | ")})`);
        const target = new URL(found[0].href);
        const here = await tab.evaluate("location.origin");
        assert.ok([here, ...PUBLIC_SITES].includes(target.origin), `Der Verweis führt auf eine fremde Adresse: ${target}`);

        await tab.evaluate(`void location.assign(${JSON.stringify(target.pathname + target.search + target.hash)})`);
        const prices = PLAN_CATALOG.map(({ amountCents, currency }) => formatPlanPrice(amountCents, currency, lang).replace(/[^\d.,]/g, ""));
        await tab.until(`Unter ${target} stehen die Preise im Fenster`, `(${pricesInWindow})(${JSON.stringify(prices)})`);
      });
    });
  }
});

const { month, setup, today } = STARTER;
const UNCLEAR_SESSIONS = {
  "zwei Monatsposten": [monthItem(month), monthItem(month), setupItem(setup)],
  "zwei einmalige Posten": [monthItem(month), setupItem(setup), setupItem(setup)],
  "kein Monatsposten": [setupItem(setup)],
  "kein Setup-Posten": [monthItem(month)],
};

describe("/app/bezahlen: Beträge sind nicht sicher", { skip: SKIP }, () => {
  for (const [what, items] of Object.entries(UNCLEAR_SESSIONS)) {
    test(`Stripe-Sitzung mit Fehler (${what}): Meldung mit Kontakt statt Beträgen und Zahlungsfeld`, async () => {
      await visit({ search: "?tarif=starter", session: stripeSession(items, { total: today }) }, async ({ tab }) => {
        const seen = await shownMessage(tab);
        assertMessageWithContact(seen);
        assertNoOrder(seen);
      });
    });
  }

  test("Werden die Posten bei offener Seite uneindeutig, verschwinden Beträge und Zahlungsfeld, und eine Meldung mit Kontakt steht da", async () => {
    await visit({ search: "?tarif=starter" }, async ({ tab }) => {
      await shownOrder(tab);
      await changeAtStripe(tab, stripeSession(UNCLEAR_SESSIONS["zwei Monatsposten"], { total: today }));
      await tab.until("Das Zahlungsfeld ist weg", `${SHOWN}.paymentFields === 0`);
      const seen = await shownMessage(tab);
      assertMessageWithContact(seen);
      assertNoOrder(seen);
    });
  });

  for (const [what, checkout] of [
    ["401", json(HTTP.unauthorized, { error: "unauthorized" })],
    ["403", json(HTTP.forbidden, { error: "forbidden" })],
    ["502", json(HTTP.badGateway, { error: "billing_unavailable" })],
    ["503", json(HTTP.unavailable, { error: "publishable_key_unconfigured" })],
    ["keine Antwort", NO_ANSWER],
  ]) {
    test(`Der Server liefert keine Stripe-Sitzung (${what}): Meldung mit Kontakt, kein Zahlungsfeld`, async () => {
      await visit({ search: "?tarif=starter", checkout }, async ({ tab }) => {
        const seen = await shownMessage(tab);
        assertMessageWithContact(seen);
        assertNoOrder(seen);
      });
    });
  }
});

function assertNothingOrdered({ tab, orders }) {
  assert.deepEqual(orders, [], "Es wird trotzdem eine Stripe-Sitzung bestellt");
  assert.ok(!tab.requests.includes(STRIPE_JS), "Stripe.js wird ohne Zahlungsfeld geladen");
}

describe("/app/bezahlen: Stand des Abos entscheidet", { skip: SKIP }, () => {
  test("Bezahlt, aber das Konto gibt es schon: Nichts lädt zu einem zweiten Kauf ein, weder der Weg zu den Preisen noch „Konto anlegen“", async () => {
    await visit({ search: "?tarif=starter&sub=account_exists" }, async ({ tab }) => {
      await tab.until("Die Meldung steht da", `/schon ein Konto/i.test(${SHOWN}.messages.join(" "))`);
      const { links, text } = await tab.evaluate(SHOWN);
      assert.deepEqual(links.filter(leadsToPrices), []);
      assert.doesNotMatch(text, /Konto anlegen|verlängert sich/i);
    });
  });

  test("Ist unklar, welches Abo gilt, gibt es Kontakt und den Weg zum Kündigen, aber keine Bestellung", async () => {
    const subscription = json(HTTP.conflict, { error: "subscription_unclear" });
    await visit({ search: "?tarif=starter", subscription }, async ({ tab, orders }) => {
      const seen = await shownMessage(tab);
      assertMessageWithContact(seen);
      assert.ok(seen.links.some(({ href }) => new URL(href).pathname === "/kuendigen"), "Der Verweis auf /kuendigen fehlt");
      assertNoOrder(seen);
      assertNothingOrdered({ tab, orders });
    });
  });

  for (const [what, subscription] of [["500", json(HTTP.serverError, { error: "internal_error" })], ["502", json(HTTP.badGateway, { error: "billing_unavailable" })], ["keine Antwort", NO_ANSWER]]) {
    test(`Der Stand des Abos lässt sich nicht lesen (${what}): keine Bestellung, „Erneut versuchen“ geht mit der Tastatur und zeigt sie dann`, async () => {
      await visit({ search: "?tarif=starter", subscription }, async ({ tab, orders, answerWith }) => {
        const seen = await shownMessage(tab);
        assertNoOrder(seen);
        assertNothingOrdered({ tab, orders });
        assert.ok(seen.buttons.some((label) => /erneut/i.test(label)), `Kein Knopf „Erneut versuchen“ (gesehen: ${seen.buttons.join(" | ")})`);

        answerWith({ subscription: ANONYMOUS });
        const onRetry = `document.activeElement.matches("main button") && /erneut/i.test(document.activeElement.innerText)`;
        for (let stops = 0; stops < MOST_TAB_STOPS && !(await tab.evaluate(onRetry)); stops += 1) await tab.press("Tab");
        assert.ok(await tab.evaluate(onRetry), "„Erneut versuchen“ ist mit der Tabulatortaste nicht erreichbar");
        await tab.press("Enter");
        assertAmounts(await shownOrder(tab), STARTER);
      });
    });
  }
});

describe("/app/bezahlen: Stripe, Inhaltsrichtlinie und Rahmen", { skip: SKIP }, () => {
  test("Stripe lädt mit der Richtlinie der App ohne Verstoß, und die Seite fragt sonst keine fremde Adresse an", async () => {
    await visit({ search: "?tarif=starter" }, async ({ tab }) => {
      await shownOrder(tab);
      assert.ok(tab.requests.includes(STRIPE_JS), `Stripe.js kommt nicht von ${STRIPE_JS}`);
      assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy aus src/utils/middleware.ts");
      assert.deepEqual(tab.foreign, [], "Die Seite fragt außer Stripe einen fremden Ursprung an");
    });
  });

  test("Ein Skript von einer anderen fremden Adresse und ein Skript im HTML laufen nicht", async () => {
    await visit({ page: PAGE_WITHOUT_ORDER }, async ({ tab }) => {
      await tab.evaluate(`(() => {
        const foreign = document.createElement("script");
        foreign.src = ${JSON.stringify(FOREIGN_SCRIPT)};
        const inline = document.createElement("script");
        inline.textContent = "window.__imHtml = true";
        document.head.append(foreign, inline);
      })()`);
      await tab.until("Beide Skripte sind als Verstoß gemeldet", "window.__cspVerstoesse.length === 2");
      const violations = await tab.violations();
      assert.ok(violations.some((violation) => violation.startsWith("script-src-elem https://fremd.example")), violations.join(" | "));
      assert.ok(violations.some((violation) => violation.startsWith("script-src-elem inline")), violations.join(" | "));
      assert.equal(await tab.evaluate("window.__imHtml === undefined"), true, "Das Skript im HTML ist gelaufen");
      assert.ok(!tab.requests.includes(FOREIGN_SCRIPT), "Das fremde Skript wird geladen");
    });
  });

  test("Das Zahlungsfeld bietet Link nicht an", async () => {
    await visit({ search: "?tarif=starter" }, async ({ tab }) => {
      await shownOrder(tab);
      const { paymentElements } = await seenByStripe(tab);
      assert.deepEqual(paymentElements.map((options) => options.wallets?.link), ["never"], "Stripe legt genau ein Zahlungsfeld an, ohne Link");
    });
  });

  test("Bezahlen lenkt nicht ab: kein Sprachumschalter, keine Cookie-Karte, nicht in Suchmaschinen, die Pflichtverweise stehen im Fuß", async () => {
    await visit({ search: "?tarif=starter" }, async ({ tab }) => {
      const seen = await shownOrder(tab);
      assert.equal(seen.noindex, "noindex");
      assert.equal(seen.dialogs, 0, "Die Cookie-Karte ist offen");
      assert.deepEqual(seen.pageButtons.filter((label) => /^(?:de|en|cookie.*)$/i.test(label)), []);
      const labels = seen.footerLinks.map(({ text }) => text);
      for (const label of ["Impressum", "Datenschutz", "AGB", "Verträge hier kündigen", "Vertrag widerrufen"]) {
        assert.ok(labels.some((text) => text.toLowerCase() === label.toLowerCase()), `Im Fuß fehlt „${label}“ (gesehen: ${labels.join(" | ")})`);
      }
    });
  });
});

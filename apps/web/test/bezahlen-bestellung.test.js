import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  ANONYMOUS,
  CLIENT_SECRET,
  HTTP,
  OTHERS_GET_US_NUMBER,
  PHONE,
  PUBLISHABLE_KEY,
  SHOWN,
  SKIP,
  STARTER,
  STARTER_EN,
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
import { gewaehlterTarif } from "../src/scripts/bezahlen/seite.js";
import { PLAN_CATALOG, formatPlanPrice } from "../src/lib/plans.js";
import { NO_ANSWER, UNKNOWN_ADDRESS } from "./neue-seite-im-browser.js";
import { STRIPE_JS, TAX_READY, amount, changeAtStripe, seenByStripe, stripeSession } from "./stripe-attrappe.js";

const PAGE_WITHOUT_ORDER = UNKNOWN_ADDRESS;
const FOREIGN_SCRIPT = "https://fremd.example/skript.js";
const MOST_TAB_STOPS = 30;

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

function planAt(search) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { configurable: true, value: { search } });
  try {
    return gewaehlterTarif().slug;
  } finally {
    if (original) Object.defineProperty(globalThis, "location", original);
    else delete globalThis.location;
  }
}

for (const { search, plan } of [
  { search: "?tarif=starter", plan: "starter" },
  { search: "?tarif=plus", plan: "plus" },
  { search: "?tarif=business", plan: "business" },
  { search: "", plan: "plus" },
  { search: "?tarif=gibtsnicht", plan: "plus" },
]) {
  test(`Die Adresse „/app/bezahlen${search}“ bestellt den Tarif ${plan}`, () => {
    assert.equal(planAt(search), plan);
  });
}

describe("/app/bezahlen: Bestellung mit Tarif und Beträgen", { skip: SKIP }, () => {
  test("Wer Pro gewählt hat, sieht Pro mit den Beträgen der Stripe-Sitzung und dem Zahlungsfeld, ohne Tarifumschalter", async () => {
    await visit({ search: "?tarif=business", session: sessionOf(PRO) }, async ({ tab, orders }) => {
      const seen = await shownOrder(tab);
      assertAmounts(seen, PRO);
      assert.match(seen.title, /\bPro\b/, "Die Überschrift nennt den Tarif");
      assert.doesNotMatch(seen.title, /\b(?:Starter|Plus)\b/, "Die Überschrift nennt einen anderen Tarif");
      assert.deepEqual(seen.choices.filter((choice) => /\b(?:starter|plus|pro|business)\b/i.test(choice)), [], "Der Tarif steht fest, es gibt keinen Umschalter");
      assert.deepEqual(orders, [{ method: "POST", body: { plan: "business", sprache: "de" } }], "Beim Server wird genau eine Sitzung für diesen Tarif bestellt");
      const { keys, clientSecrets } = await seenByStripe(tab);
      assert.deepEqual({ keys, clientSecrets }, { keys: [PUBLISHABLE_KEY], clientSecrets: [CLIENT_SECRET] }, "Stripe bekommt Schlüssel und Sitzung vom Server");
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
  test("Die Bestellung von Plus sagt, wie viel Gesprächszeit der Tarif im Vergleich zu Starter hat, füllt 5 von 10 Balken und nennt keine Minutenzahl", async () => {
    await visit({ search: "?tarif=plus" }, async ({ tab }) => {
      const { text } = await shownOrder(tab);
      assert.equal(await tab.evaluate(TALK_TIME), "2,5-mal so viel Gesprächszeit wie Starter, jeden Monat");
      assert.doesNotMatch(text, /\d\s*(?:Minuten|minutes)/, "Die Bestellung nennt eine Minutenzahl");
      const bars = await tab.evaluate(TALK_TIME_BARS);
      assert.deepEqual(bars, ["voll", "voll", "voll", "voll", "voll", "leer", "leer", "leer", "leer", "leer"]);
    });
  });

  test("Wer den falschen Tarif gewählt hat, kommt mit einem Verweis zurück zu den Preisen der Startseite", async () => {
    await visit({ search: "?tarif=starter" }, async ({ tab }) => {
      const { links } = await shownOrder(tab);
      const found = links.filter(({ text }) => text === "Zurück zu den Preisen");
      assert.equal(found.length, 1, `Es gibt nicht genau einen Verweis „Zurück zu den Preisen“ (gesehen: ${links.map(({ text }) => text).join(" | ")})`);
      const target = new URL(found[0].href);
      const here = await tab.evaluate("location.origin");
      assert.ok([here, ...PUBLIC_SITES].includes(target.origin), `Der Verweis führt auf eine fremde Adresse: ${target}`);

      await tab.evaluate(`void location.assign(${JSON.stringify(target.pathname + target.search + target.hash)})`);
      const prices = PLAN_CATALOG.map(({ amountCents, currency }) => formatPlanPrice(amountCents, currency, "de").replace(/[^\d.,]/g, ""));
      await tab.until(`Unter ${target} stehen die Preise im Fenster`, `(${pricesInWindow})(${JSON.stringify(prices)})`);
    });
  });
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

  for (const { what, checkout, offered, offers } of [
    { what: "401", checkout: json(HTTP.unauthorized, { error: "unauthorized" }), offered: [], offers: "kein neuer Versuch" },
    { what: "403", checkout: json(HTTP.forbidden, { error: "forbidden" }), offered: [], offers: "kein neuer Versuch" },
    { what: "502", checkout: json(HTTP.badGateway, { error: "billing_unavailable" }), offered: ["Erneut versuchen"], offers: "dazu „Erneut versuchen“" },
  ]) {
    test(`Der Server liefert keine Stripe-Sitzung (${what}): Meldung mit Kontakt, kein Zahlungsfeld, ${offers}`, async () => {
      await visit({ search: "?tarif=starter", checkout }, async ({ tab }) => {
        const seen = await shownMessage(tab);
        assertMessageWithContact(seen);
        assertNoOrder(seen);
        assert.deepEqual(seen.buttons, offered, "Ein neuer Versuch wird nur angeboten, wo er helfen kann");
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
      assert.ok(seen.links.some(({ href }) => new URL(href).pathname === "/kuendigen/"), "Der Verweis auf /kuendigen/ fehlt");
      assertNoOrder(seen);
      assertNothingOrdered({ tab, orders });
    });
  });

  for (const [what, subscription] of [["500", json(HTTP.serverError, { error: "internal_error" })], ["keine Antwort", NO_ANSWER]]) {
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
  test("Die Bestellung lädt Stripe ohne Verstoß und lenkt nicht vom Bezahlen ab", async (context) => {
    await visit({ search: "?tarif=starter" }, async ({ tab }) => {
      const seen = await shownOrder(tab);

      await context.test("Stripe lädt mit der Inhaltsrichtlinie der App ohne Verstoß", async () => {
        assert.ok(tab.requests.includes(STRIPE_JS), `Stripe.js kommt nicht von ${STRIPE_JS}`);
        assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy aus src/utils/middleware.ts");
      });
      await context.test("Außer Stripe wird keine fremde Adresse angefragt", () => assert.deepEqual(tab.foreign, []));
      await context.test("Das eine Zahlungsfeld bietet Link nicht an", async () => {
        const { paymentElements } = await seenByStripe(tab);
        assert.deepEqual(paymentElements.map((options) => options.wallets?.link), ["never"]);
      });
      await context.test("Die Seite steht nicht in Suchmaschinen", () => assert.equal(seen.noindex, "noindex"));
      await context.test("Die Cookie-Karte ist nicht offen", () => assert.equal(seen.dialogs, 0));
      await context.test("Es gibt keinen Sprachumschalter und keinen Knopf für Cookies", () => assert.deepEqual(seen.pageButtons.filter((label) => /^(?:de|en|cookie.*)$/i.test(label)), []));
      await context.test("Die Pflichtverweise stehen im Fuß", () => {
        const labels = seen.footerLinks.map(({ text }) => text.toLowerCase());
        const missing = ["impressum", "datenschutz", "agb", "verträge hier kündigen", "vertrag widerrufen"].filter((label) => !labels.includes(label));
        assert.deepEqual(missing, [], `Im Fuß fehlen Verweise (gesehen: ${labels.join(" | ")})`);
      });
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
});

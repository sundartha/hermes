import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { NO_ANSWER, findChrome, gatewayCsp, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { STRIPE_JS, amount, answerAsStripe, changeAtStripe, lineItem, seenByStripe, stripeSession } from "./stripe-attrappe.js";

const PAGE = "/neu/app/bezahlen";
const PAGE_WITHOUT_ORDER = "/neu/404";
const APP = "https://app.sundartha.com";
const SUBSCRIPTION = "/api/self-service/billing/subscription";
const CHECKOUT = "/api/self-service/billing/checkout-session";
const PUBLISHABLE_KEY = "pk_test_attrappe";
const CLIENT_SECRET = "cs_test_attrappe_secret_attrappe";
const FOREIGN_SCRIPT = "https://fremd.example/skript.js";
const PHONE = Object.freeze({ width: 320, height: 640 });
const DESKTOP = Object.freeze({ width: 1280, height: 800 });
const MOST_TAB_STOPS = 30;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const HTTP = Object.freeze({ ok: 200, unauthorized: 401, forbidden: 403, conflict: 409, serverError: 500, badGateway: 502, unavailable: 503 });

const LABELS = {
  de: { month: /monat/i, setup: /setup/i, today: /heute/i },
  en: { month: /month/i, setup: /setup/i, today: /today/i },
};

const STARTER = { month: amount("5,11 €"), setup: amount("2,22 €"), today: amount("7,33 €") };
const PRO = { month: amount("10,31 €"), setup: amount("2,22 €"), today: amount("12,53 €") };
const STARTER_EN = { month: amount("€5.11"), setup: amount("€2.22"), today: amount("€7.33") };

const monthItem = (net, more) => lineItem({ name: "Abo", net, recurring: true, ...more });
const setupItem = (net, more) => lineItem({ name: "Einrichtung", net, ...more });
const sessionOf = ({ month, setup, today }) => stripeSession([monthItem(month), setupItem(setup)], { total: today });

const json = (status, body) => ({ status, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const ANONYMOUS = json(HTTP.unauthorized, { error: "unauthenticated" });
const WITHOUT_SUBSCRIPTION = json(HTTP.ok, { subscription: null, paymentMethod: null, invoices: [] });
const RUNNING_SUBSCRIPTION = json(HTTP.ok, {
  subscription: {
    planSlug: "starter",
    zustand: "aktiv",
    priceCents: 499,
    currency: "eur",
    currentPeriodEnd: 1_800_000_000,
    cancelAt: null,
    scheduledChange: null,
    nextCharge: { amountCents: 499, currency: "eur", at: 1_800_000_000 },
  },
  paymentMethod: { type: "card", last4: "4242" },
  invoices: [],
});
const CHECKOUT_READY = json(HTTP.ok, {
  clientSecret: CLIENT_SECRET,
  publishableKey: PUBLISHABLE_KEY,
  email: null,
  zustimmung: { text: "Zustimmung", fassung: "fassung" },
});

function whatIsShown() {
  const shown = (element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && element.getClientRects().length > 0;
  const words = (element) => (element.innerText ?? "").replace(/\s+/g, " ").trim();
  const main = document.querySelector("main");
  const inMain = (selector) => [...main.querySelectorAll(selector)].filter(shown);
  const link = (anchor) => ({ text: words(anchor), href: anchor.href });
  const amountsWithTheirRow = inMain("*")
    .filter((element) => element.children.length === 0 && /^(?:€\s?[\d.,]+|[\d.,]+\s?€)$/.test(words(element)))
    .map((element) => {
      let row = element;
      while (row !== main && words(row) === words(element)) row = row.parentElement;
      return { amount: words(element), row: words(row) };
    });
  return {
    text: words(main),
    title: inMain("h1").map(words).join(" "),
    amounts: amountsWithTheirRow,
    choices: inMain("button, a, select, input, [role=radio], [role=tab]").map((element) => words(element) || element.value || ""),
    links: inMain("a").map(link),
    buttons: inMain("button").map(words),
    messages: inMain('[role="alert"], [role="status"], [aria-live]').map(words).filter(Boolean),
    paymentFields: inMain("iframe").filter((frame) => new URL(frame.src).origin === "https://js.stripe.com").length,
    overflow: document.documentElement.scrollWidth - innerWidth,
    lang: document.documentElement.lang,
    noindex: document.querySelector('meta[name="robots"]')?.content ?? "",
    pageButtons: [...document.querySelectorAll("button")].filter(shown).map(words),
    dialogs: [...document.querySelectorAll('[role="dialog"]')].filter(shown).length,
    footerLinks: [...document.querySelectorAll("footer a")].filter(shown).map(link),
  };
}
const SHOWN = `(${whatIsShown})()`;

const inOneLine = ({ amount: text }) => text.replace(/\s+/g, " ");

function assertAmounts(seen, expected, lang = "de") {
  const labels = LABELS[lang];
  for (const [part, value] of Object.entries(expected)) {
    const others = Object.keys(labels).filter((other) => other !== part);
    const rows = seen.amounts.filter(({ row }) => labels[part].test(row) && !others.some((other) => labels[other].test(row)));
    assert.deepEqual(
      [...new Set(rows.map((row) => row.amount))],
      [inOneLine(value)],
      `Betrag in der Zeile ${labels[part]} (gesehen: ${JSON.stringify(seen.amounts)})`,
    );
  }
}

function assertNoOrder(seen) {
  assert.doesNotMatch(seen.text, /€/, "Die Seite nennt einen Betrag, obwohl sie keinen sicheren hat");
  assert.equal(seen.paymentFields, 0, "Die Seite zeigt ein Zahlungsfeld");
}

function assertMessageWithContact(seen) {
  assert.ok(seen.messages.length > 0, `Keine Meldung, die auch ein Vorleseprogramm ansagt (Inhalt der Seite: „${seen.text}“)`);
  assert.ok(seen.links.some(({ href }) => href.startsWith("mailto:kontakt@sundartha.com")), "Bei der Meldung fehlt der Kontakt");
}

let site;
let server;
let browser;

before(async () => {
  if (SKIP) return;
  site = buildSite("bezahlen-bestellung-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
  server = await serveSite(site.distDir, { csp: gatewayCsp() });
  browser = await startBrowser(CHROME, server.origin);
});

after(async () => {
  await browser?.stop();
  await server?.close();
  removeBuild(site?.workDir);
});

async function visit({ search = "", page = PAGE, size = DESKTOP, browserLanguage = "de-DE", subscription = ANONYMOUS, checkout = CHECKOUT_READY, session = sessionOf(STARTER) }, check) {
  const orders = [];
  let currentSubscription = subscription;
  const answerSubscriptionWith = (next) => {
    currentSubscription = next;
  };
  const answer = (request) => {
    const { origin, pathname } = new URL(request.url);
    if (origin !== server.origin) return answerAsStripe(request, session);
    if (pathname === SUBSCRIPTION) return currentSubscription;
    if (pathname !== CHECKOUT) return null;
    orders.push({ method: request.method, body: JSON.parse(request.postData ?? "null") });
    return checkout;
  };
  const tab = await browser.openTab({ ...size, browserLanguage, answer });
  try {
    assert.equal(await tab.open(`${page}${search}`), HTTP.ok, `Die gebaute Website hat keine Seite ${page}`);
    await check({ tab, orders, answerSubscriptionWith });
  } finally {
    await tab.close();
  }
}

async function shownOrder(tab) {
  await tab.until("Die Bestellung mit Beträgen und dem Zahlungsfeld von Stripe steht da", `(({ amounts, paymentFields }) => amounts.length > 0 && paymentFields > 0)(${SHOWN})`);
  return tab.evaluate(SHOWN);
}

async function shownMessage(tab) {
  const messageWithNextStep = `(({ messages, links, buttons }) => messages.length > 0 && (links.some(({ href }) => href.startsWith("mailto:")) || buttons.length > 0))(${SHOWN})`;
  await tab.until("Eine Meldung (role=alert, role=status oder aria-live) mit Kontakt oder Knopf steht da", messageWithNextStep);
  return tab.evaluate(SHOWN);
}

describe("/neu/app/bezahlen: Bestellung mit Tarif und Beträgen", { skip: SKIP }, () => {
  for (const { search, name, plan, other, amounts } of [
    { search: "?tarif=starter", name: "Starter", plan: "starter", other: "Pro", amounts: STARTER },
    { search: "?tarif=business", name: "Pro", plan: "business", other: "Starter", amounts: PRO },
    { search: "", name: "Pro", plan: "business", other: "Starter", amounts: PRO },
    { search: "?tarif=gibtsnicht", name: "Pro", plan: "business", other: "Starter", amounts: PRO },
  ]) {
    test(`Besucher ohne Anmeldung, Adresse „${search}“: ${name} mit den Beträgen der Stripe-Sitzung und dem Zahlungsfeld, ohne Tarifumschalter`, async () => {
      await visit({ search, session: sessionOf(amounts) }, async ({ tab, orders }) => {
        const seen = await shownOrder(tab);
        assertAmounts(seen, amounts);
        assert.match(seen.title, new RegExp(`\\b${name}\\b`), "Die Überschrift nennt den Tarif");
        assert.doesNotMatch(seen.title, new RegExp(`\\b${other}\\b`), "Die Überschrift nennt den anderen Tarif");
        assert.deepEqual(seen.choices.filter((choice) => /\b(?:starter|pro|business)\b/i.test(choice)), [], "Der Tarif steht fest, es gibt keinen Umschalter");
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

  test("Englischer Browser auf dem Handy (320 px): Bestellung auf Englisch, nichts ragt über den Rand", async () => {
    await visit({ search: "?tarif=starter", size: PHONE, browserLanguage: "en-US", session: sessionOf(STARTER_EN) }, async ({ tab, orders }) => {
      const seen = await shownOrder(tab);
      assertAmounts(seen, STARTER_EN, "en");
      assert.equal(seen.lang, "en");
      assert.equal(orders[0].body.sprache, "en", "Der Server legt die Sitzung auf Englisch an");
      assert.ok(seen.overflow <= 0, `waagrechter Überlauf von ${seen.overflow} px`);
    });
  });

  test("Deutsch auf dem Handy (320 px): nichts ragt über den Rand", async () => {
    await visit({ size: PHONE, session: sessionOf(PRO) }, async ({ tab }) => {
      const seen = await shownOrder(tab);
      assert.equal(seen.lang, "de");
      assert.ok(seen.overflow <= 0, `waagrechter Überlauf von ${seen.overflow} px`);
    });
  });

  test("Kommt Steuer obendrauf, stehen Monat und Setup mit Steuer da und ergeben den Betrag für heute", async () => {
    const session = stripeSession(
      [
        setupItem(amount("2,00 €"), { tax: amount("0,38 €"), gross: amount("2,38 €") }),
        monthItem(amount("5,00 €"), { tax: amount("0,95 €"), gross: amount("5,95 €") }),
      ],
      { subtotal: amount("7,00 €"), total: amount("8,33 €") },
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

const { month, setup, today } = STARTER;
const UNCLEAR_SESSIONS = {
  "zwei Monatsposten": [monthItem(month), monthItem(month), setupItem(setup)],
  "zwei einmalige Posten": [monthItem(month), setupItem(setup), setupItem(setup)],
  "kein Monatsposten": [setupItem(setup)],
  "kein Setup-Posten": [monthItem(month)],
};

describe("/neu/app/bezahlen: Beträge sind nicht sicher", { skip: SKIP }, () => {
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
    ["401", json(HTTP.unauthorized, { error: "unauthenticated" })],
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

describe("/neu/app/bezahlen: Stand des Abos entscheidet", { skip: SKIP }, () => {
  test("Mit laufendem Abo steht „Du hast schon ein Abo“ mit Verweis auf den Kundenbereich da, auch mit Tarif in der Adresse", async () => {
    await visit({ search: "?tarif=business", subscription: RUNNING_SUBSCRIPTION }, async ({ tab, orders }) => {
      await tab.until("„Du hast schon ein Abo“ steht da", `/schon ein Abo/i.test(${SHOWN}.text)`);
      const seen = await tab.evaluate(SHOWN);
      assert.ok(seen.links.some(({ href }) => new URL(href).pathname === "/app"), "Der Verweis auf /app fehlt");
      assertNoOrder(seen);
      assertNothingOrdered({ tab, orders });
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
      await visit({ search: "?tarif=starter", subscription }, async ({ tab, orders, answerSubscriptionWith }) => {
        const seen = await shownMessage(tab);
        assertNoOrder(seen);
        assertNothingOrdered({ tab, orders });
        assert.ok(seen.buttons.some((label) => /erneut/i.test(label)), `Kein Knopf „Erneut versuchen“ (gesehen: ${seen.buttons.join(" | ")})`);

        answerSubscriptionWith(ANONYMOUS);
        const onRetry = `document.activeElement.matches("main button") && /erneut/i.test(document.activeElement.innerText)`;
        for (let stops = 0; stops < MOST_TAB_STOPS && !(await tab.evaluate(onRetry)); stops += 1) await tab.press("Tab");
        assert.ok(await tab.evaluate(onRetry), "„Erneut versuchen“ ist mit der Tabulatortaste nicht erreichbar");
        await tab.press("Enter");
        assertAmounts(await shownOrder(tab), STARTER);
      });
    });
  }
});

describe("/neu/app/bezahlen: Stripe, Inhaltsrichtlinie und Rahmen", { skip: SKIP }, () => {
  test("Stripe lädt mit der Richtlinie der App ohne Verstoß, und die Seite fragt sonst keine fremde Adresse an", async () => {
    await visit({ search: "?tarif=starter" }, async ({ tab }) => {
      await shownOrder(tab);
      assert.ok(tab.requests.includes(STRIPE_JS), `Stripe.js kommt nicht von ${STRIPE_JS}`);
      assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy aus src/middleware.ts");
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

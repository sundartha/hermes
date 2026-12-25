import assert from "node:assert/strict";
import { after, before } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { findChrome, gatewayCsp, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { amount, answerAsStripe, lineItem, stripeSession } from "./stripe-attrappe.js";

const PAGE = "/neu/app/bezahlen";
const APP = "https://app.sundartha.com";
const SUBSCRIPTION = "/api/self-service/billing/subscription";
const CHECKOUT = "/api/self-service/billing/checkout-session";
const READY = "/api/self-service/billing/checkout-bereit";
export const PUBLISHABLE_KEY = "pk_test_attrappe";
export const CLIENT_SECRET = "cs_test_attrappe_secret_attrappe";
export const CONSENT = Object.freeze({ text: "Ich will, dass es sofort losgeht (Wortlaut vom Server).", fassung: "0123456789abcdef" });
export const PHONE = Object.freeze({ width: 320, height: 640 });
const DESKTOP = Object.freeze({ width: 1280, height: 800 });
const CHROME = findChrome();
export const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
export const BUY = Object.freeze({ de: "Zahlungspflichtig abonnieren", en: "Subscribe with obligation to pay" });

export const HTTP = Object.freeze({ ok: 200, unauthorized: 401, forbidden: 403, conflict: 409, serverError: 500, badGateway: 502, unavailable: 503 });

const LABELS = {
  de: { month: /monat/i, setup: /setup/i, today: /heute/i },
  en: { month: /month/i, setup: /setup/i, today: /today/i },
};

export const STARTER = { month: amount("5,11 €"), setup: amount("2,22 €"), today: amount("7,33 €") };
export const PRO = { month: amount("10,31 €"), setup: amount("2,22 €"), today: amount("12,53 €") };
export const STARTER_EN = { month: amount("€5.11"), setup: amount("€2.22"), today: amount("€7.33") };

export const monthItem = (net, more) => lineItem({ name: "Abo", net, recurring: true, ...more });
export const setupItem = (net, more) => lineItem({ name: "Einrichtung", net, ...more });
export const sessionOf = ({ month, setup, today }) => stripeSession([monthItem(month), setupItem(setup)], { total: today });

export const json = (status, body) => ({ status, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
export const ANONYMOUS = json(HTTP.unauthorized, { error: "unauthenticated" });
export const WITHOUT_SUBSCRIPTION = json(HTTP.ok, { subscription: null, paymentMethod: null, invoices: [] });
export const checkoutReady = (email = null) => json(HTTP.ok, { clientSecret: CLIENT_SECRET, publishableKey: PUBLISHABLE_KEY, email, zustimmung: CONSENT });
const READY_TO_PAY = json(HTTP.ok, { bereit: true });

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
export const SHOWN = `(${whatIsShown})()`;

export const inOneLine = ({ amount: text }) => text.replace(/\s+/g, " ");

export function assertAmounts(seen, expected, lang = "de") {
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

export function paymentPage(buildName) {
  let site;
  let server;
  let browser;

  before(async () => {
    if (SKIP) return;
    site = buildSite(buildName, "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir, { csp: gatewayCsp() });
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  return async function visit({ search = "", page = PAGE, size = DESKTOP, browserLanguage = "de-DE", ...given }, check) {
    const answers = { subscription: ANONYMOUS, checkout: checkoutReady(), ready: READY_TO_PAY, session: sessionOf(STARTER), ...given };
    const answerWith = (next) => Object.assign(answers, next);
    const orders = [];
    const readyRequests = [];
    const answer = (request) => {
      const { origin, pathname } = new URL(request.url);
      if (origin !== server.origin) return answerAsStripe(request, answers.session);
      if (pathname === SUBSCRIPTION) return answers.subscription;
      const body = JSON.parse(request.postData ?? "null");
      if (pathname === CHECKOUT) {
        orders.push({ method: request.method, body });
        return answers.checkout;
      }
      if (pathname !== READY) return null;
      readyRequests.push({ method: request.method, body });
      return answers.ready;
    };
    const tab = await browser.openTab({ ...size, browserLanguage, answer });
    try {
      assert.equal(await tab.open(`${page}${search}`), HTTP.ok, `Die gebaute Website hat keine Seite ${page}`);
      await check({ tab, orders, readyRequests, answerWith });
    } finally {
      await tab.close();
    }
  };
}

export async function shownOrder(tab) {
  await tab.until("Die Bestellung mit Beträgen und dem Zahlungsfeld von Stripe steht da", `(({ amounts, paymentFields }) => amounts.length > 0 && paymentFields > 0)(${SHOWN})`);
  return tab.evaluate(SHOWN);
}

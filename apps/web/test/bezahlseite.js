import assert from "node:assert/strict";
import { after, before } from "node:test";
import { uhrAnhalten } from "../../../test/helpers/test-uhr.js";
import { builtSite, GATEWAY_URL as APP, removeBuild } from "./gebaute-seite.js";
import { account } from "./neuer-kundenbereich-im-browser.js";
import { findChrome, gatewayCsp, serveSite, startBrowser, statusExpectedAt } from "./neue-seite-im-browser.js";
import { STRIPE_JS, amount, answerAsStripe, discountAmount, lineItem, seenByStripe, stripeSession } from "./stripe-attrappe.js";

const PAGE = "/app/bezahlen";
export const ACCOUNT_PAGE = "/app";
export const OWN_SUBSCRIPTION = "#kundenportal";
const SUBSCRIPTION = "/api/self-service/billing/subscription";
const CANCEL = `${SUBSCRIPTION}/cancel`;
const RESUME = `${SUBSCRIPTION}/resume`;
export const UPGRADE_PREVIEW = `${SUBSCRIPTION}/upgrade-preview`;
const UPGRADE = `${SUBSCRIPTION}/upgrade`;
const DOWNGRADE = `${SUBSCRIPTION}/downgrade`;
const ABORT_UPGRADE = `${SUBSCRIPTION}/abort-upgrade`;
const KEEP_PRO = `${SUBSCRIPTION}/keep-pro`;
const PAYMENT_METHOD = "/api/self-service/billing/payment-method";
const CONFIRM_PAYMENT_METHOD = `${PAYMENT_METHOD}/confirm`;
export const PLANS = "/api/plans";
const CHECKOUT = "/api/self-service/billing/checkout-session";
const SIGN_IN = "/auth/login";
const SIGN_OUT = "/auth/logout";
export const WORKOS_LOGOUT = `https://api.workos.com/user_management/sessions/logout?session_id=session_attrappe&return_to=${encodeURIComponent(`${APP}${SIGN_IN}`)}`;
const READY = "/api/self-service/billing/checkout-bereit";
const PRECHECK = "/api/self-service/billing/checkout-pruefung";
const STATE = "/api/self-service/state";
const BILLING_STATUS = "/api/self-service/billing/status";
const CHANGE_EMAIL = "/api/self-service/konto-email";
const PRIVATE_NUMBER = "/api/self-service/private-number";
const CONNECT_PHONE = `${PRIVATE_NUMBER}/connect`;
const CONFIRM_PHONE = `${PRIVATE_NUMBER}/confirm`;
const REMOVE_PHONE = `${PRIVATE_NUMBER}/remove`;
export const PUBLISHABLE_KEY = "pk_test_attrappe";
export const KASSE = "cs_test_attrappe";
export const CLIENT_SECRET = `${KASSE}_secret_attrappe`;
const MOST_TAB_STOPS = 40;
const MS_PER_MINUTE = 60_000;
export const NAME = "Max Muster";
export const EMAIL = "max@kunde.example";
export const CONSENT = Object.freeze({ text: "Ich will, dass es sofort losgeht (Wortlaut vom Server).", fassung: "0123456789abcdef" });
export const CONSENT_AFTER_NEW_TERMS = Object.freeze({ text: CONSENT.text, fassung: "00112233445566ff" });
export const PHONE = Object.freeze({ width: 320, height: 640 });
export const PAYMENT_PAGE_AT_GATEWAY = `${APP}${PAGE}`;
export const RETURN_URL = `${APP}/api/self-service/billing/return?session_id=${KASSE}`;
export const DESKTOP = Object.freeze({ width: 1280, height: 800 });
const CHROME = findChrome();
export const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
export const BUY = Object.freeze({ de: "Zahlungspflichtig abonnieren", en: "Subscribe with obligation to pay" });

export const OTHERS_GET_US_NUMBER = Object.freeze({
  de: /(?:alle anderen|alle übrigen|sonst)[^.]*US-Nummer/i,
  en: /(?:everyone else|all others|otherwise)[^.]*US number/i,
});

export const HTTP = Object.freeze({ ok: 200, noContent: 204, badRequest: 400, unauthorized: 401, paymentRequired: 402, forbidden: 403, notFound: 404, conflict: 409, tooMany: 429, serverError: 500, badGateway: 502, unavailable: 503 });

const LABELS = {
  de: { month: /monat/i, setup: /setup/i, today: /heute/i },
  en: { month: /month/i, setup: /setup/i, today: /today/i },
};

export const STARTER = { month: amount("5,11 €"), setup: amount("2,22 €"), today: amount("7,33 €") };
export const PRO = { month: amount("10,31 €"), setup: amount("2,22 €"), today: amount("12,53 €") };
export const STARTER_EN = { month: amount("€5.11"), setup: amount("€2.22"), today: amount("€7.33") };

export const monthItem = (net, more) => lineItem({ name: "Abo", net, recurring: true, ...more });
export const setupItem = (net, more) => lineItem({ name: "Einrichtung", net, ...more });
export const sessionOf = ({ month, setup, today }, tax) => stripeSession([monthItem(month), setupItem(setup)], { total: today, ...tax });

export const HALF_OFF_FOR_THREE_MONTHS = Object.freeze({
  first: { month: amount("2,55 €"), setup: amount("2,22 €"), today: amount("4,77 €") },
  off: { month: amount("2,56 €"), setup: amount("0,00 €"), today: amount("2,56 €") },
  next: amount("2,55 €"),
  recurring: { type: "repeating", durationInMonths: 3 },
});

export const HALF_OFF_FOR_THREE_MONTHS_EN = Object.freeze({
  first: { month: amount("€2.55"), setup: amount("€2.22"), today: amount("€4.77") },
  off: { month: amount("€2.56"), setup: amount("€0.00"), today: amount("€2.56") },
  next: amount("€2.55"),
  recurring: { type: "repeating", durationInMonths: 3 },
  regular: STARTER_EN,
});

export function discountedSession({ first, off, next, recurring, regular = STARTER }) {
  const discount = (part) => discountAmount(off[part], recurring);
  return stripeSession(
    [monthItem(regular.month, { gross: first.month, discount: discount("month") }), setupItem(regular.setup, { gross: first.setup, discount: discount("setup") })],
    { total: first.today, subtotal: regular.today, discount: discount("today"), dueNext: next },
  );
}

export const json = (status, body) => ({ status, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
export const ANONYMOUS = json(HTTP.unauthorized, { error: "unauthorized" });
export const withoutSubscription = (email, { aboBeendet = false } = {}) => json(HTTP.ok, { subscription: null, paymentMethod: null, invoices: [], publishableKey: PUBLISHABLE_KEY, email, aboBeendet });
export const WITHOUT_SUBSCRIPTION = withoutSubscription(EMAIL);
export const ENDED_SUBSCRIPTION = withoutSubscription(EMAIL, { aboBeendet: true });
export const SUBSCRIPTION_ENDED = Object.freeze({
  de: "Dein Abo ist beendet. Hier kannst du ein neues buchen.",
  en: "Your subscription has ended. You can start a new one here.",
});
export const checkoutReady = (email = null, { kasse = KASSE, zustimmung = CONSENT, nummernlaender = ["US", "CA"] } = {}) =>
  json(HTTP.ok, { kasse, clientSecret: `${kasse}_secret_attrappe`, publishableKey: PUBLISHABLE_KEY, email, zustimmung, nummernlaender });
const PERIOD_END = 1_800_000_000;
export const PERIOD_END_DAY = Object.freeze({ de: "15. Januar", en: "January 15" });
export const runningSubscription = ({ paymentMethod = { id: "pm_bisher", type: "card", last4: "4242" }, invoices = [], publishableKey = PUBLISHABLE_KEY, ...subscription } = {}) =>
  json(HTTP.ok, {
    subscription: {
      planSlug: "starter",
      zustand: "aktiv",
      priceCents: 499,
      currency: "eur",
      currentPeriodEnd: PERIOD_END,
      cancelAt: null,
      scheduledChange: null,
      nextCharge: { amountCents: 594, currency: "eur", at: PERIOD_END },
      ...subscription,
    },
    paymentMethod,
    invoices,
    publishableKey,
    email: EMAIL,
    aboBeendet: false,
  });
export const RUNNING_SUBSCRIPTION = runningSubscription();
export const CANCELLED = Object.freeze({ cancelAt: PERIOD_END, nextCharge: null });
export const PRO_UNTIL_STARTER = Object.freeze({ planSlug: "business", priceCents: 999, scheduledChange: { planSlug: "starter", at: PERIOD_END } });
const MS_PER_SECOND = 1000;
const invoice = (day, more) => Object.freeze({ createdAt: Date.parse(`${day}T12:00:00Z`) / MS_PER_SECOND, currency: "eur", status: "paid", dueCents: null, ...more });
export const PAID_INVOICES = Object.freeze([
  invoice("2026-12-15", { amountCents: 612, pdfUrl: "https://pay.stripe.test/dezember/pdf" }),
  invoice("2026-11-15", { amountCents: 831, pdfUrl: "https://pay.stripe.test/november/pdf" }),
]);
const [LATEST_INVOICE, ...EARLIER_INVOICES] = PAID_INVOICES;
export const PAYMENT_OPEN = Object.freeze({ zustand: "zahlung_offen", nextCharge: null, invoices: [{ ...LATEST_INVOICE, status: "open", dueCents: LATEST_INVOICE.amountCents }, ...EARLIER_INVOICES] });
export const STORAGE_LOCKED = `Object.defineProperty(window, "sessionStorage", { get() { throw new DOMException("gesperrt", "SecurityError"); } });`;
const SERVER_PAGE = Object.freeze({ headers: { "Content-Type": "text/html; charset=utf-8" }, body: "<!doctype html><title>Seite vom Server</title>" });
export const READY_TO_PAY = json(HTTP.ok, { bereit: true });
export const ACCOUNT_EXISTS = json(HTTP.conflict, { error: "account_exists" });
export const SIGNED_OUT_VIA_WORKOS = json(HTTP.ok, { logoutUrl: WORKOS_LOGOUT });
export const SIGNED_OUT = Object.freeze({ status: HTTP.noContent });
export const DONE = json(HTTP.ok, { status: "done" });
export const PLAN_PRICES = json(HTTP.ok, [
  { slug: "starter", name: "Starter", amountCents: 511, currency: "eur", cadence: "month", talkTimeRatio: 1, numberCount: 1, featured: false },
  { slug: "plus", name: "Plus", amountCents: 811, currency: "eur", cadence: "month", talkTimeRatio: 2.5, numberCount: 1, featured: true },
  { slug: "business", name: "Pro", amountCents: 1031, currency: "eur", cadence: "month", talkTimeRatio: 5, numberCount: 1, featured: false },
]);
export const NOT_ACTIVATED = json(HTTP.forbidden, { error: "tenant_not_active" });
export const upgradePreview = (amountCents, prorationDate, creditCents = 0) => json(HTTP.ok, { amountCents, creditCents, currency: "eur", prorationDate });

export function accountMatching(reply, language, more) {
  if (reply?.status === HTTP.unauthorized) return ANONYMOUS;
  const known = reply?.status === HTTP.ok ? JSON.parse(reply.body).subscription : undefined;
  const without = known === null && { zustand: "ohne_abo", numberStatus: "none" };
  const running = known && { zustand: known.zustand, planSlug: known.planSlug, currentPeriodEnd: known.currentPeriodEnd, cancelAtPeriodEnd: Boolean(known.cancelAt) };
  return json(HTTP.ok, JSON.parse(account({ language, ...without, ...running, ...more }).body));
}

const AREA = `(document.querySelector("dialog[open]") ?? document.querySelector("main") ?? document.body)`;

function whatIsShown() {
  const shown = (element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && element.getClientRects().length > 0;
  const words = (element) => (element.innerText ?? "").replace(/\s+/g, " ").trim();
  const openWindow = document.querySelector("dialog[open]");
  const area = openWindow ?? document.querySelector("main") ?? document.body;
  const inArea = (selector) => [...area.querySelectorAll(selector)].filter(shown);
  const link = (anchor) => ({ text: words(anchor), href: anchor.href });
  const amountsWithTheirRow = inArea("*")
    .filter((element) => element.children.length === 0 && /^(?:€\s?[\d.,]+|[\d.,]+\s?€)$/.test(words(element)))
    .map((element) => {
      let row = element;
      while (row !== area && words(row) === words(element)) row = row.parentElement;
      return { amount: words(element), row: words(row) };
    });
  const planInWindow = inArea("p").map(words).filter((text) => text.startsWith("Hermes "));
  return {
    path: location.pathname.replace(/\/$/, ""),
    inWindow: Boolean(openWindow),
    text: words(area),
    title: (openWindow ? planInWindow : inArea("h1").map(words)).join(" "),
    amounts: amountsWithTheirRow,
    choices: inArea("button, a, select, input, [role=radio], [role=tab]").map((element) => words(element) || element.value || ""),
    links: inArea("a").map(link),
    buttons: inArea("button").map(words),
    messages: inArea('[role="alert"], [role="status"], [aria-live]').map(words).filter(Boolean),
    paymentFields: inArea("iframe").filter((frame) => new URL(frame.src).origin === "https://js.stripe.com" && frame.title !== "Apple Pay").length,
    overflow: document.documentElement.scrollWidth - innerWidth,
    lang: document.documentElement.lang,
    noindex: document.querySelector('meta[name="robots"]')?.content ?? "",
    pageButtons: [...document.querySelectorAll("button")].filter(shown).map(words),
    dialogs: [...document.querySelectorAll('[role="dialog"]')].filter(shown).length,
    footerLinks: [...document.querySelectorAll("footer a")].filter(shown).map(link),
  };
}
export const SHOWN = `(${whatIsShown})()`;

const isSentence = (row) => row.startsWith("Hermes ");

export function orderIn({ amounts }) {
  const rows = amounts.map(({ row }) => row);
  return { card: rows.filter((row) => !isSentence(row)), sentence: rows.find(isSentence) };
}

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

async function fetchedFrom(origin, { pathname, search }) {
  const reply = await fetch(`${origin}${pathname}${search}`);
  const headers = { "Content-Type": reply.headers.get("content-type"), "Content-Security-Policy": reply.headers.get("content-security-policy") };
  return { status: reply.status, headers, body: Buffer.from(await reply.arrayBuffer()) };
}

const answerFrom = (given, body) => (typeof given === "function" ? given(body) : given);

const recordIn = (list, { method, body }) => list.push({ method, body });

const phoneRoutes = (answers) => ({
  [CONNECT_PHONE]: () => answerFrom(answers.connectPhone),
  [CONFIRM_PHONE]: ({ body }) => answerFrom(answers.confirmPhone, body),
  [REMOVE_PHONE]: () => answerFrom(answers.removePhone),
});

const purchaseRoutes = (answers, { orders, precheckRequests, readyRequests }) => ({
  [CHECKOUT](sent) {
    recordIn(orders, sent);
    return answers.checkout;
  },
  [PRECHECK](sent) {
    recordIn(precheckRequests, sent);
    return answerFrom(answers.precheck, sent.body);
  },
  [READY](sent) {
    recordIn(readyRequests, sent);
    return answerFrom(answers.ready, sent.body);
  },
});

const accountRoutes = (answers, { logoutRequests, emailRequests }) => ({
  [SIGN_OUT](sent) {
    recordIn(logoutRequests, sent);
    return answerFrom(answers.logout);
  },
  [CHANGE_EMAIL](sent) {
    recordIn(emailRequests, sent);
    return answerFrom(answers.changeEmail, sent.body);
  },
});

function answerFromElsewhere({ url }, { signIn, returnPage, workosLogout, stripeJs }) {
  if (new URL(url).pathname === SIGN_IN) return signIn;
  if (url === RETURN_URL) return returnPage;
  if (url === WORKOS_LOGOUT) return workosLogout;
  return url === STRIPE_JS ? stripeJs : null;
}

async function openGivenPage(tab, { page, search, testuhr }) {
  if (testuhr) await uhrAnhalten(tab);
  assert.equal(await tab.open(`${page}${search}`), statusExpectedAt(page), `Die gebaute Website hat keine Seite ${page}`);
}

export function paymentPage() {
  let site;
  let server;
  let browser;

  before(async () => {
    if (SKIP) return;
    site = builtSite();
    server = await serveSite(site.distDir, { csp: gatewayCsp() });
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  return async function visit({ search = "", page = PAGE, size = DESKTOP, browserLanguage = "de-DE", reducedMotion = false, contrastTheme = null, cutout = 0, beforeScripts, gatewayServesWebsite = false, testuhr = false, ...given }, check) {
    const answers = { subscription: ANONYMOUS, signIn: SERVER_PAGE, returnPage: SERVER_PAGE, workosLogout: SERVER_PAGE, checkout: checkoutReady(), precheck: READY_TO_PAY, ready: READY_TO_PAY, cancel: DONE, resume: DONE, session: sessionOf(STARTER), ...given };
    const answerWith = (next) => Object.assign(answers, next);
    const orders = [];
    const precheckRequests = [];
    const readyRequests = [];
    const logoutRequests = [];
    const emailRequests = [];
    const cancelRequests = [];
    const resumeRequests = [];
    const upgradeRequests = [];
    const downgradeRequests = [];
    const abortRequests = [];
    const keepProRequests = [];
    const setupRequests = [];
    const methodRequests = [];
    const own = {
      [SUBSCRIPTION]: () => answerFrom(answers.subscription),
      [CANCEL](sent) {
        recordIn(cancelRequests, sent);
        return answerFrom(answers.cancel);
      },
      [RESUME](sent) {
        recordIn(resumeRequests, sent);
        return answerFrom(answers.resume);
      },
      [PLANS]: () => answerFrom(answers.plans),
      [UPGRADE_PREVIEW]: ({ plan }) => answerFrom(answers.preview, plan),
      [UPGRADE](sent) {
        recordIn(upgradeRequests, sent);
        return answerFrom(answers.upgrade, sent.body);
      },
      [DOWNGRADE](sent) {
        recordIn(downgradeRequests, sent);
        return answerFrom(answers.downgrade, sent.body);
      },
      [ABORT_UPGRADE](sent) {
        recordIn(abortRequests, sent);
        return answerFrom(answers.abortUpgrade);
      },
      [KEEP_PRO](sent) {
        recordIn(keepProRequests, sent);
        return answerFrom(answers.keepPro);
      },
      [PAYMENT_METHOD](sent) {
        recordIn(setupRequests, sent);
        return answerFrom(answers.setup);
      },
      [CONFIRM_PAYMENT_METHOD](sent) {
        recordIn(methodRequests, sent);
        return answerFrom(answers.confirmMethod, sent.body);
      },
      [STATE]: ({ language }) => (answers.state === undefined ? accountMatching(answerFrom(answers.subscription), language) : answerFrom(answers.state, language)),
      [BILLING_STATUS]: () => answerFrom(answers.billingStatus),
      ...purchaseRoutes(answers, { orders, precheckRequests, readyRequests }),
      ...accountRoutes(answers, { logoutRequests, emailRequests }),
      ...phoneRoutes(answers),
    };
    const answer = (request) => {
      const address = new URL(request.url);
      const { origin, pathname, searchParams } = address;
      const atGateway = gatewayServesWebsite && origin === APP;
      const elsewhere = answerFromElsewhere(request, answers);
      if (elsewhere) return elsewhere;
      if (origin !== server.origin && !atGateway) return answerAsStripe(request, answers.session, answers);
      const reply = own[pathname]?.({ method: request.method, body: JSON.parse(request.postData ?? "null"), language: searchParams.get("sprache"), plan: searchParams.get("plan") }) ?? null;
      return reply ?? (atGateway ? fetchedFrom(server.origin, address) : null);
    };
    const tab = await browser.openTab({ ...size, browserLanguage, reducedMotion, contrastTheme, cutout, beforeScripts, answer });
    try {
      await openGivenPage(tab, { page, search, testuhr });
      await check({ tab, orders, precheckRequests, readyRequests, logoutRequests, emailRequests, cancelRequests, resumeRequests, upgradeRequests, downgradeRequests, abortRequests, keepProRequests, setupRequests, methodRequests, answerWith });
    } finally {
      await tab.close();
    }
  };
}

export function subscriptionWindow() {
  const visit = paymentPage();
  return (given, check) => visit({ page: ACCOUNT_PAGE, search: OWN_SUBSCRIPTION, ...given }, check);
}

export async function shownOrder(tab) {
  await tab.until("Die Bestellung mit Beträgen und dem Zahlungsfeld von Stripe steht da", `(({ amounts, paymentFields }) => amounts.length > 0 && paymentFields > 0)(${SHOWN})`);
  return tab.evaluate(SHOWN);
}

export function assertNoOrder(seen) {
  assert.doesNotMatch(seen.text, /€/, "Die Seite nennt einen Betrag, obwohl sie keinen sicheren hat");
  assert.equal(seen.paymentFields, 0, "Die Seite zeigt ein Zahlungsfeld");
  assert.ok(!Object.values(BUY).some((label) => seen.buttons.includes(label)), "Die Seite zeigt den Kaufknopf");
}

export function assertMessageWithContact(seen) {
  assert.ok(seen.messages.length > 0, `Keine Meldung, die auch ein Vorleseprogramm ansagt (Inhalt der Seite: „${seen.text}“)`);
  assert.ok(seen.links.some(({ href }) => href.startsWith("mailto:kontakt@sundartha.com")), "Bei der Meldung fehlt der Kontakt");
}

export async function atSignIn(tab) {
  await tab.until("Der Browser ist bei der Anmeldung", `location.pathname === "${SIGN_IN}" && document.readyState === "complete"`);
  assert.equal(await tab.evaluate("location.search"), "", "Mit einem Tarif in der Adresse führt die Anmeldung zum Bezahlen statt nach /app");
}

const leadsToPrices = ({ href }) => /^#(?:preise|pricing)$/.test(new URL(href).hash) || new URL(href).pathname === "/preise";
const SUBSCRIPTION_IN_WINDOW = `(({ path, inWindow, text }) => path === "${ACCOUNT_PAGE}" && inWindow && text.includes("€"))(${SHOWN})`;

export async function shownManagement(tab) {
  await tab.until("Das laufende Abo steht mit seinem Preis im Fenster auf /app", SUBSCRIPTION_IN_WINDOW);
  await tab.settle();
  const seen = await tab.evaluate(SHOWN);
  assert.equal(seen.paymentFields, 0, "Ein Kunde mit laufendem Abo sieht ein Zahlungsfeld");
  assert.ok(!Object.values(BUY).some((label) => seen.buttons.includes(label)), "Ein Kunde mit laufendem Abo sieht den Kaufknopf");
  assert.doesNotMatch(seen.text, /Konto anlegen|verlängert sich|Sign up/i, "Ein Kunde mit laufendem Abo wird zu einem zweiten Kauf eingeladen");
  assert.deepEqual(seen.links.filter(leadsToPrices), [], "Ein Kunde mit laufendem Abo wird zu den Preisen geschickt");
  assert.doesNotMatch(seen.text, /undefined|null|NaN|Invalid|1970|\{\w+\}/, "Statt einer Angabe steht ein Platzhalter da");
  return seen;
}

const OPEN_WINDOW = `[...document.querySelectorAll("aside button")].find((button) => button.checkVisibility() && /^(?:Verwalten|Klären|Manage|Resolve)$/.test(button.innerText.trim()))`;

export async function openedManagement(tab) {
  await tab.until("Das Abo-Fenster ist offen, oder „Verwalten“ oder „Klären“ steht in der Karte", `${SHOWN}.inWindow || Boolean(${OPEN_WINDOW})`);
  await tab.settle();
  await tab.evaluate(`${SHOWN}.inWindow || ${OPEN_WINDOW}.click()`);
  return shownManagement(tab);
}

export const minutesPass = (tab, minutes) =>
  tab.cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: `{
      const RealDate = Date;
      const later = () => RealDate.now() + ${minutes} * ${MS_PER_MINUTE};
      window.Date = class extends RealDate {
        constructor(...given) { super(...(given.length > 0 ? given : [later()])); }
        static now() { return later(); }
      };
    }`,
  });

export async function shownMessage(tab) {
  const messageWithNextStep = `(({ messages, links, buttons }) => messages.length > 0 && (links.some(({ href }) => href.startsWith("mailto:")) || buttons.length > 0))(${SHOWN})`;
  await tab.until("Eine Meldung (role=alert, role=status oder aria-live) mit Kontakt oder Knopf steht da", messageWithNextStep);
  return tab.evaluate(SHOWN);
}

function findField(which) {
  const labels = { name: /^name/i, email: /^e-?mail/i, voucher: /^(?:gutscheincode|voucher code)/i };
  const inputs = [...document.querySelectorAll("main input")];
  const candidates = inputs.filter((input) => input.checkVisibility());
  const labelOf = (input) => input.ariaLabel ?? input.labels[0]?.innerText ?? "";
  if (which === "consent") return candidates.find((input) => input.type === "checkbox");
  return candidates.find((input) => labels[which].test(labelOf(input).trim()));
}
export const field = (which) => `(${findField})(${JSON.stringify(which)})`;
export const buyButton = (lang) => `[...document.querySelectorAll("main button")].find((button) => button.checkVisibility() && button.innerText.trim() === ${JSON.stringify(BUY[lang])})`;

function wordsAt(input) {
  const ids = ["aria-describedby", "aria-errormessage"].flatMap((name) => (input.getAttribute(name) ?? "").split(/\s+/));
  const texts = [...input.labels, ...ids.map((id) => document.getElementById(id))];
  const visible = texts.filter((element) => element?.checkVisibility());
  return visible.map((element) => element.innerText.trim()).join(" ");
}
export const wordsAtField = (which) => `(${wordsAt})(${field(which)})`;

export const COMPLAINT = Object.freeze({
  name: Object.freeze({ message: "Bitte gib deinen Namen an.", ariaInvalid: "true" }),
  email: Object.freeze({ message: "Bitte prüf deine E-Mail-Adresse.", ariaInvalid: "true" }),
  consent: Object.freeze({ message: "Bitte setz den Haken, dann geht es weiter.", ariaInvalid: "true" }),
});
export const NO_COMPLAINT = Object.freeze({ message: "", ariaInvalid: "false" });

function complaintAt(input) {
  const hint = document.getElementById(input.getAttribute("aria-describedby"));
  return { message: hint.checkVisibility() ? hint.innerText.trim() : "", ariaInvalid: input.getAttribute("aria-invalid") ?? "false" };
}
export const complaintAtField = (tab, which) => tab.evaluate(`(${complaintAt})(${field(which)})`);
export const complaints = async (tab) => ({
  name: await complaintAtField(tab, "name"),
  email: await complaintAtField(tab, "email"),
  consent: await complaintAtField(tab, "consent"),
});

function consentShown(box) {
  const [label] = box.labels;
  return {
    checked: box.checked,
    text: label.innerText.replace(/\s+/g, " ").trim(),
    links: [...label.querySelectorAll("a")].map(({ innerText, href }) => ({ text: innerText, path: new URL(href).pathname })),
    boxes: [...document.querySelectorAll('main input[type="checkbox"]')].filter((input) => input.checkVisibility()).length,
  };
}
export const shownConsent = (tab) => tab.evaluate(`(${consentShown})(${field("consent")})`);

export const TERMS_AT_CONSENT = Object.freeze({
  de: { sentence: "Ich stimme den AGB mit Widerrufsbelehrung zu.", link: { text: "AGB mit Widerrufsbelehrung", path: "/agb/" } },
  en: { sentence: "I accept the terms and withdrawal policy.", link: { text: "terms and withdrawal policy", path: "/legal/terms/" } },
});

export const visibleControl = (pattern) => `[...${AREA}.querySelectorAll("a, button")].find((control) => control.checkVisibility() && ${pattern}.test(control.innerText.trim()))`;

export async function pressWithKeyboard(tab, pattern) {
  const focused = `(() => { const wanted = ${visibleControl(pattern)}; return Boolean(wanted) && wanted === document.activeElement; })()`;
  for (let stops = 0; stops < MOST_TAB_STOPS && !(await tab.evaluate(focused)); stops += 1) await tab.press("Tab");
  assert.ok(await tab.evaluate(focused), `Mit der Tabulatortaste nicht erreichbar: ${pattern}`);
  await tab.press("Enter");
}

export async function fill(tab, { name, email, consent }) {
  for (const [which, text] of Object.entries({ name, email })) {
    if (text === undefined) continue;
    assert.equal(await tab.evaluate(`(() => { const input = ${field(which)}; input?.focus(); input?.select(); return Boolean(input); })()`), true, `Das Feld ${which} mit sichtbarer Beschriftung fehlt`);
    await tab.type(text);
  }
  if (consent) assert.equal(await tab.evaluate(`(() => { const box = ${field("consent")}; box?.click(); return box?.checked ?? false; })()`), true, "Der Haken für die Zustimmung fehlt oder lässt sich nicht setzen");
}

export const OTHER_ACCOUNT = Object.freeze({ de: /^Anderes Konto$/, en: /^Use another account$/ });

export const VOUCHER = Object.freeze({
  de: { open: /^Gutschein einlösen$/, redeem: /^Einlösen$/, remove: /^Entfernen$/ },
  en: { open: /^Redeem a voucher$/, redeem: /^Redeem$/, remove: /^Remove$/ },
});

export async function clickOnControl(tab, pattern) {
  assert.ok(await tab.evaluate(`Boolean(${visibleControl(pattern)})`), `Auf der Seite fehlt der Knopf ${pattern}`);
  await tab.clickOn(`Knopf ${pattern}`, visibleControl(pattern));
}

export async function typeVoucher(tab, code, lang = "de") {
  if (!(await tab.evaluate(`Boolean(${field("voucher")})`))) await clickOnControl(tab, VOUCHER[lang].open);
  assert.equal(await tab.evaluate(`(() => { const input = ${field("voucher")}; input?.focus(); input?.select(); return Boolean(input); })()`), true, "Das Feld für den Gutscheincode mit sichtbarer Beschriftung fehlt");
  await tab.type(code);
}

export async function redeemVoucher(tab, code, lang = "de") {
  await typeVoucher(tab, code, lang);
  await clickOnControl(tab, VOUCHER[lang].redeem);
}

export async function buy(tab, lang = "de") {
  assert.equal(await tab.evaluate(`(() => { const button = ${buyButton(lang)}; button?.click(); return Boolean(button); })()`), true, `Der Knopf „${BUY[lang]}“ fehlt`);
}

export async function confirmedPurchases(tab) {
  await tab.until("Stripe bekommt die Bestätigung", `window.__stripeAttrappe.confirmations.length > 0`);
  await tab.settle();
  return (await seenByStripe(tab)).confirmations;
}

export async function assertNothingSent({ tab, readyRequests }) {
  await tab.settle();
  assert.deepEqual(readyRequests, [], "Der Server bekommt trotzdem checkout-bereit");
  assert.deepEqual((await seenByStripe(tab)).confirmations, [], "Bei Stripe wird trotzdem bezahlt");
}

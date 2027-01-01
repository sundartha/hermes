import assert from "node:assert/strict";
import { uhrAnhalten } from "../../../test/helpers/test-uhr.js";
import { nummerStatusText } from "../../../src/i18n/nummer-status-text.ts";
import { findPlan } from "../src/lib/plans.js";
import { builtSite, GATEWAY_URL as GATEWAY, removeBuild } from "./gebaute-seite.js";
import { answerAsStripe } from "./stripe-attrappe.js";
import { findChrome, gatewayCsp, serveSite, startBrowser } from "./neue-seite-im-browser.js";

export { GATEWAY };
export const LOGIN_TARGET = `${GATEWAY}/auth/login`;
export const PAGE = "/app";
export const PAYMENT_PATH = "/app/bezahlen";
export const HELP_TARGET = "mailto:kontakt@sundartha.com";
export const SIGNED_OUT_PATH = "/abgemeldet-beim-anbieter";
export const STATE_PATH = "/api/self-service/state";
const LOGOUT_PATH = "/auth/logout";
const PRIVATE_NUMBER_PATH = "/api/self-service/private-number";
const MINUTE_PACKS_PATH = "/api/self-service/billing/minute-packs";
const PHONE_ACTIONS = Object.freeze({
  [`${PRIVATE_NUMBER_PATH}/connect`]: "connect",
  [`${PRIVATE_NUMBER_PATH}/confirm`]: "confirm",
  [`${PRIVATE_NUMBER_PATH}/remove`]: "remove",
});

export const NUMBER = "+14155550123";
export const NUMBER_SHOWN = "+1 415 555 0123";
export const EMAIL = "kunde@example.com";
export const LONG_EMAIL = "katharina.mustermann-schulze@beispielunternehmen.example";
export const ANSWERS = "Hermes geht ran, wenn hier jemand anruft.";
export const CONNECT_TITLE = "Verbinde Hermes mit deinem Assistenten.";
export const CONNECT_TITLE_EN = "Connect Hermes to your assistant.";

export const CALL = Object.freeze({
  id: "call_lucullus",
  direction: "outbound",
  status: "completed",
  from: NUMBER,
  to: "+493023125117",
  recipientName: "Trattoria Lucullus",
  callerName: null,
  goal: "Tisch für vier am Freitag",
  summary: "Am Freitag ist um acht ein Tisch am Fenster frei.",
  startedAt: "2027-01-10T14:32:05+01:00",
  answeredAt: "2027-01-10T14:32:10+01:00",
  endedAt: "2027-01-10T14:36:10+01:00",
  transcript: [],
  result: { reached: "person", counterpartyAnswer: null, nextSteps: [] },
});

export const PHONE = Object.freeze({ width: 390, height: 844 });
export const DESKTOP = Object.freeze({ width: 1280, height: 800 });
export const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
export const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1";
const BROWSER_LANGUAGE = Object.freeze({ de: "de-DE", en: "en-US" });
const MS_PER_SECOND = 1000;
const PERIOD_END_S = Date.parse("2027-01-14T12:00:00Z") / MS_PER_SECOND;
const INCLUDED_MINUTES = 120;
const REMAINING_MINUTES = 73;
const HTTP_OK = 200;
const HTTP_NO_CONTENT = 204;
const HTTP_FOUND = 302;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;

export const ONE_MINUTE_MS = 60_000;
export const HIDEABLE_TAB = `(() => {
  let hidden = false;
  Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(Document.prototype, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  window.__verbergen = (value) => {
    hidden = value;
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  };
})();`;
const CLOCK = `(() => {
  let ahead = 0;
  for (const clock of [Date, performance]) {
    const now = clock.now.bind(clock);
    clock.now = () => now() + ahead;
  }
  window.__spaeter = (ms) => { ahead += ms; };
})();`;
export const TAB_AND_CLOCK = `${HIDEABLE_TAB}\n${CLOCK}`;
export const RESTORED_FROM_CACHE = `dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))`;
export const LEAVE_TAB = "__verbergen(true)";
export const RETURN_TO_TAB = "__verbergen(false)";

const CHROME = findChrome();
export const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

export function json(status, body) {
  return { status, type: "application/json", body: JSON.stringify(body) };
}

function subscriptionPart({ zustand, planSlug, currentPeriodEnd, cancelAtPeriodEnd, talkTimeRatio = findPlan(planSlug)?.talkTimeRatio ?? null }, booked) {
  return {
    planSlug: booked ? planSlug : null,
    currentPeriodEnd: booked ? currentPeriodEnd : null,
    cancelAtPeriodEnd,
    zustand,
    talkTimeRatio: booked ? talkTimeRatio : null,
  };
}

function quotaPart({ includedMinutes, remainingMinutes }) {
  if (remainingMinutes === null) return null;
  return { includedMinutes, usedMinutes: includedMinutes - remainingMinutes, remainingMinutes, exhausted: remainingMinutes === 0 };
}

const ACCOUNT = Object.freeze({
  language: "de",
  zustand: "aktiv",
  numberStatus: "active",
  number: NUMBER,
  accountEmail: EMAIL,
  privateNumber: null,
  handyFenster: null,
  planSlug: "business",
  includedMinutes: INCLUDED_MINUTES,
  remainingMinutes: REMAINING_MINUTES,
  currentPeriodEnd: PERIOD_END_S,
  cancelAtPeriodEnd: false,
  calls: [],
  minutePacks: null,
});

export function account(options) {
  const customer = { ...ACCOUNT, ...options };
  const { language, zustand, numberStatus, number, accountEmail, privateNumber, handyFenster, calls, minutePacks } = customer;
  const active = numberStatus === "active";
  const { numberCountry = active ? "US" : null } = customer;
  const booked = zustand === "aktiv" || zustand === "zahlung_offen";
  return json(HTTP_OK, {
    accountEmail,
    privateNumber,
    handyFenster,
    agent: { number: active ? number : "", numberCountry, numberStatus, numberStatusText: nummerStatusText(language, numberStatus) },
    subscription: subscriptionPart(customer, booked),
    quota: booked ? quotaPart(customer) : null,
    calls,
    minutePacks,
  });
}

const WINDOW_ENDS = "2099-01-01T12:00:00.000Z";
export const WAITING_FOR_CALL = Object.freeze({ bis: WINDOW_ENDS, stand: "wartet", nummer: null });
export const CALLER_HIDDEN = Object.freeze({ bis: WINDOW_ENDS, stand: "unterdrueckt", nummer: null });
export const callerSeen = (nummer) => ({ bis: WINDOW_ENDS, stand: "gesehen", nummer });

export const signedOut = () => json(HTTP_UNAUTHORIZED, { error: "unauthorized" });
export const notActivated = () => json(HTTP_FORBIDDEN, { error: "tenant_not_active" });
export const serverError = () => json(HTTP_SERVER_ERROR, { error: "internal" });
export const noConnection = () => ({ abort: true });
export const loggedOut = () => ({ status: HTTP_NO_CONTENT, type: "text/plain" });
export const loggedOutVia = (logoutUrl) => json(HTTP_OK, { logoutUrl });

export function oneLine(text) {
  return text.replace(/\s+/g, " ").trim();
}

function continuesWord(before, node) {
  const parent = node.parentElement;
  const adjacent = before?.nextSibling === parent && getComputedStyle(parent).display.startsWith("inline");
  return adjacent && /\S$/.test(before.data) && /^\S/.test(node.data);
}

function shownTexts(root = document.body) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts = [];
  let before = null;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const text = oneLine(node.data);
    const parent = node.parentElement;
    if (!text || parent.closest("script, style, noscript") || !isShown(parent)) continue;
    if (continuesWord(before, node)) texts.push(texts.pop() + text);
    else texts.push(text);
    before = node;
  }
  return texts;
}

export function isShown(element) {
  if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0;
}

export function boxOf(element) {
  const { top, bottom, left, right, height } = element.getBoundingClientRect();
  return { top, bottom, left, right, height };
}

function shownElements(selector) {
  return [...document.querySelectorAll(selector)].filter(isShown).map((element) => ({
    text: oneLine(element.innerText),
    href: element.href ?? null,
    label: element.getAttribute("aria-label"),
    ...boxOf(element),
  }));
}

function boxOfText(wanted) {
  const holders = [...document.body.querySelectorAll("*")].filter((element) => isShown(element) && oneLine(element.textContent).includes(wanted));
  return holders.length ? boxOf(holders.at(-1)) : null;
}

function shownCard() {
  return [...document.querySelectorAll("aside")].find(isShown) ?? null;
}

function cardText() {
  const card = shownCard();
  return card ? shownTexts(card).join(" ") : "";
}

function planLine() {
  const line = document.getElementById("kb-abo-wert");
  return line && isShown(line) ? oneLine(line.innerText) : "";
}

function isAccountAreaShown() {
  return Boolean(shownCard()) || /\bkopieren\b|\bcopy\b|nummer von hermes|hermes.s number/i.test(shownTexts().join(" "));
}

function shownButton(name, { exact = true, scope = document } = {}) {
  const hits = (text) => (exact ? text === name : text.includes(name));
  return [...scope.querySelectorAll("button")].find((button) => isShown(button) && [button.getAttribute("aria-label") ?? "", oneLine(button.textContent)].some(hits));
}

function callRow(name) {
  return shownButton(name, { exact: false, scope: document.querySelector("main") });
}

function openSheet() {
  const sheet = document.querySelector("dialog[open]");
  if (!sheet || !isShown(sheet)) return null;
  const buttons = [...sheet.querySelectorAll("button")].filter(isShown).map((button) => ({ text: oneLine(button.textContent), ...boxOf(button) }));
  return { ...boxOf(sheet), texts: shownTexts(sheet), buttons };
}

function whatIsShown() {
  return {
    lang: document.documentElement.lang,
    title: document.title,
    path: location.pathname,
    texts: shownTexts(),
    area: isAccountAreaShown(),
    card: cardText(),
    planLine: planLine(),
    links: shownElements("a[href]"),
    cardLinks: shownElements("aside a[href]"),
    cardButtons: shownElements("aside button"),
    footerLinks: shownElements("footer a[href]"),
    buttons: shownElements("button"),
    scrollWidth: document.documentElement.scrollWidth,
    robots: document.querySelector('meta[name="robots"]')?.content ?? null,
  };
}

export const IN_PAGE = [oneLine, continuesWord, shownTexts, isShown, boxOf, shownElements, boxOfText, shownCard, cardText, planLine, isAccountAreaShown, shownButton, callRow, openSheet, whatIsShown].map(String).join("\n");
const SHOWN = `(() => { ${IN_PAGE}; return whatIsShown(); })()`;

export function textIsShown(text) {
  return `(() => { ${IN_PAGE}; return shownTexts().join(" ").includes(${JSON.stringify(text)}); })()`;
}

export const PAYMENT_LINKS_OUTSIDE_FOOTER = `(() => { ${IN_PAGE};
  const toPayment = (selector) => shownElements(selector).filter(({ href }) => href && new URL(href).pathname === ${JSON.stringify(PAYMENT_PATH)});
  return toPayment("a[href]").length - toPayment("footer a[href]").length;
})()`;

export const EVERYTHING_IN_DOCUMENT = `[document.body.outerHTML, ...[...document.querySelectorAll("input, textarea")].map((one) => one.value)].join(" | ")`;

export const dialLinks = (seen) => seen.links.filter(({ href }) => href.startsWith("tel:")).map(({ text, href }) => ({ text, href }));

export const CARD_TEXT = `(() => { ${IN_PAGE}; return cardText(); })()`;

export function cardSays(text) {
  return `${CARD_TEXT}.includes(${JSON.stringify(text)})`;
}

const PLAN_LINE = `(() => { ${IN_PAGE}; return planLine(); })()`;

export async function planLineBecomes(tab, plan) {
  await tab.until(`Die Tarifzeile heißt genau „${plan}“`, `${PLAN_LINE} === ${JSON.stringify(plan)}`).catch(async () => {
    assert.equal(await tab.evaluate(PLAN_LINE), plan, "In der Tarifzeile der Karte steht etwas anderes");
  });
}

export const COUNTRY_LABEL = /\bLand\b|\b[Cc]ountry\b/;
const COUNTRY_LINE = Object.freeze({
  de: { US: /\bLand\b.*\bUSA\b/, CA: /\bLand\b.*\bKanada\b/ },
  en: { US: /\b[Cc]ountry\b.*\bUS\b/, CA: /\b[Cc]ountry\b.*\bCanada\b/ },
});

export function countryIsShown(lang, country) {
  return `${COUNTRY_LINE[lang][country]}.test(${CARD_TEXT})`;
}

export function linkIsShown(href) {
  return `(() => { ${IN_PAGE}; return shownElements("a[href]").some((link) => link.href === ${JSON.stringify(href)}); })()`;
}

export function clickLanguage(label) {
  return `(() => {
    const button = [...document.querySelectorAll("footer button")].find((candidate) => candidate.checkVisibility() && candidate.innerText.trim() === "${label}");
    button?.click();
    return Boolean(button);
  })()`;
}

const SAME_IN_BOTH_LANGUAGES = [NUMBER_SHOWN, EMAIL, "DE", "EN", "Hermes", "Starter", "Pro", "Claude", "Gaius Julius", "Caesar"];

export function assertTranslated(seen, other, customerData = []) {
  const everything = ({ title, texts, buttons, links }) => [title, ...texts, ...[...buttons, ...links].map(({ label }) => label).filter(Boolean)];
  const expected = [...SAME_IN_BOTH_LANGUAGES, ...customerData];
  const before = new Set(everything(other));
  const untranslated = everything(seen).filter((text) => /\p{L}/u.test(text) && before.has(text) && !expected.includes(text));
  assert.deepEqual(untranslated, [], `Diese Texte stehen auf „${other.lang}“ und „${seen.lang}“ gleich da, sind also nicht übersetzt`);
}

const loginPage = () => ({ headers: { "Content-Type": "text/html; charset=utf-8" }, body: "<!doctype html><title>Anmeldung</title><p>Anmeldung</p>" });
const plainPage = (title) => ({ status: HTTP_OK, type: "text/html; charset=utf-8", body: `<!doctype html><title>${title}</title><p>${title}</p>` });
export const WEBSITE = "https://sundartha.com";
const PAGES = { [SIGNED_OUT_PATH]: plainPage("Abgemeldet") };
const notFound = () => json(HTTP_NOT_FOUND, { error: "not_found" });

let site;
let server;
let browser;
let answerState;
let answerLogout;
let logouts = 0;
let phoneAnswers = {};
let sentPhoneRequests = [];
let answerLogin;
let minutePackAnswers = [];
let orders = [];

function answerOrder(sent) {
  orders.push(sent);
  return minutePackAnswers.length > 1 ? minutePackAnswers.shift() : minutePackAnswers[0];
}

function postAnswer(path) {
  if (path === MINUTE_PACKS_PATH) return answerOrder;
  const action = PHONE_ACTIONS[path];
  if (!action) return null;
  return (sent) => {
    sentPhoneRequests.push({ action, sent });
    return phoneAnswers[action](sent);
  };
}

function respond({ method, path, query, body }) {
  if (path === STATE_PATH) return answerState({ language: query.get("sprache") });
  if (path === LOGOUT_PATH && method === "POST") {
    logouts += 1;
    return answerLogout();
  }
  const answerPost = method === "POST" ? postAnswer(path) : null;
  if (answerPost) return answerPost(body ? JSON.parse(body) : null);
  if (PAGES[path]) return PAGES[path];
  return path.startsWith("/api/") || path.startsWith("/auth/") ? notFound() : null;
}

export async function startAccountSite() {
  site = builtSite();
  server = await serveSite(site.distDir, { csp: gatewayCsp(), respond });
  browser = await startBrowser(CHROME, server.origin);
}

export async function stopAccountSite() {
  await browser?.stop();
  await server?.close();
  removeBuild(site?.workDir);
}

function answerAsLoginOrStripe(request) {
  return request.url === LOGIN_TARGET ? answerLogin() : answerAsStripe(request);
}

function answerAsWebsiteOrGateway({ url }) {
  const { origin, pathname } = new URL(url);
  if (origin === GATEWAY) return { headers: { "Content-Type": "text/html; charset=utf-8" }, body: "<!doctype html><title>Gateway</title>" };
  if (origin !== WEBSITE) return null;
  if (pathname.startsWith("/api/")) return { status: HTTP_NOT_FOUND };
  return fetch(`${server.origin}${pathname}`).then(async (file) => ({
    status: file.status,
    headers: { "Content-Type": file.headers.get("content-type") },
    body: await file.arrayBuffer(),
  }));
}

export const siteOrigin = () => server.origin;
export const logoutCount = () => logouts;
export const minutePackOrders = () => orders;
export const phoneRequests = () => sentPhoneRequests;

export function answerStateWith(reply) {
  answerState = reply;
}

export function answerLogoutWith(reply) {
  answerLogout = reply;
}

export function answerLoginWith(reply) {
  answerLogin = reply;
}

export function backToAccountAfterLogin() {
  return { status: HTTP_FOUND, headers: { Location: `${server.origin}${PAGE}` } };
}

export function answerMinutePackOrdersWith(...answers) {
  minutePackAnswers = answers;
}

export function answerPhoneWith(replies) {
  phoneAnswers = { ...phoneAnswers, ...replies };
}

export const BROWSER_IS_AT_LOGIN = `location.href === ${JSON.stringify(LOGIN_TARGET)} && document.readyState === "complete"`;

export function loginRequests(tab) {
  return tab.requests.filter((url) => url === LOGIN_TARGET).length;
}

export function stateRequests(tab) {
  return tab.requests.filter((url) => new URL(url).pathname === STATE_PATH).length;
}

export async function openAccountTab({ size = DESKTOP, lang = "de", beforeScripts, userAgent, reply = account, onWebsite = false, testuhr = false, touch = false, reducedMotion, answer = () => null }) {
  answerStateWith(reply);
  answerLogoutWith(notFound);
  logouts = 0;
  answerPhoneWith({ connect: notFound, confirm: notFound, remove: notFound });
  answerLoginWith(loginPage);
  sentPhoneRequests = [];
  answerMinutePackOrdersWith(notFound());
  orders = [];
  const answerElsewhere = onWebsite ? answerAsWebsiteOrGateway : answerAsLoginOrStripe;
  const tab = await browser.openTab({ ...size, browserLanguage: BROWSER_LANGUAGE[lang], beforeScripts, userAgent, touch, reducedMotion, answer: (request) => answer(request) ?? answerElsewhere(request) });
  if (testuhr) await uhrAnhalten(tab);
  return tab;
}

export async function withTab(options, check) {
  const tab = await openAccountTab(options);
  try {
    await check(tab);
  } finally {
    await tab.close();
  }
}

export async function openPage(tab) {
  assert.equal(await tab.open(PAGE), HTTP_OK, `Die gebaute Website hat keine Seite ${PAGE}`);
}

export async function lookWhen(tab, what, condition) {
  await tab.until(what, condition);
  await tab.settle();
  return tab.evaluate(SHOWN);
}

export async function openWithNumber(tab) {
  await openPage(tab);
  return lookWhen(tab, `Die Nummer steht als „${NUMBER_SHOWN}“ da`, textIsShown(NUMBER_SHOWN));
}

export async function comeBackAfterAMinute(tab) {
  await tab.evaluate(LEAVE_TAB);
  await tab.evaluate(`__spaeter(${ONE_MINUTE_MS})`);
  await tab.evaluate(RETURN_TO_TAB);
}

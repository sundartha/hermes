import assert from "node:assert/strict";
import { SHOWN, buyButton, shownOrder } from "./bezahlseite.js";
import { APPLE_PAY_BUTTONS, applePayAtStripe, clickApplePay, confirmInApplePay, seenByStripe } from "./stripe-attrappe.js";

export const OR = Object.freeze({ de: "oder", en: "or" });
export const MIN_TOUCH_PX = 44;
const STRIPE_SHADOW_PX = 4;

function applePayArea({ buttons, word, shadowPx }) {
  const BOTH_SIDES = 2;
  const isShown = (element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && element.getBoundingClientRect().height > 0;
  const area = document.querySelector("dialog[open]") ?? document.querySelector("main");
  const button = buttons.filter(isShown).map((frame) => {
    const box = frame.getBoundingClientRect();
    return { left: Math.round(box.left + shadowPx), right: Math.round(box.right - shadowPx), top: Math.round(box.top + shadowPx), height: Math.round(box.height - BOTH_SIDES * shadowPx) };
  });
  const words = [...area.querySelectorAll("*")]
    .filter((element) => element.children.length === 0 && element.textContent.trim() === word && isShown(element))
    .map((element) => Math.round(element.getBoundingClientRect().top));
  return { buttons: button, words };
}
export const areaOf = (lang) => `(${applePayArea})({ buttons: ${APPLE_PAY_BUTTONS}, word: ${JSON.stringify(OR[lang])}, shadowPx: ${STRIPE_SHADOW_PX} })`;

export const applePayIsShown = (tab, lang = "de") => tab.until(`Es stehen „${OR[lang]}“ und genau ein Apple-Pay-Knopf da`, `(({ buttons, words }) => buttons.length === 1 && words.length === 1)(${areaOf(lang)})`);
export const applePayIsGone = (tab) => tab.until("Apple-Pay-Knopf und „oder“ sind weg", `(({ buttons, words }) => buttons.length === 0 && words.length === 0)(${areaOf("de")})`);

export const withApplePayOn = (visit) => ({ lang = "de", ...given }, check) =>
  visit({ search: "?tarif=starter", reducedMotion: true, ...given }, async (visitor) => {
    await shownOrder(visitor.tab);
    await visitor.tab.settle();
    const { expressElements } = await seenByStripe(visitor.tab);
    assert.equal(expressElements.length, 1, "Anzahl der Apple-Pay-Knöpfe, die die Seite bei Stripe anlegt");
    await applePayAtStripe(visitor.tab, { available: true });
    await applePayIsShown(visitor.tab, lang);
    await check(visitor);
  });

export const messagesInclude = (tab, message) => tab.until(`„${message}“ steht da`, `${SHOWN}.text.includes(${JSON.stringify(message)})`);

export async function becomeFree(tab) {
  await tab.until("Der Kaufknopf ist wieder frei", `${buyButton("de")}?.disabled === false`);
  await tab.settle();
}

export async function assertNotPaid(tab) {
  await tab.settle();
  assert.deepEqual((await seenByStripe(tab)).confirmations, [], "Bei Stripe wird trotzdem bezahlt");
}

export const BUY_WITH_APPLE_PAY = Object.freeze({ de: "Mit Apple Pay kaufen", en: "Buy with Apple Pay" });
const OWN_BUTTON = `[...document.querySelectorAll("main button")].find((button) => ${JSON.stringify(Object.values(BUY_WITH_APPLE_PAY))}.includes(button.ariaLabel) && button.checkVisibility())`;

export const applePayIsFree = (tab) => tab.until("Apple Pay ist freigegeben: Über dem Knopf von Stripe liegt keine eigene Schaltfläche mehr", `!${OWN_BUTTON}`);

export async function openApplePay(tab) {
  await applePayIsFree(tab);
  assert.equal(await clickApplePay(tab), "open", "Apple Pay öffnet sich trotz vollständiger Angaben nicht");
}

export async function payWithApplePay(tab) {
  await openApplePay(tab);
  await confirmInApplePay(tab);
}

export const reachableByMouse = (element) => `((element) => {
  element?.scrollIntoView({ block: "center", behavior: "instant" });
  const { left, top, width, height } = element?.getBoundingClientRect() ?? {};
  return Boolean(element) && document.elementFromPoint(left + width / 2, top + height / 2) === element;
})(${element})`;

const nameOf = `((element) => element.ariaLabel || element.title || element.innerText || "")`;
const MIDDLE_OF_APPLE_PAY = `((frame) => {
  frame.scrollIntoView({ block: "center", behavior: "instant" });
  const { left, top, width, height } = frame.getBoundingClientRect();
  return { left: left + width / 2, top: top + height / 2 };
})(${APPLE_PAY_BUTTONS}[0])`;

export const applePayUnderMouse = `(({ left, top }) => {
  const control = document.elementFromPoint(left, top)?.closest("button, iframe");
  return control ? ${nameOf}(control) : null;
})(${MIDDLE_OF_APPLE_PAY})`;

export async function clickOnApplePay(tab) {
  await tab.settle();
  const { left, top } = await tab.evaluate(MIDDLE_OF_APPLE_PAY);
  await tab.clickAt(left, top);
}

export async function offeredForApplePay(tab) {
  const spoken = await tab.readAloud(`document.querySelector("main")`);
  return spoken.filter(({ role, name }) => ["button", "Iframe"].includes(role) && name.includes("Apple Pay")).map(({ role, name }) => ({ role, name }));
}

export async function nextTabStop(tab) {
  await tab.press("Tab");
  return tab.evaluate(`${nameOf}(document.activeElement)`);
}

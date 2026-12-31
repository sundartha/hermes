import assert from "node:assert/strict";
import { APPLE_PAY_BUTTONS, clickApplePay, confirmInApplePay } from "./stripe-attrappe.js";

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

export async function openApplePay(tab) {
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

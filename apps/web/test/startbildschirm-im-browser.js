import { inScope } from "./startseite-im-browser.js";

export const PHONE_LABEL = Object.freeze({
  en: "A phone is ringing: your AI assistant is calling through Hermes.",
  de: "Ein Handy klingelt: Dein KI-Assistent ruft über Hermes an.",
});
export const PHONE_UNDER_TEST = "[data-telefon-im-test]";

export const FULLY_SHOWN = 0.9;
export const ASSISTANT_OF_LOGO = Object.freeze({ claude: "Claude", openai: "ChatGPT", gemini: "Gemini", muse: "Muse" });
const PHONE_LABELS = Object.values(PHONE_LABEL);

const CONSTANTS = `const FULLY_SHOWN = ${FULLY_SHOWN};
const ASSISTANT_OF_LOGO = ${JSON.stringify(ASSISTANT_OF_LOGO)};
const PHONE_LABELS = ${JSON.stringify(PHONE_LABELS)};
const PHONE_UNDER_TEST = ${JSON.stringify(PHONE_UNDER_TEST)};`;

export function phoneOnStart() {
  return document.querySelector(PHONE_UNDER_TEST) ?? inScope("[aria-label]").find((element) => PHONE_LABELS.includes(element.getAttribute("aria-label")));
}

export function opacityOf(element) {
  let opacity = 1;
  for (let part = element; part; part = part.parentElement) opacity *= Number(getComputedStyle(part).opacity);
  return opacity;
}

export function assistantInHeadline() {
  const names = Object.values(ASSISTANT_OF_LOGO);
  const headline = inScope("h1")[0];
  const holder = headline && [...headline.querySelectorAll("*"), headline].find((element) => names.includes(element.textContent.trim()));
  return holder && opacityOf(holder) >= FULLY_SHOWN ? holder.textContent.trim() : null;
}

export function namesOnPhone() {
  const phone = phoneOnStart();
  const names = Object.values(ASSISTANT_OF_LOGO);
  const labels = inScope("*").filter((element) => phone?.contains(element) && !element.children.length && names.includes(element.textContent.trim()));
  return labels.filter((label) => opacityOf(label) >= FULLY_SHOWN).map((label) => label.textContent.trim());
}

export function assistantOnPhone() {
  const phone = phoneOnStart();
  const shown = inScope("img").filter((picture) => phone?.contains(picture) && opacityOf(picture) >= FULLY_SHOWN);
  const logos = Object.keys(ASSISTANT_OF_LOGO).filter((logo) => shown.some((picture) => picture.src.includes(`logo-${logo}`)));
  if (logos.length === 0) return null;
  return [...new Set([...logos.map((logo) => ASSISTANT_OF_LOGO[logo]), ...namesOnPhone()])].join(" und ");
}

function watchAssistants() {
  const seen = [];
  window.callsSeen = seen;
  const look = () => {
    if (window.callsSeen !== seen) return;
    const call = { headline: assistantInHeadline(), phone: assistantOnPhone() };
    const last = seen.at(-1);
    if (call.headline && call.phone && !(last?.headline === call.headline && last?.phone === call.phone)) seen.push(call);
    requestAnimationFrame(look);
  };
  look();
}

export const CALLER_FUNCTIONS = [CONSTANTS, phoneOnStart, opacityOf, assistantInHeadline, namesOnPhone, assistantOnPhone, watchAssistants];

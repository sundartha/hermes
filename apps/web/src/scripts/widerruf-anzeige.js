import { applyStaticTranslations } from "../lib/i18n.js";

const status = document.querySelector("[data-widerruf-status]");
const result = document.querySelector("[data-widerruf-result]");

function element(tag, { key, text }) {
  const node = document.createElement(tag);
  if (key) node.dataset.i18n = key;
  if (text) node.textContent = text;
  return node;
}

export const line = (key) => element("p", { key });
export const value = (text) => element("p", { text });

function fillInPageLanguage(container, nodes) {
  container.replaceChildren(...nodes);
  applyStaticTranslations(container, document.documentElement.lang);
}

export async function sendWithNotice(button, sendingKey, send) {
  button.toggleAttribute("disabled", true);
  result.hidden = true;
  fillInPageLanguage(status, [line(sendingKey)]);
  const outcome = await send();
  status.replaceChildren();
  button.toggleAttribute("disabled", false);
  return outcome;
}

export function showResult(nodes) {
  fillInPageLanguage(result, nodes);
  result.hidden = false;
  result.focus();
}

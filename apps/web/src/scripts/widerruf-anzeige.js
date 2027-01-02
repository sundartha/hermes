const sentences = document.querySelector("[data-widerruf-saetze]").content;
const status = document.querySelector("[data-widerruf-status]");
const result = document.querySelector("[data-widerruf-result]");

export const line = (key) => sentences.querySelector(`[data-satz="${key}"]`).cloneNode(true);

export function value(text) {
  const node = document.createElement("p");
  node.className = "form-angabe";
  node.textContent = text;
  return node;
}

export async function sendWithNotice(button, sendingKey, send) {
  button.toggleAttribute("disabled", true);
  result.hidden = true;
  status.replaceChildren(line(sendingKey));
  const outcome = await send();
  status.replaceChildren();
  button.toggleAttribute("disabled", false);
  return outcome;
}

export function showResult(nodes) {
  result.replaceChildren(...nodes);
  result.hidden = false;
  result.focus();
}

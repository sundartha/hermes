import { t } from "../../lib/i18n.js";
import { copyText } from "../gestaltung/kopieren.js";

const FEEDBACK_MS = 1800;

export function copyButton(parts) {
  const { button, hint, shown, done, marked, label = "konto.kopieren" } = parts;
  let value = "";
  let resting = "";
  let feedbackTimer = null;

  function showResting() {
    clearTimeout(feedbackTimer);
    button.textContent = t(label);
    hint.textContent = resting;
  }

  button.addEventListener("click", async () => {
    const copied = await copyText(value, shown);
    showResting();
    hint.textContent = t(copied ? done : marked);
    if (!copied) return;
    button.textContent = t("konto.kopiert");
    feedbackTimer = setTimeout(showResting, FEEDBACK_MS);
  });

  return {
    offer(text, restingHint = "") {
      value = text;
      resting = restingHint;
      showResting();
    },
  };
}

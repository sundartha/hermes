import { applyStaticTranslations, getLang } from "../lib/i18n.js";
import { sendWiderruf } from "../lib/widerruf.js";
import { wireSprachwahl } from "./sprachwahl.js";

const form = document.querySelector("[data-widerruf-form]");
const intro = document.querySelector("[data-widerruf-intro]");
const status = document.querySelector("[data-widerruf-status]");
const result = document.querySelector("[data-widerruf-result]");
const button = form.querySelector("button");

function element(tag, { key, text }) {
  const node = document.createElement(tag);
  if (key) node.dataset.i18n = key;
  if (text) node.textContent = text;
  return node;
}

const line = (key) => element("p", { key });
const value = (text) => element("p", { text });

function linesFor(outcome, email) {
  if (outcome.kind === "received") {
    const mail = outcome.confirmationSent
      ? [line("widerrufMailSent"), value(email)]
      : [line("widerrufMailPending")];
    return [line("widerrufReceived"), line("widerrufReceivedAt"), value(outcome.receivedAt), ...mail];
  }
  const reason =
    outcome.kind === "rejected"
      ? [line("widerrufRejected"), line(outcome.advice)]
      : [line("widerrufUnclear"), line("widerrufMayHaveArrived")];
  return [...reason, line("widerrufContact")];
}

function show(outcome, email) {
  result.replaceChildren(...linesFor(outcome, email));
  applyStaticTranslations(result);
  const received = outcome.kind === "received";
  form.hidden = received;
  intro.hidden = received;
  result.hidden = false;
  result.focus();
}

async function submit(event) {
  event.preventDefault();
  if (button.disabled) return;
  form.elements.sprache.value = getLang();
  const fields = [...new FormData(form)];
  button.disabled = true;
  result.hidden = true;
  status.replaceChildren(line("widerrufSending"));
  applyStaticTranslations(status);
  const outcome = await sendWiderruf(fields);
  status.replaceChildren();
  button.disabled = false;
  show(outcome, new URLSearchParams(fields).get("email"));
}

form.addEventListener("submit", submit);
wireSprachwahl();

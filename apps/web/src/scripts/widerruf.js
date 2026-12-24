import { getLang } from "../lib/i18n.js";
import { fetchWiderrufPrefill, sendWiderruf } from "../lib/widerruf.js";
import { wireSprachwahl } from "./sprachwahl.js";
import { line, sendWithNotice, showResult, value } from "./widerruf-anzeige.js";

const form = document.querySelector("[data-widerruf-form]");
const intro = document.querySelector("[data-widerruf-intro]");
const button = form.querySelector("button");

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
  const received = outcome.kind === "received";
  form.hidden = received;
  intro.hidden = received;
  showResult(linesFor(outcome, email));
}

async function submit(event) {
  event.preventDefault();
  if (button.disabled) return;
  form.elements.sprache.value = getLang();
  const fields = [...new FormData(form)];
  const outcome = await sendWithNotice(button, "widerrufSending", () => sendWiderruf(fields));
  show(outcome, new URLSearchParams(fields).get("email"));
}

const FIELD_NAMES = ["name", "vertrag", "email"];
const typed = new Set();

async function prefill() {
  const account = await fetchWiderrufPrefill();
  if (!account) return;
  for (const name of FIELD_NAMES) {
    const field = form.elements[name];
    if (typeof account[name] === "string" && !typed.has(name) && !field.value) field.value = account[name];
  }
}

for (const name of FIELD_NAMES) form.elements[name].addEventListener("input", () => typed.add(name));
form.addEventListener("submit", submit);
prefill();
wireSprachwahl();

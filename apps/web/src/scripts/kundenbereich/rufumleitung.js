import { AUTH_STATE, agentInfo } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { wireSheet } from "./blatt.js";
import { nobodyAnswers } from "./karte.js";
import { copyButton } from "./kopierknopf.js";
import { section } from "./sitzung.js";

const SECONDS_UNTIL_FORWARD = 15;
const forwardingCode = (number) => `**61*${number}**${SECONDS_UNTIL_FORWARD}#`;

const byId = (id) => document.getElementById(id);
const row = byId("kb-umleitung-zeile");
const opener = byId("kb-umleitung-oeffnen");
const sheet = byId("kb-umleitung");
const sheetBody = byId("kb-umleitung-rumpf");
const drawer = wireSheet("kb-umleitung");
const shownCode = byId("kb-code");
const intro = byId("kb-umleitung-text");
const dial = byId("kb-code-waehlen");
const iphone = byId("kb-code-iphone");
const copy = copyButton({
  button: byId("kb-code-kopieren"),
  hint: byId("kb-code-hinweis"),
  shown: shownCode,
  done: "konto.codeInAblage",
  marked: "konto.codeMarkiert",
});

const onAndroid = /Android/.test(navigator.userAgent);
const cannotDialStarCodes = /iPhone/.test(navigator.userAgent);

function select({ state, data }) {
  const number = state === AUTH_STATE.AUTHENTICATED ? agentInfo(data).number : "";
  return number ? { number, nobody: nobodyAnswers(data) } : null;
}

function draw(view) {
  const number = view?.number;
  const introKey = view?.nobody ? "konto.umTextStill" : "konto.umText";
  intro.setAttribute("data-i18n", introKey);
  intro.textContent = t(introKey);
  row.hidden = !number;
  if (!number && sheet.open) drawer.shut();
  const code = number ? forwardingCode(number) : "";
  shownCode.textContent = code;
  copy.offer(code);
  dial.hidden = !(number && onAndroid);
  if (dial.hidden) dial.removeAttribute("href");
  else dial.href = `tel:${code.replaceAll("#", "%23")}`;
  iphone.hidden = !cannotDialStarCodes;
}

opener.addEventListener("click", () => {
  drawer.open();
  sheetBody.scrollTop = 0;
});
sheet.addEventListener("close", () => opener.focus({ preventScroll: true }));
section({ select, draw });

import { AUTH_STATE, agentInfo } from "../../lib/api.js";
import { copyButton } from "./kopierknopf.js";
import { section } from "./sitzung.js";

const SECONDS_UNTIL_FORWARD = 15;
const forwardingCode = (number) => `**61*${number}**${SECONDS_UNTIL_FORWARD}#`;

const byId = (id) => document.getElementById(id);
const area = byId("kb-umleitung");
const shownCode = byId("kb-code");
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
  return (state === AUTH_STATE.AUTHENTICATED && agentInfo(data).number) || null;
}

function draw(number) {
  area.hidden = !number;
  const code = number ? forwardingCode(number) : "";
  shownCode.textContent = code;
  copy.offer(code);
  dial.hidden = !(number && onAndroid);
  if (dial.hidden) dial.removeAttribute("href");
  else dial.href = `tel:${code.replaceAll("#", "%23")}`;
  iphone.hidden = !cannotDialStarCodes;
}

section({ select, draw });

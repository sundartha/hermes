import {
  AUTH_STATE,
  CALL_DIRECTION,
  callStatusKind,
  callsFrom,
  callSummary,
  counterpartyNumber,
  isAgentTurn,
  transcriptFrom,
} from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { el } from "../../lib/render.js";
import { callLongTime, callShortTime, fill, talkMinutes } from "../../lib/subscribe.js";
import { wireSheet } from "./blatt.js";
import { section } from "./sitzung.js";

const SHOWN_AT_FIRST = 3;
const STATUS_KEYS = Object.freeze({ failed: "konto.nichtZustande", cancelled: "konto.abgebrochen", active: "konto.laeuft" });
const ARROW_OUT = "M7 17 17 7M9 7h8v8";
const ARROW_IN = "M17 7 7 17M15 17H7V9";
const CHEVRON = "M6 9l6 6 6-6";
const SVG_NS = "http://www.w3.org/2000/svg";

const byId = (id) => document.getElementById(id);
const area = byId("kb-anrufe");
const list = byId("kb-anrufliste");
const empty = byId("kb-kein-anruf");
const more = byId("kb-mehr");
const sheet = byId("kb-zettel");
const sheetKind = byId("kb-zettel-art");
const sheetName = byId("kb-zettel-name");
const sheetBody = byId("kb-zettel-rumpf");
const inList = window.matchMedia("(min-width: 1100px)");

let calls = [];
let showAll = false;
let openId = null;
let lastOpenedId = null;
let reading = false;

const drawer = wireSheet({ sheet, handle: byId("kb-zettel-kopf"), closeButton: byId("kb-zettel-zu") });

const node = (tag, className, text) => el(document, tag, className, text);
const isOutbound = (call) => call.direction === CALL_DIRECTION.OUTBOUND;
const missedByHermes = (call) => !isOutbound(call) && ["failed", "cancelled"].includes(callStatusKind(call));
const nameOf = (call) => call.recipientName || call.callerName || counterpartyNumber(call) || t("konto.unbekannt");
const statusText = (call) => (STATUS_KEYS[callStatusKind(call)] ? t(STATUS_KEYS[callStatusKind(call)]) : "");

function directionText(call) {
  if (isOutbound(call)) return t("konto.hatAngerufen");
  return t(missedByHermes(call) ? "konto.eingehend" : "konto.hatAbgenommen");
}

function subjectOf(call) {
  if (isOutbound(call)) return call.goal || "";
  return call.result?.outcome || (missedByHermes(call) ? "" : t("konto.fuerDich"));
}

const rowOf = (id) => [...list.children].find((item) => item.dataset.id === id)?.querySelector(".kb-zeile");

function shortLength(call) {
  const minutes = talkMinutes(call);
  return statusText(call) || (minutes ? fill(t("konto.min"), { minuten: minutes }) : "");
}

function longLength(call) {
  const minutes = talkMinutes(call);
  if (statusText(call) || !minutes) return "";
  return minutes === 1 ? t("konto.dauer1") : fill(t("konto.dauerN"), { minuten: minutes });
}

function icon(className, path) {
  const holder = node("span", className);
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(SVG_NS, "path");
  line.setAttribute("d", path);
  svg.append(line);
  holder.append(svg);
  return holder;
}

const directionIcon = (call) => icon(`kb-richtung ${isOutbound(call) ? "ist-aus" : "ist-ein"}`, isOutbound(call) ? ARROW_OUT : ARROW_IN);

function definitions(className, entries) {
  const dl = node("dl", className);
  for (const [key, ...values] of entries) {
    const lines = values.filter(Boolean);
    if (!lines.length) continue;
    const dd = node("dd");
    dd.append(...lines.map((line) => node("span", null, line)));
    dl.append(node("dt", null, t(key)), dd);
  }
  return dl;
}

function turns(call) {
  const ol = node("ol", "kb-reden");
  for (const turn of transcriptFrom(call)) {
    const li = node("li", isAgentTurn(turn) ? "ist-hermes" : null);
    li.append(node("b", null, isAgentTurn(turn) ? "Hermes" : nameOf(call)), node("span", null, turn.text));
    ol.append(li);
  }
  return ol;
}

function conversation(call) {
  if (callStatusKind(call) !== "active" || !transcriptFrom(call).length) return [];
  const toggle = node("button", "kb-nachlesen", t(reading ? "konto.ausblenden" : "konto.nachlesen"));
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", String(reading));
  toggle.addEventListener("click", () => {
    reading = !reading;
    draw(calls);
  });
  return reading ? [toggle, turns(call)] : [toggle];
}

function story(call) {
  const paragraphs = [["kb-ergebnis", call.result?.outcome], ["kb-summe", callSummary(call)]];
  return [
    ...paragraphs.filter(([, text]) => text).map(([className, text]) => node("p", className, text)),
    definitions("kb-punkte", [
      ["konto.zugesagt", ...(call.result?.counterpartyCommitments ?? [])],
      ["konto.naechste", ...(call.result?.nextSteps ?? []).map(({ what }) => what)],
    ]),
    ...conversation(call),
  ];
}

const numberEntry = (call) => ["konto.eckNummer", counterpartyNumber(call)];

function report(call) {
  const holder = node("div", "kb-bericht");
  const main = node("div");
  main.append(...story(call));
  holder.append(main, definitions("kb-eck", [
    numberEntry(call),
    ["konto.eckWann", callLongTime(call.startedAt)],
    ["konto.eckDauer", longLength(call)],
    ["konto.eckStand", statusText(call)],
  ]));
  return holder;
}

function row(call) {
  const button = node("button", "kb-zeile");
  button.type = "button";
  const who = node("span", "kb-wer");
  who.append(node("b", null, nameOf(call)), " ", node("span", null, subjectOf(call)));
  const when = node("span", "kb-wann");
  when.append(node("b", null, callShortTime(call.startedAt)), " ", node("span", null, shortLength(call)));
  button.append(directionIcon(call), node("span", "kb-nur-vorlesen", directionText(call)), " ", who, " ", when, icon("kb-winkel", CHEVRON));
  button.addEventListener("click", () => toggleCall(call.id));
  return button;
}

function item(call) {
  const li = node("li", "kb-anruf");
  li.dataset.id = call.id;
  const button = row(call);
  li.append(button);
  if (!inList.matches) {
    button.setAttribute("aria-haspopup", "dialog");
    return li;
  }
  const open = call.id === openId;
  button.setAttribute("aria-expanded", String(open));
  li.classList.toggle("ist-offen", open);
  if (open) li.append(report(call));
  return li;
}

function applyVisibility() {
  let hidden = 0;
  for (const [index, entry] of [...list.children].entries()) {
    const below = !showAll && index >= SHOWN_AT_FIRST && entry.dataset.id !== lastOpenedId;
    entry.toggleAttribute("hidden", below);
    if (below) hidden += 1;
  }
  more.hidden = !hidden && !(showAll && calls.length > SHOWN_AT_FIRST);
  more.setAttribute("aria-expanded", String(showAll));
  const label = node("span", null, t(showAll ? "konto.weniger" : "konto.mehr"));
  more.replaceChildren(label);
  if (!showAll) more.append(" ", node("i", null, fill(t("konto.aeltere"), { anzahl: hidden })));
}

function fillSheet(call) {
  const scrolled = sheetBody.scrollTop;
  sheetKind.replaceChildren(directionIcon(call), node("span", null, directionText(call)));
  sheetName.textContent = nameOf(call);
  const when = [callLongTime(call.startedAt), statusText(call) || longLength(call)].filter(Boolean).join(" · ");
  sheetBody.replaceChildren(node("p", "kb-zettel-wann", when), ...story(call), definitions("kb-eck", [numberEntry(call)]));
  sheetBody.scrollTop = scrolled;
}

function emptySheet() {
  for (const element of [sheetKind, sheetName, sheetBody]) element.replaceChildren();
}

function focusKeeper() {
  const focused = document.activeElement;
  const id = focused?.closest(".kb-anruf")?.dataset.id ?? openId;
  const onToggle = focused?.classList.contains("kb-nachlesen");
  if (!onToggle && !focused?.classList.contains("kb-zeile")) return () => {};
  return () => {
    const scope = sheet.open ? sheetBody : rowOf(id)?.parentElement;
    const target = onToggle ? scope?.querySelector(".kb-nachlesen") : rowOf(id);
    target?.focus({ preventScroll: true });
  };
}

function draw(current) {
  const restoreFocus = focusKeeper();
  calls = current ?? [];
  area.hidden = !current;
  empty.hidden = !current || calls.length > 0;
  const open = calls.find((call) => call.id === openId);
  if (!open) openId = null;
  if (!current) {
    showAll = false;
    lastOpenedId = null;
  }
  list.replaceChildren(...calls.map(item));
  applyVisibility();
  if (open && !inList.matches) fillSheet(open);
  else {
    if (sheet.open) drawer.shut();
    emptySheet();
  }
  restoreFocus();
}

function toggleCall(id) {
  openId = inList.matches && openId === id ? null : id;
  lastOpenedId = id;
  reading = false;
  draw(calls);
  if (openId && !inList.matches) {
    drawer.open();
    sheetBody.scrollTop = 0;
  }
}

more.addEventListener("click", () => {
  showAll = !showAll;
  if (!showAll) {
    const openBelow = calls.findIndex((call) => call.id === openId) >= SHOWN_AT_FIRST;
    if (openBelow) openId = null;
    lastOpenedId = null;
  }
  draw(calls);
  more.focus({ preventScroll: true });
});

sheet.addEventListener("close", () => {
  const id = openId;
  if (sheet.open || inList.matches || !id) return;
  openId = null;
  emptySheet();
  rowOf(id)?.focus();
});

inList.addEventListener("change", () => {
  openId = null;
  draw(area.hidden ? null : calls);
});

section({
  select: ({ state, data }) => (state === AUTH_STATE.AUTHENTICATED ? { calls: callsFrom(data), today: new Date().toDateString() } : null),
  draw: (shown) => draw(shown?.calls ?? null),
});

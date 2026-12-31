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
import { callLongTime, callShortTime, dueTime, fill, mehrverbrauch } from "../../lib/subscribe.js";
import { wireSheet } from "./blatt.js";
import { section } from "./sitzung.js";

const SHOWN_AT_FIRST = 4;
const SHOWN_ON_PHONE = 3;
const FEW_CALLS = 2;
const ROOM_FOR_ONE_IDEA_REM = 16;
const ROUNDING_PX = 1;
const PHONE = matchMedia("(max-width: 559.98px)");
const STATUS_KEYS = Object.freeze({ failed: "konto.nichtZustande", cancelled: "konto.abgebrochen", active: "konto.laeuft" });
const ANSWER_KEYS = Object.freeze({ agreed: "konto.zugesagt", declined: "konto.abgelehnt" });
const HEADS = Object.freeze(["alexander", "aphrodite", "marcus", "napoleon", "socrates"]);
const ARROW_OUT = "M7 17 17 7M9 7h8v8";
const ARROW_IN = "M17 7 7 17M15 17H7V9";
const SVG_NS = "http://www.w3.org/2000/svg";

const byId = (id) => document.getElementById(id);
const area = byId("kb-anrufe");
const list = byId("kb-anrufliste");
const more = byId("kb-mehr");
const roll = byId("kb-anrufe-rolle");
const ideas = byId("kb-ideen");
const ideasHint = byId("kb-ideen-hinweis");
const card = byId("kb-karte");
const sheet = byId("kb-anruf");
const sheetTitle = byId("kb-anruf-titel");
const sheetBody = byId("kb-anruf-rumpf");

let calls = [];
let showAll = false;
let openId = null;
let lastOpenedId = null;
let reading = false;

const drawer = wireSheet("kb-anruf");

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
  return callSummary(call) || (missedByHermes(call) ? "" : t("konto.fuerDich"));
}

const rowOf = (id) => [...list.children].find((item) => item.dataset.id === id)?.querySelector(".kb-zeile");

function outcome(call, length) {
  const extra = mehrverbrauch(call);
  if (extra) return [statusText(call), extra].filter(Boolean).join(" · ");
  return statusText(call) || (call.talkedMinutes ? length : "");
}

const shortOutcome = (call) => outcome(call, fill(t("konto.min"), { minuten: call.talkedMinutes }));

function longOutcome(call) {
  const { talkedMinutes } = call;
  return outcome(call, talkedMinutes === 1 ? t("konto.dauer1") : fill(t("konto.dauerN"), { minuten: talkedMinutes }));
}

function headOf(call) {
  const sum = [...(counterpartyNumber(call) || nameOf(call))].reduce((total, sign) => total + sign.codePointAt(0), 0);
  return HEADS[sum % HEADS.length];
}

function coin(call) {
  const head = document.createElement("img");
  head.src = `/mail/bueste-${headOf(call)}.png`;
  head.alt = "";
  const holder = node("span", `kb-muenze ist-${headOf(call)}`);
  holder.append(head);
  return holder;
}

function directionIcon(call) {
  const holder = node("span", `kb-richtung ${isOutbound(call) ? "ist-aus" : "ist-ein"}`);
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(SVG_NS, "path");
  line.setAttribute("d", isOutbound(call) ? ARROW_OUT : ARROW_IN);
  svg.append(line);
  holder.append(svg);
  return holder;
}

function whoIsIt(call) {
  const holder = node("span", `kb-kopf-bild${statusText(call) && callStatusKind(call) !== "active" ? " ist-verpasst" : ""}`);
  holder.append(coin(call), directionIcon(call));
  return holder;
}

function definitions(entries) {
  const dl = node("dl", "kb-punkte");
  for (const [key, ...values] of entries) {
    const lines = values.filter(Boolean);
    if (!lines.length) continue;
    const dd = node("dd");
    dd.append(...lines.map((line) => (typeof line === "string" ? node("span", null, line) : line)));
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

function stepOwner(call, who) {
  if (who === "counterparty") return nameOf(call);
  if (who === "customer") return t("konto.schrittDu");
  return who === "assistant" ? t("konto.schrittAssistent") : "";
}

function step(call, { who, what, until }) {
  const line = node("span", null);
  const note = [stepOwner(call, who), dueTime(until)].filter(Boolean).join(" · ");
  line.append(node("span", null, what));
  if (note) line.append(" ", node("small", null, note));
  return line;
}

function report(call) {
  const answer = call.result?.counterpartyAnswer;
  const facts = [directionText(call), callLongTime(call.startedAt), longOutcome(call)].filter(Boolean).join(" · ");
  const paragraphs = [["kb-summe", callSummary(call)], ["kb-umstand", facts]];
  return [
    ...paragraphs.filter(([, text]) => text).map(([className, text]) => node("p", className, text)),
    definitions([
      ["konto.anliegen", isOutbound(call) && call.goal],
      [ANSWER_KEYS[answer?.kind], answer?.text],
      ["konto.naechste", ...(call.result?.nextSteps ?? []).map((entry) => step(call, entry))],
      ["konto.eckNummer", counterpartyNumber(call)],
    ]),
    ...conversation(call),
  ];
}

function row(call) {
  const button = node("button", "kb-zeile");
  button.type = "button";
  button.setAttribute("aria-haspopup", "dialog");
  const who = node("span", "kb-wer");
  who.append(node("b", null, nameOf(call)), " ", node("span", null, subjectOf(call)));
  const when = node("span", "kb-wann");
  when.append(node("b", null, callShortTime(call.startedAt)), " ", node("span", null, shortOutcome(call)));
  button.append(whoIsIt(call), node("span", "kb-nur-vorlesen", directionText(call)), " ", who, " ", when);
  button.addEventListener("click", () => openCall(call.id));
  return button;
}

function item(call) {
  const li = node("li", "kb-anruf");
  li.dataset.id = call.id;
  li.append(row(call));
  return li;
}

function listScrollsInside() {
  return getComputedStyle(roll).overflowY === "auto";
}

function endsWithCard() {
  return getComputedStyle(area).alignSelf === "stretch";
}

function roomBelowCalls() {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return roll.clientHeight - parseFloat(getComputedStyle(roll).paddingBottom) - list.offsetHeight >= ROOM_FOR_ONE_IDEA_REM * rem;
}

const reachesBelowCard = () => area.getBoundingClientRect().bottom > card.getBoundingClientRect().bottom + ROUNDING_PX;

function withRestingHint(measure) {
  const shown = ideasHint.textContent;
  const resting = t("konto.ideenText");
  if (shown === resting) {
    measure();
    return;
  }
  ideasHint.textContent = resting;
  measure();
  ideasHint.textContent = shown;
}

function dropIdeasBelowCard() {
  for (const idea of [...ideas.querySelectorAll(".kb-idee")].reverse()) {
    if (!reachesBelowCard()) return;
    idea.hidden = true;
  }
  ideas.hidden = true;
}

function showOlderCallsBesideCard() {
  const older = [...list.children].slice(SHOWN_AT_FIRST).filter((entry) => entry.dataset.id !== lastOpenedId);
  if (!older.length || !reachesBelowCard()) return;
  for (const entry of older) entry.hidden = true;
  more.hidden = false;
  for (const entry of older) {
    entry.hidden = false;
    if (reachesBelowCard()) {
      entry.hidden = true;
      return;
    }
  }
}

function showIdeas() {
  for (const idea of ideas.querySelectorAll(".kb-idee")) idea.hidden = false;
  if (calls.length <= FEW_CALLS) {
    ideas.hidden = !calls.length;
  } else if (endsWithCard()) {
    ideas.hidden = false;
    withRestingHint(dropIdeasBelowCard);
  } else {
    ideas.hidden = !listScrollsInside() || !roomBelowCalls();
  }
}

function applyVisibility() {
  const focused = document.activeElement;
  const everyCall = showAll || listScrollsInside() || endsWithCard();
  const shownAtFirst = PHONE.matches ? SHOWN_ON_PHONE : SHOWN_AT_FIRST;
  for (const [index, entry] of [...list.children].entries()) {
    entry.hidden = !everyCall && index >= shownAtFirst && entry.dataset.id !== lastOpenedId;
  }
  more.hidden = !list.querySelector(":scope > [hidden]");
  showIdeas();
  if (!showAll && endsWithCard()) showOlderCallsBesideCard();
  if (document.activeElement !== focused) focused.focus({ preventScroll: true });
}

function fillSheet(call) {
  const scrolled = sheetBody.scrollTop;
  sheetTitle.textContent = nameOf(call);
  sheetBody.replaceChildren(...report(call));
  sheetBody.scrollTop = scrolled;
}

function emptySheet() {
  for (const element of [sheetTitle, sheetBody]) element.replaceChildren();
}

function focusKeeper() {
  const focused = document.activeElement;
  const id = focused?.closest(".kb-anruf")?.dataset.id;
  if (id) return () => rowOf(id)?.focus({ preventScroll: true });
  if (focused?.classList.contains("kb-nachlesen")) return () => sheetBody.querySelector(".kb-nachlesen")?.focus({ preventScroll: true });
  return () => {};
}

function draw(current) {
  const restoreFocus = focusKeeper();
  calls = current ?? [];
  area.hidden = !calls.length;
  const open = calls.find((call) => call.id === openId);
  if (!open) openId = null;
  if (!current) {
    showAll = false;
    lastOpenedId = null;
  }
  list.replaceChildren(...calls.map(item));
  applyVisibility();
  if (open) fillSheet(open);
  else {
    if (sheet.open) drawer.shut();
    emptySheet();
  }
  restoreFocus();
}

function openCall(id) {
  openId = id;
  lastOpenedId = id;
  reading = false;
  draw(calls);
  drawer.open();
  sheetBody.scrollTop = 0;
}

more.addEventListener("click", () => {
  const firstOlder = list.querySelector(":scope > [hidden]");
  showAll = true;
  applyVisibility();
  firstOlder?.querySelector(".kb-zeile").focus({ preventScroll: true });
});

addEventListener("resize", applyVisibility);
document.fonts.addEventListener("loadingdone", applyVisibility);
const cardResized = new ResizeObserver(applyVisibility);
cardResized.observe(card);

const listResized = new ResizeObserver(() => {
  if (listScrollsInside()) applyVisibility();
});
for (const element of [roll, list]) listResized.observe(element);

sheet.addEventListener("close", () => {
  const id = openId;
  if (sheet.open || !id) return;
  openId = null;
  emptySheet();
  rowOf(id)?.focus();
});

section({
  select: ({ state, data }) => (state === AUTH_STATE.AUTHENTICATED ? { calls: callsFrom(data), today: new Date().toDateString() } : null),
  draw: (shown) => draw(shown?.calls ?? null),
});

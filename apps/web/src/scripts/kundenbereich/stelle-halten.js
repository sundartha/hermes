import { istGedreht, naechsterZurMitte } from "./drehen.js";

const AREAS = ".kb-band, .kb-anrufe, .kb-neu, .kb-karte, .kb-fuss";
const PARTS = ".kb-anruf, .kb-ideen, .kb-posten";
const INPUTS = Object.freeze(["pointerdown", "touchstart", "touchmove", "wheel", "keydown"]);
const BROWSER_MAY_STILL_MOVE_MS = 1000;
const HALF = 0.5;

const windowSize = () => ({ width: innerWidth, height: innerHeight });
const visible = (root, selector) => [...root.querySelectorAll(selector)].filter((element) => element.checkVisibility());

let size = windowSize();
let place = null;
let opener = null;
let holdUntil = 0;
let nextFrame = 0;

function inTheMiddle(elements) {
  return elements[naechsterZurMitte(elements.map((element) => element.getBoundingClientRect()), innerHeight * HALF)];
}

function placeInTheMiddle() {
  const area = inTheMiddle(visible(document, AREAS));
  return area ? { area, part: inTheMiddle(visible(area, PARTS)) } : null;
}

function placeAround(element) {
  const area = element.closest(AREAS);
  return area ? { area, part: element.closest(PARTS) } : null;
}

function elementAt({ area, part }) {
  if (!part) return area;
  const parts = visible(area, PARTS);
  const callId = part.dataset.id;
  return parts.find((other) => other === part || (callId && other.dataset.id === callId)) ?? parts.at(-1) ?? area;
}

const isHolding = () => performance.now() < holdUntil;

function holdPlace() {
  if (!isHolding()) return;
  elementAt(place).scrollIntoView({ block: "center", behavior: "instant" });
  nextFrame = requestAnimationFrame(holdPlace);
}

function scrolled() {
  if (isHolding() || istGedreht(size, windowSize())) return;
  place = scrollY > 0 ? placeInTheMiddle() : null;
}

function resized() {
  const before = size;
  size = windowSize();
  if (!istGedreht(before, size) || visualViewport.scale > 1) return;
  if (document.querySelector("dialog[open]")) place = opener ?? place;
  if (!place) return;
  holdUntil = performance.now() + BROWSER_MAY_STILL_MOVE_MS;
  cancelAnimationFrame(nextFrame);
  nextFrame = requestAnimationFrame(holdPlace);
}

function clicked({ target }) {
  if (!target.closest("dialog")) opener = placeAround(target);
}

function customerActed() {
  holdUntil = 0;
}

document.addEventListener("scroll", scrolled, { passive: true });
document.addEventListener("click", clicked, { capture: true });
addEventListener("resize", resized);
for (const input of INPUTS) addEventListener(input, customerActed, { capture: true, passive: true });

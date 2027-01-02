import { flyingWing } from "./fluegel-im-browser.js";
import { isShown } from "./neue-seite-im-browser.js";
import { ASSISTANT_OF_LOGO, opacityOf } from "./startbildschirm-im-browser.js";
import { HALF } from "./startseite-im-browser.js";

export function logoWing() {
  return document.querySelector("header .marke img");
}

export function assistantName() {
  const names = Object.values(ASSISTANT_OF_LOGO);
  const headline = [...document.querySelectorAll("h1")].find((element) => element.checkVisibility());
  return [...(headline?.querySelectorAll("*") ?? [])].findLast((element) => names.includes(element.textContent.trim()));
}

export function letteringOf(element) {
  const range = document.createRange();
  const pen = document.createElement("canvas").getContext("2d");
  const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(element);
  pen.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
  const [node] = element.childNodes;
  return [...node.data].map((letter, place) => {
    range.setStart(node, place);
    range.setEnd(node, place + 1);
    const line = range.getBoundingClientRect();
    const ink = pen.measureText(letter);
    const baseline = line.top + (line.height * ink.fontBoundingBoxAscent) / (ink.fontBoundingBoxAscent + ink.fontBoundingBoxDescent);
    return { letter, left: line.left, right: line.right, top: baseline - ink.actualBoundingBoxAscent, bottom: baseline + ink.actualBoundingBoxDescent };
  });
}

export function sitsBesideName(wing) {
  const name = assistantName();
  if (!name) return false;
  const letters = letteringOf(name);
  const last = letters.at(-1);
  const isRightOfName = wing.left > last.left && wing.left < last.right + wing.width;
  return isRightOfName && wing.top < last.top && wing.bottom > letters[0].top && wing.bottom < last.bottom;
}

export function lettersUnderWing() {
  const READABLE_FROM = 0.15;
  const name = assistantName();
  if (!name || opacityOf(name) < READABLE_FROM) return [];
  return letteringOf(name).filter((place) => flyingWing({ inside: place })).map(({ letter }) => `„${letter}“ von ${name.textContent.trim()}`);
}

export function isInSight(element) {
  const box = element.getBoundingClientRect();
  return isShown(element) && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
}

export function fixedWingsInSight() {
  const PLACES_WITH_HERMES_ICON = '.telefon, .hs-telefon, [data-teil="tagesplan"], [data-teil^="telefon-"], [data-teil="hermes-fenster"], [data-teil="blase"], [data-teil="gastmahl"]';
  const wings = [logoWing(), ...document.querySelectorAll('img[src*="reel-fluegel"]')];
  return wings.filter((wing) => !wing.closest(PLACES_WITH_HERMES_ICON) && isInSight(wing)).map((wing) => (wing === logoWing() ? "Logo" : wing.className || wing.dataset.teil));
}

export function middleOf(box) {
  return { left: box.left + box.width / HALF, top: box.top + box.height / HALF };
}

export function isOnLogo(wing) {
  const { logoPlace, route } = window.flight;
  if (!logoPlace || route.length > 0) return false;
  const [here, logo] = [middleOf(wing), middleOf(logoPlace)];
  return Math.hypot(here.left - logo.left, here.top - logo.top) < logoPlace.height;
}

export function atEndOfEachFrame(look) {
  const WIDTHS_BEFORE_ONE_REPEATS = 1000;
  const begin = () => {
    const probe = document.createElement("i");
    probe.style.cssText = "position: fixed; visibility: hidden; height: 1px; width: 1px";
    document.documentElement.append(probe);
    new ResizeObserver(look).observe(probe);
    const nextFrame = () => {
      requestAnimationFrame(nextFrame);
      probe.style.width = `${(parseFloat(probe.style.width) % WIDTHS_BEFORE_ONE_REPEATS) + 1}px`;
    };
    nextFrame();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", begin, { once: true });
  else begin();
}

export const WING_FUNCTIONS = [opacityOf, logoWing, assistantName, letteringOf, sitsBesideName, lettersUnderWing, isInSight, fixedWingsInSight, middleOf, isOnLogo, atEndOfEachFrame];

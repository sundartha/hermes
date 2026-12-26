import { isShown } from "./neue-seite-im-browser.js";
import { ASSISTANT_OF_LOGO } from "./startbildschirm-im-browser.js";
import { HALF } from "./startseite-im-browser.js";

export function logoWing() {
  return document.querySelector("header .marke img");
}

export function assistantName() {
  const names = Object.values(ASSISTANT_OF_LOGO);
  const headline = [...document.querySelectorAll("h1")].find((element) => element.checkVisibility());
  return [...(headline?.querySelectorAll("*") ?? [])].findLast((element) => names.includes(element.textContent.trim()));
}

export function isOver(wing, box) {
  const middle = wing.left + wing.width / HALF;
  return middle >= box.left && middle <= box.right + wing.width / HALF;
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

export const WING_FUNCTIONS = [logoWing, assistantName, isOver, isInSight, fixedWingsInSight, middleOf, isOnLogo];

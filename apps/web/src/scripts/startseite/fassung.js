import { currentAnchor } from "../../lib/home-anchors.js";
import "./handy/einrasten.js";
import { halteSprungmarke } from "./sprungmarke.js";

const module = {
  handy: () => import("./handy.js"),
  desktop: () => import("./desktop.js"),
};
const geladen = new Set();

const istSichtbar = (behaelter) => getComputedStyle(behaelter).display !== "none";

function verteileSprungziele() {
  for (const abschnitt of document.querySelectorAll("[data-fassung] [data-anker]")) {
    if (istSichtbar(abschnitt.closest("[data-fassung]"))) abschnitt.id = abschnitt.dataset.anker;
    else abschnitt.removeAttribute("id");
  }
}

function uebersetzeAltesSprungziel() {
  const anker = currentAnchor(location.hash);
  if (anker) history.replaceState(history.state, "", `#${anker}`);
}

function laden() {
  for (const [name, importieren] of Object.entries(module)) {
    const behaelter = document.querySelector(`[data-fassung="${name}"]`);
    if (!behaelter || geladen.has(name) || !istSichtbar(behaelter)) continue;
    geladen.add(name);
    importieren();
  }
}

function einrichten() {
  verteileSprungziele();
  laden();
}

verteileSprungziele();
uebersetzeAltesSprungziel();
halteSprungmarke();
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", einrichten);
else laden();
window.addEventListener("resize", einrichten);

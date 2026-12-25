import { halteSprungmarke } from "./sprungmarke.js";

const module = {
  handy: () => import("./handy.js"),
  desktop: () => import("./desktop.js"),
};
const geladen = new Set();

function laden() {
  for (const [name, importieren] of Object.entries(module)) {
    const behaelter = document.querySelector(`[data-fassung="${name}"]`);
    if (!behaelter || geladen.has(name) || getComputedStyle(behaelter).display === "none") continue;
    geladen.add(name);
    importieren();
  }
}

halteSprungmarke();
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", laden);
else laden();
window.addEventListener("resize", laden);

import { kopierknopf } from "./kopierknopf.js";

const karte = document.querySelector("dialog.vb");
const zeile = karte.querySelector(".vb-zeile");
const seite = document.documentElement;
let ausloeser;
let gedruecktAuf;

const beruhigeKopie = kopierknopf({
  knopf: zeile.querySelector(".vb-kopie"),
  quelle: zeile.querySelector("blockquote"),
  beiErgebnis: (kopiert) => zeile.classList.toggle("ganz", !kopiert),
});

function verschleiere() {
  seite.style.setProperty("--so", `${window.scrollY}px`);
}

function oeffne(knopf) {
  ausloeser = knopf;
  verschleiere();
  karte.showModal();
}

document.addEventListener("pointerdown", ({ target }) => {
  gedruecktAuf = target;
});

document.addEventListener("click", ({ target }) => {
  const knopf = target.closest("[data-verbinden]");
  if (knopf) return oeffne(knopf);
  if (target.closest("[data-wahl]")) ausloeser = null;
  const daneben = target === karte && gedruecktAuf === karte;
  if (daneben || target.closest("[data-zu]")) karte.close();
});

karte.addEventListener("close", () => {
  ausloeser?.focus({ preventScroll: true });
  zeile.classList.remove("ganz");
  beruhigeKopie();
});

window.addEventListener("scroll", () => karte.open && verschleiere(), { passive: true });

import { t } from "../../lib/i18n.js";
import { copyText } from "../gestaltung/kopieren.js";

const karte = document.querySelector("dialog.vb");
const zeile = karte.querySelector(".vb-zeile");
const auftrag = zeile.querySelector("blockquote");
const kopie = zeile.querySelector(".vb-kopie");
const seite = document.documentElement;
let ausloeser;
let gedruecktAuf;
let ruecksetzen;

function beschrifte(schluessel) {
  clearTimeout(ruecksetzen);
  kopie.dataset.i18n = schluessel;
  kopie.textContent = t(schluessel);
}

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
  beschrifte("vb.kopieren");
});

window.addEventListener("scroll", () => karte.open && verschleiere(), { passive: true });

kopie.addEventListener("click", async () => {
  const kopiert = await copyText(auftrag.textContent, auftrag);
  zeile.classList.toggle("ganz", !kopiert);
  beschrifte(kopiert ? "vb.kopiert" : "vb.markiert");
  if (kopiert) ruecksetzen = setTimeout(() => beschrifte("vb.kopieren"), Number(kopie.dataset.dauer));
});

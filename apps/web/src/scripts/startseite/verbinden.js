import { copyText } from "../gestaltung/kopieren.js";
import { kopierknopf } from "./kopierknopf.js";

const karte = document.querySelector("dialog.vb");
const zeile = karte.querySelector(".vb-zeile");
const wahl = karte.querySelector('[data-ansicht="wahl"]');
const chatgpt = karte.querySelector('[data-ansicht="chatgpt"]');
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

function zeige(ansicht) {
  wahl.hidden = ansicht !== wahl;
  chatgpt.hidden = ansicht !== chatgpt;
  karte.setAttribute("aria-labelledby", ansicht.querySelector("h2").id);
}

async function zeigeSchritteUndKopiereAdresse() {
  const adresse = chatgpt.querySelector(".vb-adresse");
  chatgpt.classList.remove("kopiert");
  zeige(chatgpt);
  chatgpt.querySelector("h2").focus();
  chatgpt.classList.toggle("kopiert", await copyText(adresse.textContent, adresse));
}

document.addEventListener("pointerdown", ({ target }) => {
  gedruecktAuf = target;
});

document.addEventListener("click", ({ target }) => {
  const knopf = target.closest("[data-verbinden]");
  if (knopf) return oeffne(knopf);
  if (target.closest("[data-chatgpt]")) return zeigeSchritteUndKopiereAdresse();
  const daneben = target === karte && gedruecktAuf === karte;
  if (daneben || target.closest("[data-zu]")) karte.close();
});

karte.addEventListener("close", () => {
  ausloeser.focus({ preventScroll: true });
  zeige(wahl);
  zeile.classList.remove("ganz");
  beruhigeKopie();
});

window.addEventListener("scroll", () => karte.open && verschleiere(), { passive: true });

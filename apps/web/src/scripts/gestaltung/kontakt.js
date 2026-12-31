import { CONTACT_WAYS } from "../../lib/kontakt.js";
import { kopierknopf } from "../startseite/kopierknopf.js";

const VERWEIS = `a[href="${CONTACT_WAYS.mailApp}"]`;

const mitZusatztaste = ({ metaKey, ctrlKey, shiftKey, altKey }) => metaKey || ctrlKey || shiftKey || altKey;

export function wireKontakt() {
  const karte = document.querySelector("dialog.kt");
  if (!karte) return;
  let gedruecktAuf;

  const beruhigeKopie = kopierknopf({ knopf: karte.querySelector(".kt-adresse button"), quelle: karte.querySelector(".kt-adresse b") });

  document.addEventListener("pointerdown", ({ target }) => {
    gedruecktAuf = target;
  });

  document.addEventListener("click", (event) => {
    const { target } = event;
    if (karte.contains(target)) {
      const daneben = target === karte && gedruecktAuf === karte;
      if (daneben || target.closest("[data-kontakt-zu]")) karte.close();
      return;
    }
    if (!target.closest(VERWEIS) || mitZusatztaste(event)) return;
    event.preventDefault();
    karte.showModal();
  });

  karte.addEventListener("close", beruhigeKopie);
}

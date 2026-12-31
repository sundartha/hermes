import { CONTACT_WAYS } from "../../lib/kontakt.js";
import { kopierknopf } from "../startseite/kopierknopf.js";

const VERWEIS = `a[href="${CONTACT_WAYS.mailApp}"]`;

const mitZusatztaste = ({ metaKey, ctrlKey, shiftKey, altKey }) => metaKey || ctrlKey || shiftKey || altKey;

export function wireKontakt() {
  const karte = document.querySelector("dialog.kt");
  const liegtDaneben = (ziel) => !karte.querySelector(".kt-innen").contains(ziel);
  let danebenGedrueckt = false;

  const beruhigeKopie = kopierknopf({ knopf: karte.querySelector(".kt-adresse button"), quelle: karte.querySelector(".kt-adresse b") });

  document.addEventListener("mousedown", ({ target }) => {
    danebenGedrueckt = liegtDaneben(target);
  });

  document.addEventListener("click", (event) => {
    const { target } = event;
    if (karte.open) {
      if ((danebenGedrueckt && liegtDaneben(target)) || target.closest("[data-kontakt-zu]")) karte.close();
      return;
    }
    const verweis = target.closest(VERWEIS);
    if (!verweis || mitZusatztaste(event)) return;
    event.preventDefault();
    verweis.focus({ preventScroll: true });
    karte.showModal();
  });

  karte.addEventListener("close", beruhigeKopie);
}

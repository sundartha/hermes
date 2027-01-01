import { CONTACT_WAYS } from "../../lib/kontakt.js";
import { kopierknopf } from "../startseite/kopierknopf.js";
import { mailhinweis } from "./mailhinweis.js";

const VERWEIS = `a[href="${CONTACT_WAYS.mailApp}"]`;

const mitZusatztaste = ({ metaKey, ctrlKey, shiftKey, altKey }) => metaKey || ctrlKey || shiftKey || altKey;

function nimmSafariDenTastaturrahmen() {
  const verweis = document.activeElement;
  verweis.blur();
  verweis.focus({ preventScroll: true, focusVisible: false });
}

export function wireKontakt() {
  const karte = document.querySelector("dialog.kt");
  const liegtDaneben = (ziel) => !karte.querySelector(".kt-innen").contains(ziel);
  let danebenGedrueckt = false;

  const beruhigeKopie = kopierknopf({ knopf: karte.querySelector(".kt-adresse button"), quelle: karte.querySelector(".kt-adresse b") });
  const beruhigeHinweis = mailhinweis({ verweis: karte.querySelector(VERWEIS), hinweis: karte.querySelector(".kt-hinweis") });

  document.addEventListener("mousedown", ({ target }) => {
    danebenGedrueckt = liegtDaneben(target);
  });

  document.addEventListener("click", (event) => {
    const { target } = event;
    if (karte.open) {
      const schliesst = (danebenGedrueckt && liegtDaneben(target)) || target.closest("[data-kontakt-zu]");
      if (!schliesst) return;
      karte.close();
      const mitZeigegeraet = event.detail > 0;
      if (mitZeigegeraet) nimmSafariDenTastaturrahmen();
      return;
    }
    const verweis = target.closest(VERWEIS);
    if (!verweis || mitZusatztaste(event)) return;
    event.preventDefault();
    verweis.focus({ preventScroll: true });
    karte.showModal();
  });

  karte.addEventListener("close", beruhigeKopie);
  karte.addEventListener("close", beruhigeHinweis);
}

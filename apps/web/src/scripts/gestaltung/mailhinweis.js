import { t } from "../../lib/i18n.js";

const FRIST_MS = 2000;
const TEXT = "kontakt.nichtsAufgegangen";

const mitFingerbedienung = matchMedia("(pointer: coarse)");

export function mailhinweis({ verweis, hinweis }) {
  let frist;

  const brichAb = () => clearTimeout(frist);

  function zeige() {
    hinweis.setAttribute("data-i18n", TEXT);
    hinweis.replaceChildren(t(TEXT));
    hinweis.scrollIntoView({ block: "nearest" });
  }

  function beruhige() {
    brichAb();
    hinweis.removeAttribute("data-i18n");
    hinweis.replaceChildren();
  }

  verweis.addEventListener("click", () => {
    brichAb();
    frist = setTimeout(zeige, FRIST_MS);
  });
  window.addEventListener("blur", () => {
    if (!mitFingerbedienung.matches) brichAb();
  });
  document.addEventListener("visibilitychange", beruhige);

  return beruhige;
}

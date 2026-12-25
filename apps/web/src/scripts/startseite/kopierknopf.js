import { t } from "../../lib/i18n.js";
import { copyText } from "../gestaltung/kopieren.js";

const RUECKMELDUNG_MS = 1800;

export function kopierknopf({ knopf, quelle, beiErgebnis = () => {} }) {
  const ruhetext = knopf.dataset.i18n;
  let ruecksetzen;

  function beschrifte(schluessel) {
    clearTimeout(ruecksetzen);
    knopf.setAttribute("data-i18n", schluessel);
    knopf.replaceChildren(t(schluessel));
  }

  const beruhige = () => beschrifte(ruhetext);

  knopf.addEventListener("click", async () => {
    const kopiert = await copyText(quelle.textContent, quelle);
    beiErgebnis(kopiert);
    beschrifte(kopiert ? "vb.kopiert" : "vb.markiert");
    if (kopiert) ruecksetzen = setTimeout(beruhige, RUECKMELDUNG_MS);
  });

  return beruhige;
}

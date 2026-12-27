import { applyStaticTranslations, t } from "../../lib/i18n.js";
import { spieleAb } from "./einmal-sichtbar.js";

const ATTRIBUTE = ["i18n", "i18nAttr"];
const GRUND = { i18n: "grund", i18nAttr: "grundAttr" };

function schluesselFuer(grund, wahl) {
  const [attribut, schluessel] = grund.includes(":") ? grund.split(":") : [null, grund];
  const anderer = `${schluessel}.${wahl}`;
  if (t(anderer) === anderer) return grund;
  return attribut ? `${attribut}:${anderer}` : anderer;
}

export function lassAuswaehlen(auswahl) {
  const abschnitt = auswahl.closest("section");
  const bild = abschnitt.querySelector("[data-einmal]");
  const knoepfe = [...auswahl.querySelectorAll("button")];

  auswahl.addEventListener("click", ({ target }) => {
    const gewaehlt = target.closest("button");
    if (!gewaehlt) return;
    for (const knopf of knoepfe) knopf.setAttribute("aria-pressed", knopf === gewaehlt);
    for (const teil of bild.querySelectorAll("[data-i18n], [data-i18n-attr]")) {
      for (const art of ATTRIBUTE.filter((name) => teil.dataset[name])) {
        teil.dataset[GRUND[art]] ??= teil.dataset[art];
        teil.dataset[art] = schluesselFuer(teil.dataset[GRUND[art]], gewaehlt.value);
      }
    }
    applyStaticTranslations(bild);
    spieleAb(bild);
  });
}

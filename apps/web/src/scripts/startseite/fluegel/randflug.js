import daten from "../../../lib/startseite/fluegel.json";
import { merkbar } from "../../geschichte/masse.js";
import { hindernisseIn } from "./hindernisse.js";
import { luftBei, mische } from "./start.js";
import { geradeausBei, hoeheBei, nachDraussen, planeUmweg, randBei } from "./umweg.js";

const { umweg: MASS } = daten.bahn;

const rechterRand = merkbar(() => document.documentElement.clientWidth);

export const hinterDemRand = (breite) => rechterRand() + breite;

export const wechselVon = merkbar((vorher, abschnitt) => {
  const { top } = abschnitt.getBoundingClientRect();
  const { top: anfang, bottom: ende } = vorher.getBoundingClientRect();
  const zierstreifen = Math.max(0, top - ende);
  const ragtHeraus = Math.max(0, ende - anfang + parseFloat(getComputedStyle(vorher).scrollMarginTop) - innerHeight);
  const nochZuUeberfliegen = ragtHeraus <= MASS.hoechstensHoeher * innerHeight ? ragtHeraus : 0;
  const nochZuScrollen = document.documentElement.scrollHeight - innerHeight - scrollY;
  return { weg: Math.max(1, innerHeight + nochZuUeberfliegen + zierstreifen - Math.max(0, top - nochZuScrollen)), rest: Math.max(0, Math.min(top, nochZuScrollen)) };
});

export function neuerWechselflug() {
  let plan = null;
  let gilt = "";
  return (von, nach, anteil) => {
    const { weg: ganz, rest } = wechselVon(von.abschnitt, nach.abschnitt);
    const fenster = rechterRand();
    const [ab, an] = [
      { ...von.lage, oben: von.lage.oben - rest + ganz },
      { ...nach.lage, oben: nach.lage.oben - rest },
    ];
    const fuer = [von.abschnitt.className, nach.abschnitt.className, fenster, innerHeight, document.documentElement.lang].join();
    if (anteil === 0 || anteil === 1) gilt = "";
    else if (gilt !== fuer) {
      const hindernisse = [von, nach].flatMap(({ abschnitt, zuSehen = abschnitt }) => hindernisseIn(zuSehen, rest));
      plan = planeUmweg({ ab, an, hindernisse, ganz, fenster, darfHinaus: von.darfHinaus === true, ruhe: MASS.ruhe[von.ruhe ?? "sonst"] });
      gilt = fuer;
    }
    if (gilt === "") return anteil === 0 ? von.lage : nach.lage;
    const [versatz, groesse, hinaus] = plan(anteil);
    const gerade = geradeausBei(ab, an, anteil);
    const breite = gerade.breite * groesse;
    const dreh = mische(ab.dreh, an.dreh, anteil);
    const [linkerRand, rechterRandDort] = randBei(anteil, breite, { ab, an, fenster });
    return {
      links: Math.max(linkerRand, Math.min(rechterRandDort + nachDraussen(breite, dreh, hinaus), gerade.links + versatz)),
      oben: Math.max(hoeheBei(gerade, { groesse, anteil }), Math.min(1, luftBei(anteil)) * MASS.spannweite.oben * breite),
      breite,
      dreh,
      luft: Math.max(mische(ab.luft, an.luft, anteil), luftBei(anteil)),
    };
  };
}

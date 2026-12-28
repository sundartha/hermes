import daten from "../../../lib/startseite/fluegel.json";
import { hindernisseIn } from "./hindernisse.js";
import { luftBei, mische } from "./start.js";
import { geradeausBei, planeUmweg } from "./umweg.js";

const { umweg: MASS } = daten.bahn;

const rechterRand = () => document.documentElement.clientWidth;

export const hinterDemRand = (breite) => rechterRand() + breite;

function imFenster(links, breite, { ab, an, fenster }) {
  const { spannweite } = MASS;
  const fliegtHinaus = Math.max(ab.links, an.links) > fenster;
  return fliegtHinaus ? links : Math.max(spannweite.links * breite, Math.min(fenster - spannweite.rechts * breite, links));
}

export function wechselZu(abschnitt) {
  const { top } = abschnitt.getBoundingClientRect();
  const nochZuScrollen = document.documentElement.scrollHeight - innerHeight - scrollY;
  return { weg: Math.max(1, innerHeight - Math.max(0, top - nochZuScrollen)), rest: Math.max(0, Math.min(top, nochZuScrollen)) };
}

export function neuerWechselflug() {
  let plan = null;
  let gilt = "";
  return (von, nach, anteil) => {
    const { weg: ganz, rest } = wechselZu(nach.abschnitt);
    const fenster = rechterRand();
    const [ab, an] = [
      { ...von.lage, oben: von.lage.oben - rest + ganz },
      { ...nach.lage, oben: nach.lage.oben - rest },
    ];
    const fuer = [von.abschnitt.className, nach.abschnitt.className, fenster, innerHeight, document.documentElement.lang].join();
    if (anteil === 0 || anteil === 1) gilt = "";
    else if (gilt !== fuer) {
      const hindernisse = [von, nach].flatMap(({ abschnitt, zuSehen = abschnitt }) => hindernisseIn(zuSehen, rest));
      plan = planeUmweg({ ab, an, hindernisse, ganz, fenster });
      gilt = fuer;
    }
    if (gilt === "") return anteil === 0 ? von.lage : nach.lage;
    const [versatz, groesse] = plan(anteil);
    const gerade = geradeausBei(ab, an, anteil);
    const breite = gerade.breite * groesse;
    return {
      links: imFenster(gerade.links + versatz, breite, { ab, an, fenster }),
      oben: Math.max(gerade.oben, Math.min(1, luftBei(anteil)) * MASS.spannweite.oben * breite),
      breite,
      dreh: mische(ab.dreh, an.dreh, anteil),
      luft: Math.max(mische(ab.luft, an.luft, anteil), luftBei(anteil)),
    };
  };
}

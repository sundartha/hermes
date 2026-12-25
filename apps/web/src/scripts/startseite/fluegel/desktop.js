import { fuehrung, zeigeErneut } from "../../geschichte/desktop.js";
import { neueBahn } from "./bahn.js";
import { lassFliegen, starteFlug } from "./flug.js";

const FLIEGT = "(min-width: 1260px) and (prefers-reduced-motion: no-preference)";

function starte(fassung, bild) {
  let geschichte = null;
  const beende = starteFlug(bild, {
    klasse: "flug",
    einsetzen: (flaeche) => document.body.append(flaeche),
    neueBahn(vorgaben) {
      const bahn = neueBahn(fassung, vorgaben);
      return (jetzt, dt) => {
        geschichte = fuehrung();
        return bahn(jetzt, dt, geschichte);
      };
    },
    nachSetzen({ links, oben, dreh, gezeigt }) {
      if (geschichte?.g > 0) geschichte.nach(links, oben, dreh, gezeigt);
    },
  });
  return () => {
    beende();
    zeigeErneut();
  };
}

export const lassAmDesktopFliegen = (fassung) => lassFliegen(fassung, { fliegt: FLIEGT, starte: (bild) => starte(fassung, bild) });

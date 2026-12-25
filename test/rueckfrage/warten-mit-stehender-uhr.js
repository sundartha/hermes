import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";

export const OFFEN = "offen";
export const BEENDET = "beendet";

const RUNDEN_BIS_EINE_GANZ_DURCH_IST = 2;

export const uhrAnhalten = () => steuereTestUhr({ art: "anhalten" });
export const uhrVorstellen = (ms) => steuereTestUhr({ art: "vorstellen", ms });

export function zaehleRunden() {
  let gelesen = 0;
  let wartende = [];
  const bis = (ziel) =>
    new Promise((erreicht) => {
      if (gelesen >= ziel) erreicht();
      else wartende.push({ ziel, erreicht });
    });
  return {
    gelesen: () => gelesen,
    bis,
    melden() {
      gelesen += 1;
      const faellig = wartende.filter(({ ziel }) => ziel <= gelesen);
      wartende = wartende.filter(({ ziel }) => ziel > gelesen);
      for (const { erreicht } of faellig) erreicht();
    },
    standNachGanzerRunde: (ergebnis, wartendeZugleich = 1) =>
      Promise.race([
        ergebnis.then(() => BEENDET),
        bis(gelesen + RUNDEN_BIS_EINE_GANZ_DURCH_IST * wartendeZugleich).then(() => OFFEN),
      ]),
  };
}

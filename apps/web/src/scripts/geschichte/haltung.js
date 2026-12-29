import { glatt, klemme } from "./rechnen.js";

const ZWEI = 2;

const istZwischen = (stand, [von, bis]) => stand >= von && stand < bis;

export function neueHaltung(wannAn, dauerMs) {
  let anteil = 0;
  let ziel = 0;
  return {
    weiter(ms, stand, sofort) {
      ziel = Number(istZwischen(stand, wannAn));
      const schritt = sofort ? 1 : ms / dauerMs;
      anteil = klemme(anteil + Math.sign(ziel - anteil) * Math.min(schritt, Math.abs(ziel - anteil)));
    },
    wert: () => glatt(anteil),
    bewegtSich: () => anteil !== ziel,
  };
}

export function neuesNicken(anfaenge, { nick, nickMs }) {
  let davor = null;
  let seit = nickMs;
  return {
    weiter(ms, stand, sofort) {
      seit = Math.min(nickMs, seit + ms);
      const beginnt = davor !== null && anfaenge.some((anfang) => davor < anfang && stand >= anfang);
      if (beginnt && !sofort) seit = 0;
      davor = stand;
    },
    winkel: () => nick * Math.sin((seit / nickMs) * Math.PI) ** ZWEI,
    bewegtSich: () => seit < nickMs,
  };
}

import { blasenBei, haltBei, standBei } from "./halte.js";
import { neuesGespraech } from "./gespraech.js";
import { neueStimmen } from "./stimmen.js";

export function neueSzenen(szenen, taste, { beimAnstellen }) {
  let wo = 0;
  let ruhig = false;
  let halt = null;
  const stimmen = neueStimmen(taste, {
    beimAnstellen() {
      gespraeche[halt]?.vonVorn();
      beimAnstellen();
    },
  });
  const gespraeche = szenen.map((szene) => neuesGespraech(szene, stimmen));

  const wiederholeSatz = () => {
    stimmen.schweig();
    gespraeche[halt]?.unterbrich();
  };

  return {
    geheZu(neuesWo, ohneBewegung) {
      wo = neuesWo;
      ruhig = ohneBewegung;
      const neuerHalt = ruhig ? Math.round(wo) : haltBei(wo);
      if (neuerHalt === halt) return;
      wiederholeSatz();
      halt = neuerHalt;
      if (halt !== null) gespraeche.forEach((gespraech, nummer) => nummer === halt || gespraech.vonVorn());
    },
    weiter: (ms) => gespraeche[halt]?.weiter(ms),
    laeuft: () => gespraeche[halt]?.laeuft() ?? false,
    stand: () => (ruhig ? gespraeche[halt].stand(ruhig) : standBei(wo, gespraeche.map((gespraech) => gespraech.stand()))),
    blasen: () => (ruhig ? 1 : blasenBei(wo)),
    wiederholeSatz,
  };
}

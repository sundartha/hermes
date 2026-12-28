import { blasenBei, haltBei, nachbarn, standBei } from "./halte.js";
import { neuesGespraech } from "./gespraech.js";
import { neueStimmen } from "./stimmen.js";
import { neueWiedergabe } from "./wiedergabe.js";

export function neueSzenen(szenen, { ton, spiel }, { fahrt, fahreZu, beimAnstellen }) {
  let wo = 0;
  let ruhig = false;
  let halt = null;
  const wiedergabe = neueWiedergabe({ letzterHalt: szenen.length - 1, fahreZu, beimWechsel: (spielt) => spiel.classList.toggle("spielt", spielt) });
  const stimmen = neueStimmen(ton, {
    beimAnstellen() {
      if (wiedergabe.angehalten()) wiedergabe.brichAb();
      gespraeche[halt]?.vonVorn();
      beimAnstellen();
    },
  });
  const gespraeche = szenen.map((szene) => neuesGespraech(szene, stimmen));
  const redet = () => gespraeche[halt]?.laeuft() ?? false;

  const wiederholeSatz = () => {
    stimmen.schweig();
    gespraeche[halt]?.unterbrich();
  };

  const spiele = () => {
    wiedergabe.spiele();
    stimmen.stelleAn();
    beimAnstellen();
  };

  const halteAn = () => {
    wiedergabe.halteAn();
    wiederholeSatz();
  };

  spiel.addEventListener("click", () => (wiedergabe.spielt() ? halteAn() : spiele()));

  return {
    geheZu(neuesWo, ohneBewegung) {
      wo = neuesWo;
      ruhig = ohneBewegung;
      const neuerHalt = ruhig ? Math.round(wo) : haltBei(wo);
      if (neuerHalt === null) fahrt.fahre(...nachbarn(wo, gespraeche.map((gespraech) => gespraech.stand())));
      if (neuerHalt === halt) return;
      wiederholeSatz();
      halt = neuerHalt;
      if (halt === null) return;
      wiedergabe.kommtAn(halt);
      gespraeche.forEach((gespraech, nummer) => nummer === halt || gespraech.vonVorn());
    },
    weiter(ms) {
      if (wiedergabe.angehalten()) return;
      gespraeche[halt]?.weiter(ms);
      wiedergabe.weiter(ms, { halt, fertig: !redet() });
    },
    laeuft: () => !wiedergabe.angehalten() && (redet() || wiedergabe.wartet()),
    stand: () => (ruhig ? gespraeche[halt].stand(ruhig) : standBei(wo, gespraeche.map((gespraech) => gespraech.stand()))),
    blasen: () => (ruhig ? 1 : blasenBei(wo)),
    wiederholeSatz,
    verlasse: () => wiedergabe.brichAb(),
    tippe() {
      if (wiedergabe.spielt()) halteAn();
      else if (wiedergabe.angehalten()) spiele();
    },
  };
}

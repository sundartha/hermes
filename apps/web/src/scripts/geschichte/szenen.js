import { blasenBei, eingerastet, haltBei, nachbarn, standBei } from "./halte.js";
import { neueFluegelzeit } from "./fluegelzeit.js";
import { neuesGespraech } from "./gespraech.js";
import { neueStimmen } from "./stimmen.js";
import { neueWiedergabe } from "./wiedergabe.js";

const GLEICH = 0.0001;

export function neueSzenen(szenen, { ton, spiel }, { fahrt, flug, fahreZu, beimAnstellen }) {
  let wo = 0;
  let gezeigtesWo = 0;
  let ruhig = false;
  let halt = null;
  let zuletztAm = 0;
  let istDa = false;
  const fluegel = neueFluegelzeit();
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

  const beginne = (reise, ort, staende) => reise.fahre(nachbarn(ort, staende), ort - Math.floor(ort), Math.floor(ort));

  const wiederholeSatz = () => {
    stimmen.schweig();
    gespraeche[halt]?.unterbrich();
  };

  const kommAn = () => {
    istDa = true;
    gespraeche.forEach((gespraech, nummer) => nummer === halt || gespraech.vonVorn());
  };

  const spiele = () => {
    wiedergabe.spiele();
    stimmen.stelleAnWennGewuenscht();
    beimAnstellen();
  };

  const halteAn = () => {
    wiedergabe.halteAn();
    wiederholeSatz();
  };

  spiel.addEventListener("click", () => (wiedergabe.spielt() ? halteAn() : spiele()));

  return {
    geheZu(neuesWo, ohneBewegung) {
      wo = eingerastet(neuesWo);
      ruhig = ohneBewegung;
      const neuerHalt = ruhig ? Math.round(wo) : haltBei(wo, halt);
      if (neuerHalt === halt) return;
      wiederholeSatz();
      halt = neuerHalt;
      istDa = false;
      if (halt === null) return;
      zuletztAm = halt;
      wiedergabe.kommtAn(halt);
      if (ruhig) kommAn();
    },
    gleite(anteil) {
      const neu = gezeigtesWo + (wo - gezeigtesWo) * anteil;
      gezeigtesWo = ruhig || Math.abs(neu - wo) < GLEICH ? wo : neu;
    },
    weiter(ms, bildSteht) {
      if (ruhig) fluegel.setze(wo);
      else fluegel.folge(gezeigtesWo, ms);
      if (!istDa && halt !== null && bildSteht && gezeigtesWo === wo && fluegel.ort() === wo) kommAn();
      if (wiedergabe.angehalten() || !istDa) return;
      gespraeche[halt]?.weiter(ms);
      wiedergabe.weiter(ms, { halt, fertig: !redet() });
    },
    laeuft: () => gezeigtesWo !== wo || fluegel.ort() !== wo || !wiedergabe.angehalten() && (redet() || wiedergabe.wartet()),
    stand() {
      const staende = gespraeche.map((gespraech) => gespraech.stand());
      if (ruhig || (istDa && Number.isInteger(gezeigtesWo))) fahrt.vergiss();
      else beginne(fahrt, gezeigtesWo, staende);
      if (ruhig || Number.isInteger(fluegel.ort())) flug.vergiss();
      else beginne(flug, fluegel.ort(), staende);
      return ruhig ? gespraeche[halt].stand(ruhig) : standBei(wo, staende);
    },
    ort: () => gezeigtesWo,
    fluegelFliegt: () => !Number.isInteger(fluegel.ort()),
    standDerSzene: (nummer) => gespraeche[nummer].stand(ruhig),
    gesagtBis: (stand) => (ruhig || Number.isInteger(wo) ? stand : gespraeche[zuletztAm].stand()),
    blasen: () => (ruhig ? 1 : Number(istDa) * blasenBei(wo)),
    wiederholeSatz,
    verlasse: () => wiedergabe.brichAb(),
    tippe() {
      if (wiedergabe.spielt()) halteAn();
      else if (wiedergabe.angehalten()) spiele();
    },
  };
}

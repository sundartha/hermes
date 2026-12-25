import daten from "../../../lib/startseite/fluegel.json";
import { spur } from "../../geschichte/rechnen.js";

const MASS = daten.schlag;
const HALB = 0.5;
const [, SCHLAG, BIEGUNG, STAUCHUNG, SPITZEN, AUFTRIEB] = [...MASS.takt[0].keys()];

export function neuerSchlag() {
  const { atem, wippen } = MASS;
  let phase = 0;
  let gelandet = -Infinity;
  let flog = false;

  const schlageWeiter = (fliegt, dt, tempo) => {
    if (fliegt) phase = (phase + dt * (MASS.jeSekunde + Math.min(1, tempo / MASS.tempoFuerDoppelt))) % 1;
    else if (phase > 0) phase += dt * MASS.ausklangJeSekunde;
    if (phase >= 1) phase = 0;
  };

  return (jetzt, dt, { luft, tempo }) => {
    const fliegt = luft > MASS.luftAb;
    schlageWeiter(fliegt, dt, tempo);
    if (flog && !fliegt) gelandet = jetzt;
    flog = fliegt;
    const seit = jetzt - gelandet;
    const wippt = seit < wippen.dauer ? Math.exp(-seit / wippen.abklingen) * Math.cos(seit / wippen.schwingung) : 0;
    const sitzt = !fliegt && phase === 0;
    const atmet = sitzt ? HALB - HALB * Math.cos((jetzt / (atem.dauer * HALB)) * Math.PI) : 0;
    const staerke = Math.max(luft, phase > 0 ? MASS.ausklangStaerke : 0);
    const takt = (spalte) => spur(MASS.takt, phase, spalte) * staerke;
    return {
      schlag: takt(SCHLAG) + atem.schlag * atmet + wippen.schlag * wippt,
      biegung: takt(BIEGUNG) + atem.biegung * atmet + wippen.biegung * wippt,
      stauchung: takt(STAUCHUNG),
      spitzen: takt(SPITZEN) + wippen.spitzen * wippt,
      auftrieb: takt(AUFTRIEB),
      wippt,
      ruht: sitzt && seit >= wippen.dauer,
    };
  };
}

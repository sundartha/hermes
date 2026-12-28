import { hinterDemRand } from "./randflug.js";
import { naehere } from "./start.js";

const WERTE = ["links", "oben", "breite", "dreh"];

const WOANDERS_AB = 0.6;

const istWeg = ({ links, oben, breite }) => oben <= 0 || links >= hinterDemRand(breite, 1);
const istWoanders = (von, nach) => Math.hypot(nach.links - von.links, nach.oben - von.oben) > WOANDERS_AB * innerHeight;

export function neuerNachlauf(tempo) {
  let zuletzt = null;
  let hinterher = WERTE.map(() => 0);
  return (ziel, dt) => {
    const vorher = zuletzt;
    zuletzt = ziel;
    if (!vorher || istWeg(vorher) || istWoanders(vorher, ziel)) {
      hinterher = WERTE.map(() => 0);
      return ziel;
    }
    const inDerLuft = Math.min(1, Math.max(vorher.luft, ziel.luft));
    const bleibt = 1 - naehere(dt, tempo);
    hinterher = hinterher.map((wert, nummer) => (wert + (vorher[WERTE[nummer]] - ziel[WERTE[nummer]]) * inDerLuft) * bleibt);
    return { ...ziel, ...Object.fromEntries(WERTE.map((wert, nummer) => [wert, ziel[wert] + hinterher[nummer]])) };
  };
}

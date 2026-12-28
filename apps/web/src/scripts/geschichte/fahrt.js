import { glatt } from "./rechnen.js";

export function neueFahrt() {
  let [von, bis] = [0, 0];
  const istUnterwegs = (stand) => stand > von && stand < bis;
  return {
    fahre(...staende) {
      [von, bis] = [Math.min(...staende), Math.max(...staende)];
    },
    vergiss() {
      [von, bis] = [0, 0];
    },
    anteilBei: (stand) => (istUnterwegs(stand) ? glatt((stand - von) / (bis - von)) : 0),
    direkt(stand, wertBei) {
      if (!istUnterwegs(stand)) return wertBei(stand);
      const [start, ziel] = [wertBei(von), wertBei(bis)];
      return start + (ziel - start) * this.anteilBei(stand);
    },
  };
}

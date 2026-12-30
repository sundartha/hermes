const HALB = 0.5;
const gleichmaessig = (anteil) => anteil;

export function neueFahrt() {
  let fahrt = null;
  const istUnterwegs = (stand) => fahrt !== null && stand !== fahrt.von && stand !== fahrt.bis;
  return {
    fahre([von, bis], anteil, nummer) {
      fahrt = { von, bis, anteil, nummer };
    },
    vergiss() {
      fahrt = null;
    },
    anteilBei: (stand) => (istUnterwegs(stand) ? fahrt.anteil : 0),
    nummerBei: (stand) => (istUnterwegs(stand) ? fahrt.nummer : null),
    standUnterwegs: (stand) => (fahrt === null ? stand : (fahrt.von + fahrt.bis) * HALB),
    direkt(stand, wertBei, form = gleichmaessig) {
      if (!istUnterwegs(stand)) return wertBei(stand);
      const [start, ziel] = [wertBei(fahrt.von), wertBei(fahrt.bis)];
      return start + (ziel - start) * form(fahrt.anteil, start, ziel);
    },
  };
}

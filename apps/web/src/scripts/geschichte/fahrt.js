export function neueFahrt() {
  let fahrt = null;
  const istUnterwegs = (stand) => fahrt !== null && stand !== fahrt.von && stand !== fahrt.bis;
  return {
    fahre(von, bis, anteil) {
      fahrt = { von, bis, anteil };
    },
    vergiss() {
      fahrt = null;
    },
    anteilBei: (stand) => (istUnterwegs(stand) ? fahrt.anteil : 0),
    direkt(stand, wertBei) {
      if (!istUnterwegs(stand)) return wertBei(stand);
      const [start, ziel] = [wertBei(fahrt.von), wertBei(fahrt.bis)];
      return start + (ziel - start) * fahrt.anteil;
    },
  };
}

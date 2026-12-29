const RUHE = 6;
const DAEMPFUNG = 2;
const ANGEKOMMEN = 0.004;
const TEILSCHRITT_MS = 4;
const SEKUNDE_MS = 1000;

export function neueFluegelzeit() {
  let ort = 0;
  let tempo = 0;
  const ruecke = (ziel, dt) => {
    tempo += (RUHE * RUHE * (ziel - ort) - DAEMPFUNG * RUHE * tempo) * dt;
    ort += tempo * dt;
  };
  return {
    ort: () => ort,
    setze(ziel) {
      ort = ziel;
      tempo = 0;
    },
    folge(ziel, ms) {
      for (let rest = ms; rest > 0; rest -= TEILSCHRITT_MS) ruecke(ziel, Math.min(rest, TEILSCHRITT_MS) / SEKUNDE_MS);
      if (Math.abs(ziel - ort) < ANGEKOMMEN && Math.abs(tempo) < ANGEKOMMEN * RUHE * DAEMPFUNG) this.setze(ziel);
    },
  };
}

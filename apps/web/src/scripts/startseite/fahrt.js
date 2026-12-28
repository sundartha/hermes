const LAENGSTES_BILD_MS = 50;
const BREMSEN_MS = 300;
const ZUG_GILT_MS = 80;
const ZUG_RUHT_MS = 60;
const ZUG_MINDESTENS_MS = 10;
const KURVE = [
  { faktor: 20, potenz: 3 },
  { faktor: -45, potenz: 4 },
  { faktor: 36, potenz: 5 },
  { faktor: -10, potenz: 6 },
];
const SUCHSCHRITTE = 30;
const HALB = 0.5;

const weg = (zeit) => KURVE.reduce((summe, { faktor, potenz }) => summe + faktor * zeit ** potenz, 0);
const schnelle = (zeit) => KURVE.reduce((summe, { faktor, potenz }) => summe + faktor * potenz * zeit ** (potenz - 1), 0);

function einstieg(schwung) {
  if (schwung <= 0) return 0;
  let [frueh, spaet] = [0, 1];
  for (let schritt = 0; schritt < SUCHSCHRITTE; schritt += 1) {
    const mitte = (frueh + spaet) * HALB;
    if (schnelle(mitte) < schwung * (1 - weg(mitte))) frueh = mitte;
    else spaet = mitte;
  }
  return frueh;
}

function auslaufen(tempo) {
  const rest = (ms) => Math.max(0, 1 - ms / BREMSEN_MS);
  return {
    weg: (ms) => tempo * ms * rest(ms) * rest(ms),
    tempo: (ms) => tempo * rest(ms) * (rest(ms) - ms / (BREMSEN_MS * HALB)),
  };
}

export function neueFahrt({ von, ziel, tempo, dauer }) {
  if (dauer === 0 || von === ziel) return { weiter: () => ziel, tempo: () => 0 };
  const schwung = (tempo * dauer) / (ziel - von);
  const beginn = einstieg(schwung);
  const bremse = auslaufen(schwung < 0 ? tempo : 0);
  const ganz = (ziel - von) / (1 - weg(beginn));
  let vergangen = 0;
  let zeit = beginn;
  return {
    weiter(ms) {
      vergangen += Math.min(LAENGSTES_BILD_MS, ms);
      zeit = Math.min(1, beginn + vergangen / dauer);
      return zeit === 1 ? ziel : ziel - ganz * (1 - weg(zeit)) + bremse.weg(vergangen);
    },
    tempo: () => (ganz * schnelle(zeit)) / dauer + bremse.tempo(vergangen),
  };
}

export function neuesZugtempo() {
  let spur = [];
  return {
    merke(stelle, zeit) {
      spur = [...spur.filter((punkt) => zeit - punkt.zeit <= ZUG_GILT_MS), { stelle, zeit }];
    },
    tempo(jetzt) {
      const [erster, letzter] = [spur[0], spur.at(-1)];
      if (!letzter || letzter.zeit - erster.zeit < ZUG_MINDESTENS_MS || jetzt - letzter.zeit > ZUG_RUHT_MS) return 0;
      return (letzter.stelle - erster.stelle) / (letzter.zeit - erster.zeit);
    },
    vergiss: () => (spur = []),
  };
}

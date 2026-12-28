const AUSGESCHWUNGEN = 9;
const LAENGSTES_BILD_MS = 40;
const GEZIELT_DAHINTER_PX = 3;
const ZUG_GILT_MS = 80;
const ZUG_RUHT_MS = 60;
const ZUG_MINDESTENS_MS = 10;

export function neueFahrt({ von, ziel, tempo, dauer }) {
  if (dauer === 0 || von === ziel) return { weiter: () => ziel, tempo: () => 0 };
  const seite = Math.sign(von - ziel);
  const rest = von - ziel + seite * GEZIELT_DAHINTER_PX;
  const daempfung = Math.max(AUSGESCHWUNGEN / dauer, (-tempo * seite) / Math.abs(rest));
  const schwung = tempo + daempfung * rest;
  let vergangen = 0;
  const fehlt = () => (rest + schwung * vergangen) * Math.exp(-daempfung * vergangen);
  return {
    weiter(ms) {
      vergangen += Math.min(LAENGSTES_BILD_MS, ms);
      return ziel + seite * Math.max(0, seite * fehlt() - GEZIELT_DAHINTER_PX);
    },
    tempo: () => schwung * Math.exp(-daempfung * vergangen) - daempfung * fehlt(),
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

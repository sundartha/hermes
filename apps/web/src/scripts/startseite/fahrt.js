const LAENGSTES_BILD_MS = 50;
const KUERZESTE_FAHRT_MS = 250;
const VOLLE_DAUER_AB = 0.5;
const UMKEHREN_MS = 300;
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
const AM_SCHNELLSTEN = 0.4;

const weg = (zeit) => KURVE.reduce((summe, { faktor, potenz }) => summe + faktor * zeit ** potenz, 0);
const schnelle = (zeit) => KURVE.reduce((summe, { faktor, potenz }) => summe + faktor * potenz * zeit ** (potenz - 1), 0);

const schwungAb = (beginn) => (schnelle(beginn) * (1 - beginn)) / (1 - weg(beginn));

function einstieg(schwung) {
  if (schwung <= 0) return 0;
  if (schwung >= schwungAb(AM_SCHNELLSTEN)) return AM_SCHNELLSTEN;
  let [frueh, spaet] = [0, AM_SCHNELLSTEN];
  for (let schritt = 0; schritt < SUCHSCHRITTE; schritt += 1) {
    const mitte = (frueh + spaet) * HALB;
    if (schwungAb(mitte) < schwung) frueh = mitte;
    else spaet = mitte;
  }
  return frueh;
}

function umkehren(tempo) {
  const dauer = UMKEHREN_MS;
  const rest = (ms) => Math.max(0, 1 - ms / dauer);
  return {
    strecke: 0,
    weg: (ms) => tempo * ms * rest(ms) * rest(ms),
    tempo: (ms) => tempo * rest(ms) * (rest(ms) - ms / (dauer * HALB)),
  };
}

const OHNE_BREMSE = { strecke: 0, weg: () => 0, tempo: () => 0 };

function auslaufen({ von, ziel, dauer }, schwung) {
  let vergangen = 0;
  const rest = () => Math.max(0, 1 - vergangen / dauer);
  return {
    weiter(ms) {
      vergangen += Math.min(LAENGSTES_BILD_MS, ms);
      return rest() === 0 ? ziel : ziel - (ziel - von) * rest() ** schwung;
    },
    tempo: () => (((ziel - von) * schwung) / dauer) * rest() ** (schwung - 1),
  };
}

export const dauerFuerWeg = ({ ganz, weg: strecke, hoehe }) => Math.max(KUERZESTE_FAHRT_MS, ganz * Math.sqrt(Math.min(1, strecke / (VOLLE_DAUER_AB * hoehe))));

export function neueFahrt({ von, ziel, tempo, dauer }) {
  if (dauer === 0 || von === ziel) return { weiter: () => ziel, tempo: () => 0 };
  const schwung = (tempo * dauer) / (ziel - von);
  if (schwung > schwungAb(AM_SCHNELLSTEN)) return auslaufen({ von, ziel, dauer }, schwung);
  const beginn = einstieg(schwung);
  const bremse = schwung < 0 ? umkehren(tempo) : OHNE_BREMSE;
  const ganz = (ziel - von - bremse.strecke) / (1 - weg(beginn));
  let vergangen = 0;
  let zeit = beginn;
  return {
    weiter(ms) {
      vergangen += Math.min(LAENGSTES_BILD_MS, ms);
      zeit = Math.min(1, beginn + ((1 - beginn) * vergangen) / dauer);
      return zeit === 1 ? ziel : ziel - bremse.strecke - ganz * (1 - weg(zeit)) + bremse.weg(vergangen);
    },
    tempo: () => (ganz * schnelle(zeit) * (1 - beginn)) / dauer + bremse.tempo(vergangen),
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

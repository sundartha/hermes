const LAENGSTES_BILD_MS = 100;
const KUERZESTE_FAHRT_MS = 250;
const VOLLE_DAUER_AB = 0.5;
const BREMSEN_MS = { beimUmkehren: 300, nachDemWisch: 400 };
const ABFANGWEG_HOECHSTENS = 0.5;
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
const ABFANGEN_POTENZ = 3;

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
  const dauer = BREMSEN_MS.beimUmkehren;
  const rest = (ms) => Math.max(0, 1 - ms / dauer);
  return {
    strecke: 0,
    weg: (ms) => tempo * ms * rest(ms) * rest(ms),
    tempo: (ms) => tempo * rest(ms) * (rest(ms) - ms / (dauer * HALB)),
  };
}

function abfangen({ strecke, tempo, dauer }) {
  const bremsen = Math.min(BREMSEN_MS.nachDemWisch, dauer, (ABFANGWEG_HOECHSTENS * ABFANGEN_POTENZ * strecke) / tempo);
  const jeMs = schwungAb(AM_SCHNELLSTEN) / dauer;
  const zuviel = (tempo - jeMs * strecke) / (1 - (jeMs * bremsen) / ABFANGEN_POTENZ);
  const abgefangen = (zuviel * bremsen) / ABFANGEN_POTENZ;
  const rest = (ms) => Math.max(0, 1 - ms / bremsen);
  return {
    strecke: abgefangen,
    weg: (ms) => abgefangen * (1 - rest(ms) ** ABFANGEN_POTENZ),
    tempo: (ms) => zuviel * rest(ms) ** (ABFANGEN_POTENZ - 1),
  };
}

const OHNE_BREMSE = { strecke: 0, weg: () => 0, tempo: () => 0 };

function bremseFuer({ strecke, tempo, dauer }, schwung) {
  if (schwung < 0) return umkehren(tempo);
  return schwung > schwungAb(AM_SCHNELLSTEN) ? abfangen({ strecke, tempo, dauer }) : OHNE_BREMSE;
}

export const dauerFuerWeg = ({ ganz, weg: strecke, hoehe }) => Math.max(KUERZESTE_FAHRT_MS, ganz * Math.sqrt(Math.min(1, strecke / (VOLLE_DAUER_AB * hoehe))));

export function neueFahrt({ von, ziel, tempo, dauer }) {
  if (dauer === 0 || von === ziel) return { weiter: () => ziel, tempo: () => 0 };
  const schwung = (tempo * dauer) / (ziel - von);
  const beginn = einstieg(schwung);
  const bremse = bremseFuer({ strecke: ziel - von, tempo, dauer }, schwung);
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

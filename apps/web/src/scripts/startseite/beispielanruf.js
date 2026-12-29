const VOR_DEM_ERSTEN_SATZ_MS = 900;
const JE_ZEICHEN_MS = 48;
const MINDESTENS_MS = 1100;
const PAUSE_MS = 450;
const VOR_DEM_ERGEBNIS_MS = 700;

export function starteBeispielanruf(saetze, { sprich, schweig, fertig, dauerVon = () => undefined }) {
  let uhr;
  const spaeter = (tu, ms) => {
    uhr = setTimeout(tu, ms);
  };
  const weiter = ([satz, ...rest]) => {
    if (!satz) return spaeter(fertig, VOR_DEM_ERGEBNIS_MS);
    const dauer = dauerVon(satz) ?? Math.max(MINDESTENS_MS, satz.textContent.length * JE_ZEICHEN_MS);
    sprich(satz, dauer);
    spaeter(() => {
      schweig();
      spaeter(() => weiter(rest), PAUSE_MS);
    }, dauer);
  };
  spaeter(() => weiter(saetze), VOR_DEM_ERSTEN_SATZ_MS);
  return { beende: () => clearTimeout(uhr) };
}

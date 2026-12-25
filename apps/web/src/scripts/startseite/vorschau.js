import takt from "./vorschau.json";

export function starteVorschau({ sage, schweige, ende }) {
  let uhr;
  const spaeter = (tu, ms) => {
    uhr = setTimeout(tu, ms);
  };
  const weiter = (nummer) => {
    const schluessel = takt.saetze[nummer];
    if (!schluessel) return spaeter(ende, takt.schlussMs);
    const dauer = Math.max(sage(schluessel), takt.mindestMs);
    spaeter(() => {
      schweige();
      spaeter(() => weiter(nummer + 1), takt.pauseMs);
    }, dauer);
  };
  weiter(0);
  return () => clearTimeout(uhr);
}

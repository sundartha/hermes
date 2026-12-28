import { glatt, imRahmen, strecke } from "./rechnen.js";

const SONNE_UNTER_DER_UHR = 6.7;

const schriftgroesse = (element) => parseFloat(getComputedStyle(element).fontSize);

function versteckeSterneHinter(schluss, sterne) {
  const platzFuerFluegel = schriftgroesse(schluss);
  const zeilen = [...schluss.children].map((zeile) => zeile.getBoundingClientRect());
  const verdeckt = (box) => zeilen.some((zeile) => box.right > zeile.left && box.left < zeile.right + platzFuerFluegel && box.bottom > zeile.top && box.top < zeile.bottom);
  const sichtbarkeiten = sterne.map((stern) => (verdeckt(stern.getBoundingClientRect()) ? "hidden" : "inherit"));
  sterne.forEach((stern, nummer) => stern.style.setProperty("visibility", sichtbarkeiten[nummer]));
}

export function neuerHimmel({ mass, uhr, sterne, schluss }) {
  let sonne = null;
  let mond = null;
  let obersteSonne = 0;
  const quer = (punkt) => imRahmen(punkt, mass.breite);
  return {
    messe(lage) {
      ({ sonne, mond } = lage);
      obersteSonne = (uhr.offsetTop + lage.schildHoehe * schriftgroesse(uhr)) / mass.em + SONNE_UNTER_DER_UHR;
      versteckeSterneHinter(schluss, sterne);
    },
    sonneBei(lauf) {
      const [von, bis] = sonne.x.map(quer);
      const zug = strecke(lauf, ...sonne.zug);
      const bahn = Math.sin(Math.PI * (sonne.start + sonne.bogen * lauf));
      return [von + (bis - von) * (sonne.weich ? glatt(zug) : zug), Math.max(obersteSonne, mass.hoehe + sonne.tief - bahn * sonne.hub)];
    },
    mondBei(auf, schluss) {
      const amHimmel = [quer(mond.x), mond.y + mond.hub * (1 - auf)];
      if (!mond.amSchluss) return amHimmel;
      const amSchluss = [quer(mond.amSchluss.x), imRahmen(mond.amSchluss.y, mass.hoehe)];
      return amHimmel.map((wert, achse) => wert + (amSchluss[achse] - wert) * schluss);
    },
  };
}

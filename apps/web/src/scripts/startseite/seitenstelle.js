import { halteMasse, merkbar } from "../geschichte/masse.js";

const RUNDUNG_PX = 2;
const VERSPAETUNG_MS = 300;

const gemeldet = merkbar(() => scrollY);

export function neueSeitenstelle(buehne) {
  let gescrollt = [];
  let aufDerBuehne = null;
  let gefuehrt = false;

  const legeAuf = (stelle) => {
    aufDerBuehne = stelle;
    halteMasse(stelle !== null);
  };

  const liegtDazwischen = (stelle) => {
    const ziele = gescrollt.map(({ ziel }) => ziel);
    return stelle >= Math.min(...ziele) - RUNDUNG_PX && stelle <= Math.max(...ziele) + RUNDUNG_PX;
  };

  const seite = () => {
    const letztes = gescrollt.at(-1);
    const nochUnterwegs = letztes && performance.now() - letztes.zeit <= VERSPAETUNG_MS;
    return nochUnterwegs && liegtDazwischen(gemeldet()) ? letztes.ziel : gemeldet();
  };

  const beginne = () => {
    if (gefuehrt) return;
    const zeit = performance.now();
    gescrollt = [gemeldet(), seite()].map((ziel) => ({ ziel, zeit }));
    gefuehrt = true;
  };

  const scrolle = (ziel) => {
    const zeit = performance.now();
    const vorher = gescrollt.at(-1);
    gescrollt = [...gescrollt.filter((eintrag) => eintrag === vorher || zeit - eintrag.zeit <= VERSPAETUNG_MS), { ziel, zeit }];
    legeAuf(null);
    scrollTo({ top: ziel, behavior: "instant" });
    buehne.schiebe();
  };

  return {
    seite,
    jetzt: () => aufDerBuehne ?? seite(),
    setze(ziel) {
      beginne();
      if (!buehne.spieltOhneScrollen(seite(), ziel)) return scrolle(ziel);
      aufDerBuehne = ziel;
      buehne.spiele();
    },
    wurdeVerlassen: () => gefuehrt && !liegtDazwischen(gemeldet()),
    kommeAn() {
      if (aufDerBuehne !== null) scrolle(aufDerBuehne);
      gefuehrt = false;
    },
    gibFrei() {
      legeAuf(null);
      gefuehrt = false;
      gescrollt = [];
    },
  };
}

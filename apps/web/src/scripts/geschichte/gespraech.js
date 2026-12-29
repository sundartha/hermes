import { glatt, strecke } from "./rechnen.js";

const AUFNAHME_HAENGT_MS = 4000;

export function neuesGespraech({ ab, schritte = [] }, { dauerMs, sprich, spricht }) {
  let nummer = 0;
  let vergangen = 0;
  let angesagt = false;
  let gezeigt = ab;

  const anfang = () => (nummer === 0 ? ab : schritte[nummer - 1].bis);
  const laenge = ({ satz, ms }) => (satz ? dauerMs(satz) : ms);
  const standImSchritt = (schritt) => {
    const anteil = strecke(vergangen, 0, laenge(schritt));
    return anfang() + (schritt.bis - anfang()) * (schritt.satz ? anteil : glatt(anteil));
  };
  const unterbrich = () => {
    vergangen = 0;
    angesagt = false;
  };

  return {
    laeuft: () => nummer < schritte.length,
    stand(ruhig = false) {
      const schritt = schritte[nummer];
      if (!schritt) return anfang();
      if (ruhig) return schritt.satz ? anfang() : schritt.bis;
      gezeigt = Math.max(gezeigt, standImSchritt(schritt));
      return gezeigt;
    },
    weiter(ms) {
      const schritt = schritte[nummer];
      if (!schritt) return;
      if (schritt.satz && !angesagt) sprich(schritt.satz);
      angesagt = true;
      vergangen += ms;
      const rest = laenge(schritt) - vergangen;
      if (rest > 0 || (schritt.satz && spricht() && rest > -AUFNAHME_HAENGT_MS)) return;
      nummer += 1;
      unterbrich();
    },
    unterbrich,
    vonVorn() {
      nummer = 0;
      gezeigt = ab;
      unterbrich();
    },
  };
}

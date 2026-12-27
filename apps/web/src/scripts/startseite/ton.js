import { getLang } from "../../lib/i18n.js";
import aufnahmen from "./beispielanruf-ton.json";

const aufnahme = (nummer, sprache) => aufnahmen[sprache]?.[nummer - 1];
const clip = (nummer, sprache) => aufnahme(nummer, sprache).datei;

export function tonDesBeispielanrufs(taste) {
  const klang = new Audio();
  let an = true;
  let entsperrt = false;
  let lauf = 0;
  const zeigeStand = () => taste.setAttribute("aria-pressed", String(an));
  const stummWennDerBrowserDenTonVerweigert = (fehler) => {
    if (fehler.name !== "NotAllowedError") return;
    an = false;
    zeigeStand();
  };
  const legeBereit = (sprache) => aufnahmen[sprache].forEach(({ datei }) => fetch(datei).catch(() => {}));

  taste.addEventListener("click", () => {
    an = !an;
    zeigeStand();
    klang.muted = !an;
    if (an && klang.src && klang.paused && !klang.ended) klang.play().catch(stummWennDerBrowserDenTonVerweigert);
  });

  return {
    dauer: (nummer) => aufnahme(nummer, getLang())?.dauerMs,
    entsperreInDerGesteDesBesuchers() {
      if (entsperrt) return;
      const sprache = getLang();
      const dieser = (lauf += 1);
      if (!klang.src) legeBereit(sprache);
      klang.src = clip(1, sprache);
      klang.muted = true;
      klang.play().then(
        () => {
          entsperrt = true;
          if (dieser === lauf) klang.pause();
        },
        () => {},
      );
    },
    spiele(nummer) {
      lauf += 1;
      klang.src = clip(nummer, getLang());
      klang.muted = !an;
      klang.play().catch(stummWennDerBrowserDenTonVerweigert);
    },
    schweig() {
      lauf += 1;
      klang.pause();
    },
  };
}

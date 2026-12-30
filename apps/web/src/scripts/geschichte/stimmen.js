import { getLang } from "../../lib/i18n.js";
import { TON_EVENT, einKlangFuerDieGanzeSeite, entsperreInDerGesteDesBesuchers } from "../startseite/klang.js";
import aufnahmen from "./aufnahmen.json";

const aufnahme = (clip) => aufnahmen[getLang()][clip];

export function neueStimmen(taste, { beimAnstellen }) {
  let an = false;
  let selbstGewaehlt = false;
  let abgestellt = false;
  let spricht = null;
  const klang = einKlangFuerDieGanzeSeite();

  const schalte = (neu) => {
    an = neu;
    taste.setAttribute("aria-pressed", String(an));
    if (an) Object.values(aufnahmen[getLang()]).forEach(({ datei }) => fetch(datei).catch(() => {}));
  };

  const schweig = () => {
    if (spricht) klang.pause();
    spricht = null;
  };

  const sprich = (clip) => {
    if (!an) return;
    spricht = clip;
    klang.src = aufnahme(clip).datei;
    klang.muted = false;
    klang.play().catch((fehler) => {
      if (spricht !== clip || fehler.name === "AbortError") return;
      spricht = null;
      if (fehler.name === "NotAllowedError") schalte(false);
    });
  };

  klang.addEventListener("ended", () => {
    spricht = null;
  });

  const stelleAn = () => {
    if (an) return;
    selbstGewaehlt = true;
    abgestellt = false;
    schalte(true);
    const [erste] = Object.values(aufnahmen[getLang()]);
    entsperreInDerGesteDesBesuchers(erste.datei).then(() => spricht || klang.pause(), () => {});
    beimAnstellen();
  };

  taste.addEventListener("click", () => {
    if (!an) return stelleAn();
    selbstGewaehlt = true;
    abgestellt = true;
    schalte(false);
    schweig();
  });

  document.addEventListener(TON_EVENT, ({ detail }) => {
    if (!selbstGewaehlt && detail !== an) schalte(detail);
  });

  return { dauerMs: (clip) => aufnahme(clip).dauerMs, schweig, sprich, stelleAnWennGewuenscht: () => abgestellt || stelleAn(), spricht: () => spricht !== null };
}

import { LANG_EVENT, getLang } from "../../lib/i18n.js";
import daten from "../../lib/geschichte/ablauf.json";
import { TON_EVENT, einKlangFuerDieGanzeSeite, entsperreInDerGesteDesBesuchers } from "../startseite/klang.js";
import { neueSprechfolge } from "./sprechfolge.js";

const ORT = "/assets/geschichte-ton";
const ATEMPAUSE_MS = 250;
const BLEIBT_DER_BESUCHER_MS = 600;

const { alle, geradeZuLesen, neuAufgegangen, passtNoch } = neueSprechfolge(daten);

const datei = (clip) => `${ORT}/${getLang()}-${clip}.mp3`;

export function neueStimmen(taste) {
  let an = false;
  let selbstGewaehlt = false;
  let stand = -1;
  let spricht = null;
  let wartende = [];
  let atempause = 0;
  const klang = einKlangFuerDieGanzeSeite();

  const legeBereit = () => alle.forEach((clip) => fetch(datei(clip)).catch(() => {}));

  const schalte = (neu) => {
    an = neu;
    taste.setAttribute("aria-pressed", String(an));
    if (an) legeBereit();
  };

  const schweig = () => {
    clearTimeout(atempause);
    atempause = 0;
    wartende = [];
    if (spricht) klang.pause();
    spricht = null;
  };

  const sprichWeiter = (nachMs = ATEMPAUSE_MS) => {
    if (atempause || spricht || wartende.length === 0) return;
    atempause = setTimeout(() => {
      atempause = 0;
      const clip = wartende.shift();
      if (!clip) return;
      spricht = clip;
      klang.src = datei(clip);
      klang.muted = false;
      klang.play().catch((fehler) => {
        if (spricht !== clip || fehler.name === "AbortError") return;
        if (fehler.name === "NotAllowedError") {
          schweig();
          schalte(false);
          return;
        }
        spricht = null;
        sprichWeiter();
      });
    }, nachMs);
  };

  const reiheEin = (clips) => {
    wartende.push(...clips.filter((clip) => clip !== spricht && !wartende.includes(clip)));
    sprichWeiter(BLEIBT_DER_BESUCHER_MS);
  };

  klang.addEventListener("ended", () => {
    if (!spricht) return;
    spricht = null;
    sprichWeiter();
  });

  taste.addEventListener("click", () => {
    selbstGewaehlt = true;
    schalte(!an);
    if (!an) return schweig();
    const clips = geradeZuLesen(stand);
    entsperreInDerGesteDesBesuchers(datei(clips[0] ?? alle[0])).then(() => spricht || klang.pause(), () => {});
    reiheEin(clips);
  });

  document.addEventListener(TON_EVENT, ({ detail }) => {
    if (!selbstGewaehlt && detail !== an) schalte(detail);
  });
  document.addEventListener(LANG_EVENT, () => {
    if (!an) return;
    const clips = spricht ? [spricht, ...wartende] : wartende;
    schweig();
    legeBereit();
    reiheEin(clips);
  });
  document.addEventListener("visibilitychange", () => document.hidden && schweig());

  return {
    zeige(neu) {
      const vorher = stand;
      stand = neu;
      if (!an || vorher < 0) return;
      wartende = wartende.filter((clip) => passtNoch(clip, stand));
      if (spricht && !passtNoch(spricht, stand)) {
        klang.pause();
        spricht = null;
      }
      reiheEin(neuAufgegangen(vorher, stand));
    },
  };
}

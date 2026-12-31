import { tafelImBild } from "./tafel.js";

const HALB = 2;
const MITTE = 0.5;
const LUFT = 0.02;
const SAEULE_LINKS = 6.5;
const SAEULE_RECHTS = 4.4;
const KOPF_HOECHSTENS = 0.84;
const RUNDUNG = 0.001;
const KOPF_IM_SCHLAFZIMMER = 0.62;
const SCHLAFZIMMER_ZOOM_MINDESTENS = 0.72;
const HANDY_SCHMALER_ALS_PX = 520;
const KOPF_AM_HANDY = 0.78;
const GESPRAECH_GROSS_BIS = 28;
const GESPRAECH_KLEINER_JE = 0.015;
const GESPRAECH_ZOOM_MINDESTENS = 0.68;

export function ankerAmTitel({ breite, fensterBreite, vonDerMitteZumTelefon, telefonBreite }) {
  const luft = LUFT * fensterBreite;
  const rechterRand = MITTE * fensterBreite;
  const passtGanz = vonDerMitteZumTelefon + telefonBreite <= rechterRand - luft;
  if (passtGanz) return MITTE;
  return MITTE + Math.max(0, rechterRand + luft - vonDerMitteZumTelefon) / breite;
}

const zoomFuerBeide = ({ breite, vomTelefonZumKopf, telefonBreite }) => (breite * (KOPF_HOECHSTENS - LUFT)) / (vomTelefonZumKopf + telefonBreite / HALB);

export function zoomImSchlafzimmer({ breite, vomTelefonZumKopf, telefonBreite }) {
  const passend = zoomFuerBeide({ breite, vomTelefonZumKopf, telefonBreite });
  return passend >= SCHLAFZIMMER_ZOOM_MINDESTENS ? Math.min(1, passend) : 1;
}

export function ankerImSchlafzimmer({ breite, vomTelefonZumKopf, telefonBreite }) {
  const halb = telefonBreite / HALB;
  const ganzZuSehen = (vomTelefonZumKopf + halb) / breite + LUFT;
  const ganzDraussen = (vomTelefonZumKopf - halb) / breite - LUFT;
  if (KOPF_IM_SCHLAFZIMMER >= ganzZuSehen || KOPF_IM_SCHLAFZIMMER <= ganzDraussen) return KOPF_IM_SCHLAFZIMMER;
  return ganzZuSehen <= KOPF_HOECHSTENS + RUNDUNG ? ganzZuSehen : ganzDraussen;
}

export function kopfAmBett({ fensterPx, breite }, { links, telefonBreite, kopf }) {
  const passtDaneben = zoomFuerBeide({ breite, "vomTelefonZumKopf": kopf - links - telefonBreite / HALB, telefonBreite }) >= SCHLAFZIMMER_ZOOM_MINDESTENS;
  return passtDaneben && fensterPx >= HANDY_SCHMALER_ALS_PX ? kopf : Math.min(kopf, links + KOPF_AM_HANDY * breite);
}

export const zoomBeimGespraech = (tasten) => Math.min(1, Math.max(GESPRAECH_ZOOM_MINDESTENS, 1 - (tasten - GESPRAECH_GROSS_BIS) * GESPRAECH_KLEINER_JE));

export function ankerBeiDerRede({ breite, ortX }, { mitte, mittigBis, linksHoechstens, rechts }) {
  const mittig = mitte + breite / HALB;
  const rechterRand = mittig >= mittigBis ? mittig : (rechts.find((rand) => rand - breite <= linksHoechstens) ?? rechts.at(-1));
  return 1 - (rechterRand - ortX) / breite;
}

export function gemesseneAnker({ orte, lage }) {
  const telefonIn = (name) => {
    const ort = orte.find((element) => element.dataset.teil === name);
    return { "links": Number(ort.dataset.x), "geraet": ort.querySelector(".fp-halter") };
  };
  const telefonAufDerSaeule = (em) => {
    const { links, geraet } = telefonIn("ort-zimmer");
    return { "links": links + geraet.offsetLeft / em - SAEULE_LINKS, "telefonBreite": SAEULE_LINKS + geraet.offsetWidth / em + SAEULE_RECHTS };
  };
  const vomTelefonZumKopf = (em, kopfX) => {
    const { links, telefonBreite } = telefonAufDerSaeule(em);
    return { "vomTelefonZumKopf": kopfX - links - telefonBreite / HALB, telefonBreite };
  };
  const kopfBei = ({ em, breite }) => kopfAmBett({ "fensterPx": em * breite, breite }, { ...telefonAufDerSaeule(em), "kopf": lage.bett.kopf });
  const amBett = (mass) => ({ "breite": mass.breite, ...vomTelefonZumKopf(mass.em, kopfBei(mass)) });
  const schlafzimmer = (mass) => {
    const bett = amBett(mass);
    return ankerImSchlafzimmer({ ...bett, "breite": bett.breite / zoomImSchlafzimmer(bett) });
  };
  return {
    bettRuecktUm: (mass) => (lage.bett ? kopfBei(mass) - lage.bett.kopf : 0),
    gespraech: ({ tasten }) => ({ "zoom": zoomBeimGespraech(tasten) }),
    rede: ({ breite, tasten }, ortX) => ankerBeiDerRede({ "breite": breite / zoomBeimGespraech(tasten), ortX }, lage.senat),
    tafel: ({ breite }) => tafelImBild(lage.tafel, breite),
    titel({ em, breite }, mitteX) {
      const { links, telefonBreite } = telefonAufDerSaeule(em);
      const fensterBreite = document.documentElement.clientWidth / em;
      return ankerAmTitel({ breite, fensterBreite, "vonDerMitteZumTelefon": links - mitteX, telefonBreite });
    },
    telefonAmBett: (mass, ortX) => (ortX === undefined ? { "mitte": kopfBei(mass), "zoom": zoomImSchlafzimmer(amBett(mass)) } : schlafzimmer(mass)),
  };
}

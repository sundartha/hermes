import { tafelImBild } from "./tafel.js";

const HALB = 2;
const MITTE = 0.5;
const LUFT = 0.02;
const SAEULE_LINKS = 6.5;
const SAEULE_RECHTS = 4.4;
const KOPF_HOECHSTENS = 0.84;
const RUNDUNG = 0.001;
const KOPF_IM_SCHLAFZIMMER = 0.62;
const TELEFON_ALLEIN = 0.3;
const SCHLAFZIMMER_ZOOM_MINDESTENS = 0.72;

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

export function ankerBeiDerRede({ breite, ortX }, { mitte, mittigBis, linksHoechstens, rechts }) {
  const mittig = mitte + breite / HALB;
  const rechterRand = mittig >= mittigBis ? mittig : (rechts.find((rand) => rand - breite <= linksHoechstens) ?? rechts.at(-1));
  return 1 - (rechterRand - ortX) / breite;
}

export function ankerBeiKleopatrasAnruf({ breite, telefonX }, { telefon, caesar }) {
  const caesarIstGanzZuSehen = telefonX - telefon * breite <= caesar.von;
  return caesarIstGanzZuSehen ? telefon : (telefonX - caesar.bis) / breite;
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
  const amBett = ({ em, breite }) => ({ breite, ...vomTelefonZumKopf(em, lage.bett.kopf) });
  const passenZusammen = (mass) => zoomFuerBeide(amBett(mass)) >= SCHLAFZIMMER_ZOOM_MINDESTENS;
  const schlafzimmer = (mass) => {
    const bett = amBett(mass);
    return ankerImSchlafzimmer({ ...bett, "breite": bett.breite / zoomImSchlafzimmer(bett) });
  };
  return {
    rede: ({ breite }, ortX) => ankerBeiDerRede({ breite, ortX }, lage.senat),
    kleopatrasAnruf: ({ breite }, telefonX) => ankerBeiKleopatrasAnruf({ breite, telefonX }, lage.senat),
    tafel: ({ breite }) => tafelImBild(lage.tafel, breite),
    titel({ em, breite }, mitteX) {
      const { links, telefonBreite } = telefonAufDerSaeule(em);
      const fensterBreite = document.documentElement.clientWidth / em;
      return ankerAmTitel({ breite, fensterBreite, "vonDerMitteZumTelefon": links - mitteX, telefonBreite });
    },
    schlafzimmer,
    schlafzimmerGanz: (mass) => ({ "zoom": zoomImSchlafzimmer(amBett(mass)) }),
    telefonAmBett(mass, ortX) {
      if (passenZusammen(mass)) return ortX === undefined ? { "mitte": lage.bett.kopf, "zoom": zoomImSchlafzimmer(amBett(mass)) } : schlafzimmer(mass);
      return ortX === undefined ? { "mitte": lage.bett.telefon, "zoom": 1 } : TELEFON_ALLEIN;
    },
  };
}

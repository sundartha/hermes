import { tafelImBild } from "./tafel.js";

const HALB = 2;
const MITTE = 0.5;
const LUFT = 0.02;
const SAEULE_LINKS = 6.5;
const SAEULE_RECHTS = 4.4;
const KOPF_HOECHSTENS = 0.8;
const TELEFON_BEIM_KLINGELN = 0.87;
const KOPF_IM_SCHLAFZIMMER = 0.62;

export function ankerAmTitel({ breite, fensterBreite, vonDerMitteZumTelefon, telefonBreite }) {
  const luft = LUFT * fensterBreite;
  const rechterRand = MITTE * fensterBreite;
  const passtGanz = vonDerMitteZumTelefon + telefonBreite <= rechterRand - luft;
  if (passtGanz) return MITTE;
  return MITTE + Math.max(0, rechterRand + luft - vonDerMitteZumTelefon) / breite;
}

export function ankerBeimKlingeln({ breite, karteRechts, telefonBreite }) {
  const halb = telefonBreite / HALB;
  const luft = LUFT * breite;
  const frei = breite - karteRechts;
  if (TELEFON_BEIM_KLINGELN * breite - halb >= karteRechts + luft) return TELEFON_BEIM_KLINGELN;
  if (frei >= telefonBreite + HALB * luft) return (karteRechts + frei / HALB) / breite;
  return 1 + (halb + luft) / breite;
}

export function ankerImSchlafzimmer({ breite, vomTelefonZumKopf, telefonBreite }) {
  const halb = telefonBreite / HALB;
  const ganzZuSehen = (vomTelefonZumKopf + halb) / breite + LUFT;
  const ganzDraussen = (vomTelefonZumKopf - halb) / breite - LUFT;
  if (KOPF_IM_SCHLAFZIMMER >= ganzZuSehen || KOPF_IM_SCHLAFZIMMER <= ganzDraussen) return KOPF_IM_SCHLAFZIMMER;
  return ganzZuSehen <= KOPF_HOECHSTENS ? ganzZuSehen : ganzDraussen;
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

export function gemesseneAnker({ teile, orte, lage }) {
  const telefonIn = (name) => {
    const ort = orte.find((element) => element.dataset.teil === name);
    return { "links": Number(ort.dataset.x), "geraet": ort.querySelector(".fp-halter") };
  };
  const telefonAufDerSaeule = (em) => {
    const { links, geraet } = telefonIn("ort-zimmer");
    return { "links": links + geraet.offsetLeft / em - SAEULE_LINKS, "telefonBreite": SAEULE_LINKS + geraet.offsetWidth / em + SAEULE_RECHTS };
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
    klingeln({ em, breite }) {
      const karte = teile["hermes-fenster"];
      return ankerBeimKlingeln({ breite, "karteRechts": (karte.offsetLeft + karte.offsetWidth) / em, "telefonBreite": telefonIn("ort-taverne").geraet.offsetWidth / em });
    },
    schlafzimmer({ em, breite }, kopfX) {
      const { links, telefonBreite } = telefonAufDerSaeule(em);
      return ankerImSchlafzimmer({ breite, "vomTelefonZumKopf": kopfX - links - telefonBreite / HALB, telefonBreite });
    },
  };
}

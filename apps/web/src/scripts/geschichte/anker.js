const HALB = 2;
const MITTE = 0.5;
const LUFT = 0.02;
const KOPF_HOECHSTENS = 0.76;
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

export function gemesseneAnker({ teile, orte }) {
  const telefonIn = (name) => {
    const ort = orte.find((element) => element.dataset.teil === name);
    return { "links": Number(ort.dataset.x), "geraet": ort.querySelector(".fp-halter") };
  };
  return {
    titel({ em, breite }, mitteX) {
      const { links, geraet } = telefonIn("ort-zimmer");
      const fensterBreite = document.documentElement.clientWidth / em;
      return ankerAmTitel({ breite, fensterBreite, "vonDerMitteZumTelefon": links + geraet.offsetLeft / em - mitteX, "telefonBreite": geraet.offsetWidth / em });
    },
    klingeln({ em, breite }) {
      const karte = teile["hermes-fenster"];
      return ankerBeimKlingeln({ breite, "karteRechts": (karte.offsetLeft + karte.offsetWidth) / em, "telefonBreite": telefonIn("ort-taverne").geraet.offsetWidth / em });
    },
    schlafzimmer({ em, breite }, kopfX) {
      const { links, geraet } = telefonIn("ort-zimmer");
      const telefonBreite = geraet.offsetWidth / em;
      return ankerImSchlafzimmer({ breite, "vomTelefonZumKopf": kopfX - links - geraet.offsetLeft / em - telefonBreite / HALB, telefonBreite });
    },
  };
}

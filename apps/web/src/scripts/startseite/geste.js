const PAUSE_MS = 150;
const SUMME_GILT_MS = 1000;
const SCHWELLE_PX = 8;
const ZITTERN_PX = 3;
const RASTE = { einheit: 120, mindestensPx: 40 };
const GEGLAETTET_UEBER = 3;
const NEUER_SCHUB = { fruehestensMs: 250, faktor: 2, mehrPx: 6, ereignisse: 2 };

const mittel = (werte) => werte.reduce((summe, wert) => summe + wert, 0) / werte.length;

function istRaste(staerke, raste) {
  const rasten = Math.abs(raste) / RASTE.einheit;
  return rasten >= 1 && Number.isInteger(rasten) && staerke >= RASTE.mindestensPx * rasten;
}

export function neueGeste() {
  let richtung = 0;
  let zuletzt = -Infinity;
  let summe = 0;
  let verbrauchtUm = null;
  let gerastet = true;
  let staerken = [];
  let tal = Infinity;
  let spitze = 0;
  let steigt = 0;

  const beginne = (neueRichtung) => {
    richtung = neueRichtung;
    summe = 0;
    verbrauchtUm = null;
    gerastet = true;
    staerken = [];
    tal = Infinity;
    spitze = 0;
    steigt = 0;
  };

  const istNeuerSchub = (zeit) => {
    const staerke = mittel(staerken);
    const zuFrueh = verbrauchtUm === null || zeit - verbrauchtUm < NEUER_SCHUB.fruehestensMs;
    if (zuFrueh && staerke >= spitze) {
      spitze = staerke;
      tal = staerke;
    }
    steigt = !zuFrueh && staerke > NEUER_SCHUB.faktor * tal + NEUER_SCHUB.mehrPx ? steigt + 1 : 0;
    tal = Math.min(tal, staerke);
    return steigt >= NEUER_SCHUB.ereignisse;
  };

  const faengtNeuAn = (umgekehrt, pause) => umgekehrt || pause > SUMME_GILT_MS || (pause > PAUSE_MS && verbrauchtUm !== null);

  const drehtWeiter = (faehrt) => verbrauchtUm !== null && gerastet && !faehrt;

  return {
    lies({ delta, raste, zeit, faehrt }) {
      const staerke = Math.abs(delta);
      const pause = zeit - zuletzt;
      const umgekehrt = Math.sign(delta) !== richtung;
      if (umgekehrt && staerke < ZITTERN_PX && pause < PAUSE_MS) return;
      zuletzt = zeit;
      if (faengtNeuAn(umgekehrt, pause)) beginne(Math.sign(delta));
      staerken = [...staerken, staerke].slice(-GEGLAETTET_UEBER);
      gerastet &&= istRaste(staerke, raste);
      if (istNeuerSchub(zeit) || drehtWeiter(faehrt)) beginne(richtung);
      summe += staerke;
    },
    verbrauche: () => (verbrauchtUm = zuletzt),
    richtung: () => richtung,
    verbraucht: () => verbrauchtUm !== null,
    gerastet: () => gerastet,
    reicht: () => summe >= SCHWELLE_PX,
  };
}

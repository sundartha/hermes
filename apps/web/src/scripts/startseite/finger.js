import { rolltSelbst } from "./rollt-selbst.js";

const FLINK_PX_JE_MS = 0.2;
const WEIT_GENUG = 0.08;
const TEMPO_AUS_MS = 80;
const SCHWER_AB = 0.45;

function gehoertAnderen(ereignis, quer, hoch) {
  return ereignis.defaultPrevented || quer > hoch || (window.visualViewport?.scale ?? 1) > 1 || rolltSelbst(ereignis.target);
}

export function zielNachDemLoslassen({ weg, tempo, hoehe }) {
  if (Math.abs(tempo) >= FLINK_PX_JE_MS) return Math.sign(tempo) === Math.sign(weg) ? Math.sign(weg) : 0;
  return Math.abs(weg) > WEIT_GENUG * hoehe ? Math.sign(weg) : 0;
}

export function zielImFreien({ zurueck, vor }, { tempo, stelle }) {
  if (Math.abs(tempo) < FLINK_PX_JE_MS) return Math.max(zurueck, Math.min(vor, stelle));
  return tempo > 0 ? vor : zurueck;
}

export function stelleUnterDemFinger({ ab, zurueck, vor }, gezogen) {
  return Math.max(Math.min(zurueck, ab), Math.min(Math.max(vor, ab), ab + gezogen));
}

export function gewichtig(gezogen, hoehe) {
  const weite = SCHWER_AB * hoehe;
  return Math.sign(gezogen) * weite * (1 - Math.exp(-Math.abs(gezogen) / weite));
}

function tempoAus(spur) {
  const letzter = spur.at(-1);
  const erster = spur.find(({ zeit }) => letzter.zeit - zeit <= TEMPO_AUS_MS);
  return letzter.zeit > erster.zeit ? (erster.hoch - letzter.hoch) / (letzter.zeit - erster.zeit) : 0;
}

export function lassMitFingerWischen(seite) {
  let finger = null;

  const setzeAuf = ({ touches, timeStamp }) => {
    if (touches.length > 1) return brichAb();
    const [{ clientX, clientY }] = touches;
    finger = { quer: clientX, hoch: clientY, art: "offen", spur: [{ hoch: clientY, zeit: timeStamp }] };
  };

  const entscheide = (ereignis, { clientX, clientY }) => {
    const hoch = finger.hoch - clientY;
    if (hoch === 0 && clientX === finger.quer) return;
    if (gehoertAnderen(ereignis, Math.abs(clientX - finger.quer), Math.abs(hoch))) return (finger.art = "fremd");
    finger.grenzen = seite.uebernimm(Math.sign(hoch));
    finger.art = finger.grenzen ? "fuehrt" : "fremd";
  };

  const ziehe = (ereignis) => {
    if (!finger || ereignis.touches.length > 1) return;
    const [beruehrung] = ereignis.touches;
    if (finger.art === "offen") entscheide(ereignis, beruehrung);
    if (finger.art !== "fuehrt") return;
    seite.nimmInDieHand();
    ereignis.preventDefault();
    finger.spur.push({ hoch: beruehrung.clientY, zeit: ereignis.timeStamp });
    const gezogen = finger.hoch - beruehrung.clientY;
    seite.zieheZu(stelleUnterDemFinger(finger.grenzen, finger.grenzen.frei ? gezogen : gewichtig(gezogen, innerHeight)));
  };

  const zielVon = ({ grenzen, hoch, spur }) => {
    const tempo = tempoAus(spur);
    if (grenzen.frei) return zielImFreien(grenzen, { tempo, stelle: seite.ort.jetzt() });
    const richtung = zielNachDemLoslassen({ weg: hoch - spur.at(-1).hoch, tempo, hoehe: innerHeight });
    return { "-1": grenzen.zurueck, "0": grenzen.hier, "1": grenzen.vor }[richtung];
  };

  const lasseLos = () => {
    if (finger?.art === "fuehrt") seite.lasseLos(zielVon(finger));
    finger = null;
  };

  function brichAb() {
    if (finger?.art === "fuehrt") seite.lasseLos(finger.grenzen.hier);
    finger = null;
  }

  addEventListener("touchstart", setzeAuf, { passive: true });
  addEventListener("touchmove", ziehe, { passive: false });
  addEventListener("touchend", lasseLos, { passive: true });
  addEventListener("touchcancel", brichAb, { passive: true });
}

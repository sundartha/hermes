import { fuelleText } from "../../lib/i18n.js";
import { starteGespraech } from "./gespraech.js";

const ANNEHMEN_AB = 0.8;
const ZIEHEN_AB_PX = 8;
const BEENDET_MS = 900;
const FEHLER_MS = 7000;
const UHR_TAKT_MS = 250;
const MS_JE_SEKUNDE = 1000;
const SEKUNDEN_JE_MINUTE = 60;
const HAELFTE = 0.5;
const SEKUNDEN_STELLEN = 2;

function alsUhrzeit(ms) {
  const sekunden = Math.floor(ms / MS_JE_SEKUNDE);
  const rest = String(sekunden % SEKUNDEN_JE_MINUTE).padStart(SEKUNDEN_STELLEN, "0");
  return `${Math.floor(sekunden / SEKUNDEN_JE_MINUTE)}:${rest}`;
}

function zeige(teil, schluessel) {
  teil.setAttribute("data-i18n", schluessel);
  fuelleText(teil, schluessel, {});
}

function leere(teil) {
  teil.removeAttribute("data-i18n");
  teil.replaceChildren();
}

function gespraechsBild(ebene) {
  const [uhr, stand, text, satz, fehler] = [".hg-zeit", ".hg-stand", ".hg-text", ".hg-satz", ".hg-fehler"].map((teil) => ebene.querySelector(teil));
  const stummTaste = ebene.querySelector(".hg-stumm");
  let takt;
  let hermesSpricht = false;
  let istStumm = false;
  const zeigeStand = () => {
    const zuhoerend = istStumm ? "ruf.duStumm" : "ruf.hoert";
    zeige(stand, hermesSpricht ? "ruf.spricht" : zuhoerend);
  };
  const modus = ({ spricht }) => {
    hermesSpricht = spricht;
    ebene.classList.toggle("spricht", spricht);
    zeigeStand();
  };
  const merkeStumm = (stumm) => {
    istStumm = stumm;
    stummTaste?.setAttribute("aria-pressed", String(stumm));
  };
  const sperreStumm = (gesperrt) => stummTaste?.toggleAttribute("disabled", gesperrt);
  const schliesse = (schluessel) => {
    clearInterval(takt);
    if (stummTaste && document.activeElement === stummTaste) ebene.querySelector(".hg-auflegen").focus({ preventScroll: true });
    sperreStumm(true);
    leere(satz);
    ebene.classList.remove("spricht");
    ebene.classList.add("beendet");
    zeige(uhr, schluessel);
  };

  return {
    modus,
    schalteStummUm() {
      merkeStumm(!istStumm);
      zeigeStand();
      return istStumm;
    },
    verbinde() {
      merkeStumm(false);
      sperreStumm(true);
      ebene.classList.remove("beendet");
      leere(uhr);
      leere(fehler);
      zeige(stand, "ruf.verbindet");
    },
    verbunden() {
      const beginn = Date.now();
      uhr.textContent = alsUhrzeit(0);
      takt = setInterval(() => (uhr.textContent = alsUhrzeit(Date.now() - beginn)), UHR_TAKT_MS);
      modus({ spricht: false });
      sperreStumm(false);
    },
    satz(worte) {
      fuelleText(satz, "ruf.zitat", { satz: worte });
      text.scrollTop = 0;
    },
    beende: () => schliesse("ruf.beendet"),
    scheitere(schluessel) {
      schliesse("ruf.kein");
      zeige(fehler, schluessel);
    },
  };
}

const stelle = (telefon, anteil) => telefon.style.setProperty("--p", anteil);
const zwischenNullUndEins = (zahl) => Math.max(0, Math.min(1, zahl));

function mitte(element) {
  const box = element.getBoundingClientRect();
  return { quer: (box.left + box.right) * HAELFTE, hoch: (box.top + box.bottom) * HAELFTE };
}

function messeZugAufDemBildschirm(telefon, knopf, ereignis) {
  const jetzt = mitte(knopf);
  knopf.parentElement.classList.add("zieht");
  stelle(telefon, 0);
  const anfang = mitte(knopf);
  stelle(telefon, 1);
  const ende = mitte(knopf);
  const weg = { quer: ende.quer - anfang.quer, hoch: ende.hoch - anfang.hoch };
  const laenge = weg.quer * weg.quer + weg.hoch * weg.hoch || 1;
  const anteilVon = (quer, hoch) => (quer * weg.quer + hoch * weg.hoch) / laenge;
  const start = zwischenNullUndEins(anteilVon(jetzt.quer - anfang.quer, jetzt.hoch - anfang.hoch));
  stelle(telefon, start);
  return {
    finger: ereignis.pointerId,
    anteil: start,
    folge({ clientX, clientY }) {
      this.anteil = zwischenNullUndEins(start + anteilVon(clientX - ereignis.clientX, clientY - ereignis.clientY));
      stelle(telefon, this.anteil);
    },
  };
}

function verhindereSchwungDerDenNaechstenTippVerschluckt(schieber, wirdGezogen) {
  schieber.addEventListener("touchmove", (ereignis) => wirdGezogen() && ereignis.preventDefault(), { passive: false });
}

function lassZiehen(telefon, { beginne, angenommen, abgebrochen }) {
  const schieber = telefon.querySelector(".hy-schieber");
  const knopf = schieber.querySelector(".hy-knopf");
  let zug = null;
  let anfang;
  let gezogen = false;
  const beende = () => {
    zug = null;
    schieber.classList.remove("zieht");
  };
  const loslassen = (ereignis) => {
    if (zug?.finger !== ereignis.pointerId) return;
    const weitGenug = ereignis.type === "pointerup" && zug.anteil >= ANNEHMEN_AB;
    beende();
    if (weitGenug) return angenommen();
    stelle(telefon, 0);
    abgebrochen();
  };

  schieber.addEventListener("pointerdown", (ereignis) => {
    if (zug || ereignis.button !== 0 || !beginne()) return;
    ereignis.preventDefault();
    zug = messeZugAufDemBildschirm(telefon, knopf, ereignis);
    anfang = ereignis;
    gezogen = false;
    schieber.setPointerCapture(ereignis.pointerId);
  });
  schieber.addEventListener("pointermove", (ereignis) => {
    if (zug?.finger !== ereignis.pointerId) return;
    gezogen ||= Math.hypot(ereignis.clientX - anfang.clientX, ereignis.clientY - anfang.clientY) > ZIEHEN_AB_PX;
    zug.folge(ereignis);
  });
  verhindereSchwungDerDenNaechstenTippVerschluckt(schieber, () => gezogen);
  schieber.addEventListener("pointerup", loslassen);
  schieber.addEventListener("pointercancel", loslassen);
  return { beende, warGezogen: () => gezogen };
}

function zaehleGehalteneEingabeNurEinmal(ereignis) {
  if (ereignis.repeat && ereignis.key === "Enter") ereignis.preventDefault();
}

export function lassAnnehmen(telefon, { gleitMs = 0, nachAuflegen = () => {} } = {}) {
  const handy = telefon.querySelector(".hy");
  const schieber = handy.querySelector(".hy-schieber");
  const knopf = schieber.querySelector(".hy-knopf");
  const rot = handy.querySelector(".hg-auflegen");
  const stummTaste = handy.querySelector(".hg-stumm");
  const bild = gespraechsBild(handy.querySelector(".hy-gespraech"));
  let auflegen = null;
  let gespraech;
  const sichtwache = new IntersectionObserver((eintraege) => {
    if (!eintraege.at(-1).isIntersecting) auflegen?.();
  });

  const klingeltBereit = () => !["aus", "nimmt-an", "im-gespraech"].some((stand) => handy.classList.contains(stand));

  const klingle = () => {
    auflegen = null;
    sichtwache.unobserve(handy);
    const hatFokus = document.activeElement === rot;
    schieber.classList.add("zieht");
    stelle(telefon, 0);
    schieber.getBoundingClientRect();
    schieber.classList.remove("zieht");
    handy.classList.remove("im-gespraech", "hy-ruht");
    nachAuflegen();
    if (hatFokus) knopf.focus({ preventScroll: true });
  };
  const zeigeEnde = () => {
    auflegen = null;
    bild.beende();
    setTimeout(klingle, BEENDET_MS);
  };
  const zeigeFehler = (schluessel) => {
    bild.scheitere(schluessel);
    const uhr = setTimeout(klingle, FEHLER_MS);
    auflegen = () => {
      clearTimeout(uhr);
      klingle();
    };
  };
  const nimmAn = () => {
    stelle(telefon, 1);
    handy.classList.remove("nimmt-an");
    handy.classList.add("hy-ruht", "im-gespraech");
    bild.verbinde();
    gespraech = starteGespraech({ verbunden: bild.verbunden, modus: bild.modus, satz: bild.satz, ende: zeigeEnde, fehler: zeigeFehler });
    auflegen = () => {
      gespraech.beende();
      zeigeEnde();
    };
    sichtwache.observe(handy);
  };
  const nimmOhneZiehenAn = ({ angetippt }) => {
    if (!klingeltBereit()) return;
    zug.beende();
    handy.classList.add("hy-ruht", "nimmt-an");
    stelle(telefon, 1);
    setTimeout(() => {
      nimmAn();
      rot.focus({ preventScroll: true, focusVisible: !angetippt });
    }, gleitMs);
  };

  const zug = lassZiehen(telefon, {
    beginne: () => {
      if (!klingeltBereit()) return false;
      handy.classList.add("hy-ruht");
      return true;
    },
    angenommen: nimmAn,
    abgebrochen: () => handy.classList.remove("hy-ruht"),
  });
  schieber.addEventListener("click", (ereignis) => {
    const angetippt = ereignis.detail > 0;
    if (!(angetippt && zug.warGezogen())) nimmOhneZiehenAn({ angetippt });
  });
  knopf.addEventListener("keydown", (ereignis) => {
    if (ereignis.key !== "ArrowRight") return;
    ereignis.preventDefault();
    if (!ereignis.repeat) nimmOhneZiehenAn({ angetippt: false });
  });
  for (const taste of [knopf, rot, stummTaste]) taste?.addEventListener("keydown", zaehleGehalteneEingabeNurEinmal);
  rot.addEventListener("click", () => auflegen?.());
  stummTaste?.addEventListener("click", () => gespraech.schalteStumm(bild.schalteStummUm()));
  window.addEventListener("pagehide", () => auflegen?.());
}

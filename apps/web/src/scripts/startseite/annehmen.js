import { LANG_EVENT, fuelleText } from "../../lib/i18n.js";
import { reportEvent } from "../statistik-melden.js";
import { starteBeispielanruf } from "./beispielanruf.js";
import { tonDesBeispielanrufs } from "./ton.js";

const ANNEHMEN_AB = 0.8;
const ZIEHEN_AB_PX = 8;
const BEENDET_MS = 900;
const ERGEBNIS_MS = 6000;
const UHR_TAKT_MS = 250;
const MS_JE_SEKUNDE = 1000;
const SEKUNDEN_JE_MINUTE = 60;
const HAELFTE = 0.5;
const SEKUNDEN_STELLEN = 2;
const GEHT = [{ opacity: 1 }, { opacity: 0, transform: "translateY(-35%) scale(0.96)" }];
const GEHT_MS = 240;
const RUECKT_MS = 460;
const RUECKT = "cubic-bezier(0.22, 1, 0.36, 1)";

function alsUhrzeit(ms) {
  const sekunden = Math.floor(ms / MS_JE_SEKUNDE);
  const rest = String(sekunden % SEKUNDEN_JE_MINUTE).padStart(SEKUNDEN_STELLEN, "0");
  return `${Math.floor(sekunden / SEKUNDEN_JE_MINUTE)}:${rest}`;
}

function zeige(teil, schluessel) {
  teil.setAttribute("data-i18n", schluessel);
  fuelleText(teil, schluessel, {});
}

function haltePlatz(text, ruhig) {
  const teile = () => [...text.children].filter((teil) => !teil.hidden && !teil.classList.contains("hg-geist"));
  const raeume = () => text.querySelectorAll(".hg-geist").forEach((geist) => geist.remove());

  const verabschiede = (teil) => {
    if (!ruhig.matches) {
      const geist = teil.cloneNode(true);
      geist.classList.add("hg-geist");
      geist.setAttribute("aria-hidden", "true");
      for (const seite of ["Top", "Left", "Width"]) geist.style.setProperty(seite.toLowerCase(), `${teil[`offset${seite}`]}px`);
      text.append(geist);
      geist.animate(GEHT, { duration: GEHT_MS, easing: "ease-in" }).finished.then(() => geist.remove(), () => geist.remove());
    }
    teil.setAttribute("hidden", "");
  };

  const ordne = (aendere = () => {}) => {
    const vorher = new Map(teile().map((teil) => [teil, teil.offsetTop]));
    aendere();
    const bleiben = teile();
    const ragtHeraus = () => bleiben.at(-1).offsetTop + bleiben.at(-1).offsetHeight > text.clientHeight;
    while (bleiben.length > 1 && ragtHeraus()) verabschiede(bleiben.shift());
    if (ruhig.matches) return;
    for (const teil of bleiben) {
      const weg = (vorher.get(teil) ?? teil.offsetTop) - teil.offsetTop;
      if (weg !== 0) teil.animate([{ transform: `translateY(${weg}px)` }, { transform: "none" }], { duration: RUECKT_MS, easing: RUECKT });
    }
  };

  new ResizeObserver(() => ordne()).observe(text);
  document.addEventListener(LANG_EVENT, () => requestAnimationFrame(() => ordne()));
  return { ordne, raeume };
}

function lassWoerterNachUndNachKraeftigWerden(ruhig) {
  let bild;
  let spricht = null;
  const schweig = () => {
    cancelAnimationFrame(bild);
    spricht?.classList.remove("spricht");
    spricht = null;
  };
  const sprich = (satz, dauer) => {
    schweig();
    if (ruhig.matches) return;
    const beginn = performance.now();
    spricht = satz;
    satz.classList.add("spricht");
    const schritt = () => {
      const gesagt = Math.min(1, (performance.now() - beginn) / dauer);
      satz.style.setProperty("--gesagt", gesagt);
      if (gesagt < 1) bild = requestAnimationFrame(schritt);
      else schweig();
    };
    schritt();
  };
  return { sprich, schweig };
}

function gespraechsBild(ebene) {
  const [uhr, text, ergebnis] = [".hg-zeit", ".hg-text", ".hg-ergebnis"].map((teil) => ebene.querySelector(teil));
  const saetze = [...ebene.querySelectorAll(".hg-satz")];
  const ruhig = window.matchMedia("(prefers-reduced-motion: reduce)");
  const platz = haltePlatz(text, ruhig);
  const stimme = lassWoerterNachUndNachKraeftigWerden(ruhig);
  const ton = tonDesBeispielanrufs(ebene.querySelector(".hg-ton"));
  const nummerVon = (satz) => saetze.indexOf(satz) + 1;
  let takt;
  const zeigeUnten = (teil) => platz.ordne(() => teil.removeAttribute("hidden"));
  const schweig = () => {
    stimme.schweig();
    ton.schweig();
    ebene.removeAttribute("data-spricht");
  };

  return {
    saetze,
    schweig,
    entsperreTon: ton.entsperreInDerGesteDesBesuchers,
    dauerVon: (satz) => ton.dauer(nummerVon(satz)),
    beginne() {
      platz.raeume();
      ebene.classList.remove("beendet");
      for (const teil of [...saetze, ergebnis]) teil.setAttribute("hidden", "");
      const beginn = Date.now();
      uhr.removeAttribute("data-i18n");
      uhr.textContent = alsUhrzeit(0);
      takt = setInterval(() => (uhr.textContent = alsUhrzeit(Date.now() - beginn)), UHR_TAKT_MS);
    },
    sprich(satz, dauer) {
      ebene.setAttribute("data-spricht", satz.dataset.wer);
      zeigeUnten(satz);
      stimme.sprich(satz, dauer);
      ton.spiele(nummerVon(satz));
    },
    beende() {
      clearInterval(takt);
      schweig();
      ebene.classList.add("beendet");
      zeige(uhr, "ruf.beendet");
    },
    zeigeErgebnis: () => zeigeUnten(ergebnis),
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
  const bild = gespraechsBild(handy.querySelector(".hy-gespraech"));
  let auflegen = null;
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
  const klingleNach = (ms) => {
    const uhr = setTimeout(klingle, ms);
    auflegen = () => {
      clearTimeout(uhr);
      klingle();
    };
  };
  const nimmAn = () => {
    reportEvent("Beispielanruf angenommen");
    bild.entsperreTon();
    stelle(telefon, 1);
    handy.classList.remove("nimmt-an");
    handy.classList.add("hy-ruht", "im-gespraech");
    bild.beginne();
    const anruf = starteBeispielanruf(bild.saetze, {
      sprich: bild.sprich,
      schweig: bild.schweig,
      dauerVon: bild.dauerVon,
      fertig() {
        bild.beende();
        bild.zeigeErgebnis();
        klingleNach(ERGEBNIS_MS);
      },
    });
    auflegen = () => {
      anruf.beende();
      bild.beende();
      klingleNach(BEENDET_MS);
    };
    sichtwache.observe(handy);
  };
  const nimmOhneZiehenAn = ({ angetippt }) => {
    if (!klingeltBereit()) return;
    bild.entsperreTon();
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
  schieber.addEventListener("touchend", () => handy.classList.contains("im-gespraech") && bild.entsperreTon());
  schieber.addEventListener("click", (ereignis) => {
    const angetippt = ereignis.detail > 0;
    if (!(angetippt && zug.warGezogen())) nimmOhneZiehenAn({ angetippt });
  });
  knopf.addEventListener("keydown", (ereignis) => {
    if (ereignis.key !== "ArrowRight") return;
    ereignis.preventDefault();
    if (!ereignis.repeat) nimmOhneZiehenAn({ angetippt: false });
  });
  for (const taste of [knopf, rot]) taste.addEventListener("keydown", zaehleGehalteneEingabeNurEinmal);
  rot.addEventListener("click", () => auflegen?.());
  window.addEventListener("pagehide", () => auflegen?.());
}

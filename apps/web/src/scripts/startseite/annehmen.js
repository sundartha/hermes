import { t } from "../../lib/i18n.js";
import { starteVorschau } from "./vorschau.js";

const ANNEHMEN_AB = 0.8;
const ZIEHEN_AB_PX = 8;
const BEENDET_MS = 900;
const WORT_MS = 170;
const NACHLAUF_MS = 300;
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

function wort(text, nummer) {
  const teil = document.createElement("span");
  teil.textContent = text;
  teil.style.animationDelay = `${nummer * WORT_MS}ms`;
  return teil;
}

function gespraechsBild(ebene) {
  const uhr = ebene.querySelector(".hg-zeit");
  const satz = ebene.querySelector(".hg-satz");
  let takt;
  const schweige = () => ebene.classList.remove("spricht");

  return {
    schweige,
    beginne() {
      const beginn = Date.now();
      delete uhr.dataset.i18n;
      uhr.textContent = alsUhrzeit(0);
      takt = setInterval(() => (uhr.textContent = alsUhrzeit(Date.now() - beginn)), UHR_TAKT_MS);
    },
    sage(schluessel) {
      const worte = t(schluessel).split(" ");
      satz.dataset.i18n = schluessel;
      satz.replaceChildren(...worte.flatMap((text, nummer) => [wort(text, nummer), " "]));
      ebene.classList.add("spricht");
      return worte.length * WORT_MS + NACHLAUF_MS;
    },
    beende() {
      clearInterval(takt);
      schweige();
      delete satz.dataset.i18n;
      satz.replaceChildren();
      uhr.dataset.i18n = "ruf.beendet";
      uhr.textContent = t("ruf.beendet");
    },
  };
}

const stelle = (schieber, anteil) => schieber.style.setProperty("--p", anteil);
const zwischenNullUndEins = (zahl) => Math.max(0, Math.min(1, zahl));

function mitte(element) {
  const box = element.getBoundingClientRect();
  return { quer: (box.left + box.right) * HAELFTE, hoch: (box.top + box.bottom) * HAELFTE };
}

function messeZugAufDemBildschirm(schieber, knopf, ereignis) {
  const jetzt = mitte(knopf);
  schieber.classList.add("zieht");
  stelle(schieber, 0);
  const anfang = mitte(knopf);
  stelle(schieber, 1);
  const ende = mitte(knopf);
  const weg = { quer: ende.quer - anfang.quer, hoch: ende.hoch - anfang.hoch };
  const laenge = weg.quer * weg.quer + weg.hoch * weg.hoch || 1;
  const anteilVon = (quer, hoch) => (quer * weg.quer + hoch * weg.hoch) / laenge;
  const start = zwischenNullUndEins(anteilVon(jetzt.quer - anfang.quer, jetzt.hoch - anfang.hoch));
  stelle(schieber, start);
  return {
    finger: ereignis.pointerId,
    anteil: start,
    folge({ clientX, clientY }) {
      this.anteil = zwischenNullUndEins(start + anteilVon(clientX - ereignis.clientX, clientY - ereignis.clientY));
      stelle(schieber, this.anteil);
    },
  };
}

function lassZiehen(knopf, { beginne, angenommen, abgebrochen }) {
  const schieber = knopf.parentElement;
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
    stelle(schieber, 0);
    abgebrochen();
  };

  knopf.addEventListener("pointerdown", (ereignis) => {
    if (zug || ereignis.button !== 0 || !beginne()) return;
    ereignis.preventDefault();
    zug = messeZugAufDemBildschirm(schieber, knopf, ereignis);
    anfang = ereignis;
    gezogen = false;
    knopf.setPointerCapture(ereignis.pointerId);
  });
  knopf.addEventListener("pointermove", (ereignis) => {
    if (zug?.finger !== ereignis.pointerId) return;
    gezogen ||= Math.hypot(ereignis.clientX - anfang.clientX, ereignis.clientY - anfang.clientY) > ZIEHEN_AB_PX;
    zug.folge(ereignis);
  });
  knopf.addEventListener("pointerup", loslassen);
  knopf.addEventListener("pointercancel", loslassen);
  return { beende, warGezogen: () => gezogen };
}

function zaehleGehalteneEingabeNurEinmal(ereignis) {
  if (ereignis.repeat && ereignis.key === "Enter") ereignis.preventDefault();
}

export function lassAnnehmen(telefon) {
  const handy = telefon.querySelector(".hy");
  const knopf = handy.querySelector(".hy-knopf");
  const rot = handy.querySelector(".hg-auflegen");
  const bild = gespraechsBild(handy.querySelector(".hy-gespraech"));
  let stoppe = null;

  const klingeltBereit = () => !handy.classList.contains("aus") && !handy.classList.contains("im-gespraech");

  const klingle = () => {
    const hatFokus = document.activeElement === rot;
    const schieber = knopf.parentElement;
    schieber.classList.add("zieht");
    stelle(schieber, 0);
    handy.classList.remove("im-gespraech", "hy-ruht");
    schieber.getBoundingClientRect();
    schieber.classList.remove("zieht");
    if (hatFokus) knopf.focus({ preventScroll: true });
  };
  const legeAuf = () => {
    if (!stoppe) return;
    stoppe();
    stoppe = null;
    bild.beende();
    setTimeout(klingle, BEENDET_MS);
  };
  const nimmAn = () => {
    zug.beende();
    stelle(knopf.parentElement, 1);
    handy.classList.add("hy-ruht", "im-gespraech");
    bild.beginne();
    stoppe = starteVorschau({ sage: bild.sage, schweige: bild.schweige, ende: legeAuf });
  };
  const nimmOhneZiehenAn = () => {
    if (!klingeltBereit()) return;
    nimmAn();
    rot.focus({ preventScroll: true });
  };

  const zug = lassZiehen(knopf, {
    beginne: () => {
      if (!klingeltBereit()) return false;
      handy.classList.add("hy-ruht");
      return true;
    },
    angenommen: nimmAn,
    abgebrochen: () => handy.classList.remove("hy-ruht"),
  });
  knopf.addEventListener("click", (ereignis) => {
    const nachEinemZug = ereignis.detail > 0 && zug.warGezogen();
    if (!nachEinemZug) nimmOhneZiehenAn();
  });
  knopf.addEventListener("keydown", (ereignis) => {
    if (ereignis.key !== "ArrowRight") return;
    ereignis.preventDefault();
    if (!ereignis.repeat) nimmOhneZiehenAn();
  });
  for (const taste of [knopf, rot]) taste.addEventListener("keydown", zaehleGehalteneEingabeNurEinmal);
  rot.addEventListener("click", legeAuf);
}

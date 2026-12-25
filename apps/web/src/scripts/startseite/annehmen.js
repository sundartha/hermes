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
  const ganzerSatz = ebene.querySelector(".hg-vorlesen");
  let takt;
  const schweige = () => ebene.classList.remove("spricht");

  return {
    schweige,
    beginne() {
      const beginn = Date.now();
      ebene.classList.remove("beendet");
      delete uhr.dataset.i18n;
      uhr.textContent = alsUhrzeit(0);
      takt = setInterval(() => (uhr.textContent = alsUhrzeit(Date.now() - beginn)), UHR_TAKT_MS);
    },
    sage(schluessel) {
      const worte = t(schluessel).split(" ");
      for (const teil of [satz, ganzerSatz]) teil.dataset.i18n = schluessel;
      ganzerSatz.textContent = t(schluessel);
      satz.replaceChildren(...worte.flatMap((text, nummer) => [wort(text, nummer), " "]));
      ebene.classList.add("spricht");
      return worte.length * WORT_MS + NACHLAUF_MS;
    },
    beende() {
      clearInterval(takt);
      schweige();
      for (const teil of [satz, ganzerSatz]) {
        delete teil.dataset.i18n;
        teil.replaceChildren();
      }
      ebene.classList.add("beendet");
      uhr.dataset.i18n = "ruf.beendet";
      uhr.textContent = t("ruf.beendet");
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
  let stoppe = null;

  const klingeltBereit = () => !["aus", "nimmt-an", "im-gespraech"].some((stand) => handy.classList.contains(stand));

  const klingle = () => {
    const hatFokus = document.activeElement === rot;
    schieber.classList.add("zieht");
    stelle(telefon, 0);
    schieber.getBoundingClientRect();
    schieber.classList.remove("zieht");
    handy.classList.remove("im-gespraech", "hy-ruht");
    nachAuflegen();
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
    stelle(telefon, 1);
    handy.classList.remove("nimmt-an");
    handy.classList.add("hy-ruht", "im-gespraech");
    bild.beginne();
    stoppe = starteVorschau({ sage: bild.sage, schweige: bild.schweige, ende: legeAuf });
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
  for (const taste of [knopf, rot]) taste.addEventListener("keydown", zaehleGehalteneEingabeNurEinmal);
  rot.addEventListener("click", legeAuf);
}

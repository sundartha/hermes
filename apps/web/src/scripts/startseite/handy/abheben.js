const HOECHSTENS = 1.6;
const UNTER_DER_UEBERSCHRIFT = 18;
const UEBER_DER_UNTERKANTE = 14;
const RAND_LINKS = 34;
const PLATZ_FUER_CAESAR = 104;
const NEBEN_DEM_TELEFON = 12;
const NASE_NEBEN_DEM_TELEFON = 9;
const NEIGUNG_IN_RUHE = 3.5;
const NEIGUNG_BEISEITE = 5.5;
const HALBKREIS_GRAD = 180;
const HAELFTE = 0.5;

const sicht = document.querySelector(".hs-sicht");
const buehne = sicht.querySelector(".hs-buehne");
const telefon = sicht.querySelector(".hs-telefon");
const caesar = sicht.querySelector(".hs-caesar");
const ueberschrift = sicht.querySelector("h1");

const naseNachLinks = (grad) => Math.sin((grad * Math.PI) / HALBKREIS_GRAD) * HAELFTE * caesar.offsetHeight;

function messeAbheben() {
  const { offsetLeft: links, offsetWidth: breit, offsetHeight: hoch } = telefon;
  if (breit === 0) return;
  const oben = ueberschrift.offsetTop + ueberschrift.offsetHeight + UNTER_DER_UEBERSCHRIFT;
  const unten = sicht.offsetHeight - UEBER_DER_UNTERKANTE;
  const platz = buehne.offsetWidth - RAND_LINKS - PLATZ_FUER_CAESAR - NEBEN_DEM_TELEFON;
  const groesser = Math.max(1, Math.min(HOECHSTENS, (unten - oben) / hoch, platz / breit));
  const nase = links + breit + NASE_NEBEN_DEM_TELEFON + naseNachLinks(NEIGUNG_IN_RUHE) - naseNachLinks(NEIGUNG_BEISEITE);
  const werte = {
    "--rs": groesser,
    "--rx": `${RAND_LINKS + breit * groesser * HAELFTE - (links + breit * HAELFTE)}px`,
    "--ry": `${(oben + unten) * HAELFTE - (buehne.offsetTop + telefon.offsetTop + hoch * HAELFTE)}px`,
    "--beiseite": `${RAND_LINKS + breit * groesser + NEBEN_DEM_TELEFON - nase}px`,
  };
  for (const [name, wert] of Object.entries(werte)) sicht.style.setProperty(name, wert);
}

const beobachter = new ResizeObserver(messeAbheben);
for (const teil of [sicht, buehne, ueberschrift]) beobachter.observe(teil);

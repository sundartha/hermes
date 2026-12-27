const HOECHSTENS = 1.6;
const ABSTAND_PX = 16;
const RAND_LINKS_PX = 30;
const PLATZ_FUER_CAESAR = 0.24;
const HALB = 0.5;

export function lassAbheben(start) {
  const buehne = start.querySelector(".start-buehne");
  const telefon = start.querySelector(".telefon");
  const ueberschrift = start.querySelector("h1");

  const messe = () => {
    const { offsetLeft: links, offsetWidth: breit, offsetHeight: hoch } = telefon;
    if (breit === 0 || buehne.offsetWidth === 0) return;
    const oben = ueberschrift.offsetTop + ueberschrift.offsetHeight + ABSTAND_PX;
    const unten = buehne.offsetTop + buehne.offsetHeight - ABSTAND_PX;
    const platz = buehne.offsetWidth * (1 - PLATZ_FUER_CAESAR) - RAND_LINKS_PX;
    const groesser = Math.max(1, Math.min(HOECHSTENS, (unten - oben) / hoch, platz / breit));
    const mitteQuer = Math.max(RAND_LINKS_PX + breit * groesser * HALB, links + breit * HALB);
    start.style.setProperty("--rs", groesser);
    start.style.setProperty("--rx", `${mitteQuer - (links + breit * HALB)}px`);
    start.style.setProperty("--ry", `${(oben + unten) * HALB - (buehne.offsetTop + telefon.offsetTop + hoch * HALB)}px`);
    start.style.setProperty("--beiseite", `${mitteQuer + breit * groesser * HALB - (links + breit)}px`);
  };

  const beobachter = new ResizeObserver(messe);
  for (const teil of [start, buehne, ueberschrift]) beobachter.observe(teil);
}

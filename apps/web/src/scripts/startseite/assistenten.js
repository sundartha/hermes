import takt from "./assistenten.json";

export const ASSISTENT_EVENT = "hermes:assistent";

function zeigeIn(buehne) {
  const anrufer = buehne.querySelector("[data-anrufer]");
  const name = anrufer.querySelector(".ki-name");
  let naechster;

  const setze = () => {
    for (const teil of buehne.querySelectorAll("[data-ki]")) teil.classList.toggle("an", teil.dataset.ki === naechster.id);
    anrufer.dataset.anrufer = naechster.id;
    name.textContent = naechster.name;
  };

  anrufer.addEventListener("animationend", () => {
    if (!anrufer.classList.replace("geht", "kommt")) return anrufer.classList.remove("kommt");
    setze();
  });

  buehne.addEventListener(ASSISTENT_EVENT, ({ detail }) => {
    naechster = detail;
    anrufer.classList.remove("kommt");
    anrufer.classList.add("geht");
  });
}

export function lassAnrufen(buehne, { pausiert = () => false } = {}) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return { rufeNaechsten: () => {}, erstesKlingeln: new Promise(() => {}) };
  zeigeIn(buehne);
  const handy = buehne.querySelector(".hy");
  let runde = 0;
  let uhr;
  const ruht = () => document.hidden || ["aus", "hy-ruht"].some((stand) => handy.classList.contains(stand)) || pausiert();
  const rufe = () => {
    runde += 1;
    const detail = takt.assistenten[runde % takt.assistenten.length];
    buehne.dispatchEvent(new CustomEvent(ASSISTENT_EVENT, { detail }));
  };
  const starteTakt = () => {
    clearInterval(uhr);
    uhr = setInterval(() => ruht() || rufe(), takt.wechselMs);
  };
  handy.classList.add("aus");
  const erstesKlingeln = new Promise((klingelt) => {
    setTimeout(() => {
      handy.classList.replace("aus", "summt");
      starteTakt();
      klingelt();
    }, takt.erstNachMs);
  });
  return {
    erstesKlingeln,
    rufeNaechsten() {
      rufe();
      starteTakt();
    },
  };
}

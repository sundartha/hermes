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

  document.addEventListener(ASSISTENT_EVENT, ({ detail }) => {
    naechster = detail;
    anrufer.classList.remove("kommt");
    anrufer.classList.add("geht");
  });
}

export function lassAnrufen(buehne) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  zeigeIn(buehne);
  const handy = buehne.querySelector(".hy");
  let runde = 0;
  handy.classList.add("aus");
  setTimeout(() => {
    handy.classList.replace("aus", "summt");
    setInterval(() => {
      if (handy.classList.contains("hy-ruht")) return;
      runde += 1;
      const detail = takt.assistenten[runde % takt.assistenten.length];
      document.dispatchEvent(new CustomEvent(ASSISTENT_EVENT, { detail }));
    }, takt.wechselMs);
  }, takt.erstNachMs);
}

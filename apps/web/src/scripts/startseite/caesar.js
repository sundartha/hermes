import { LANG_EVENT, fuelleText } from "../../lib/i18n.js";

const SPRUECHE = 5;
const LESEZEIT_MS = 4200;

export function lassCaesarAntworten(start) {
  const caesar = start.querySelector(".start-caesar");
  const spruch = start.querySelector(".start-spruch");
  let nummer = 0;
  let uhr = 0;

  const zeige = () => fuelleText(spruch, `start.spruch${nummer}`, {});
  const verstumme = () => {
    spruch.setAttribute("hidden", "");
    caesar.classList.remove("nickt");
  };

  caesar.addEventListener("click", () => {
    clearTimeout(uhr);
    nummer = (nummer % SPRUECHE) + 1;
    verstumme();
    caesar.getBoundingClientRect();
    caesar.classList.add("nickt");
    zeige();
    spruch.removeAttribute("hidden");
    uhr = setTimeout(verstumme, LESEZEIT_MS);
  });
  document.addEventListener(LANG_EVENT, () => spruch.hidden || zeige());
}

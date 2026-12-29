import { LANG_EVENT, t } from "../lib/i18n.js";
import { ladeMinutenverbrauch, verbrauchszeilen } from "../lib/minutenverbrauch.js";
import { el } from "../lib/render.js";
import { landName } from "../lib/subscribe.js";

const status = document.querySelector("[data-verbrauch-status]");
const ergebnis = document.querySelector("[data-verbrauch-ergebnis]");
const auswahl = ergebnis.querySelector("select");
const [tabellenkoerper] = ergebnis.querySelector("table").tBodies;

function zeigeStatus(key) {
  const satz = el(document, "p", "", t(key));
  satz.dataset.i18n = key;
  status.replaceChildren(satz);
}

function tabellenzeile({ land, festnetz, handy }) {
  const name = el(document, "th", "", land);
  name.scope = "row";
  const zeile = el(document, "tr");
  zeile.append(name, el(document, "td", "", festnetz), el(document, "td", "", handy));
  return zeile;
}

function zeigeOderMeldeAusfall(zeige) {
  try {
    zeige();
  } catch {
    ergebnis.hidden = true;
    zeigeStatus("minutenverbrauch.nichtVerfuegbar");
  }
}

function zeigeUebersicht(uebersicht) {
  const zeichne = () => {
    for (const option of auswahl.options) option.textContent = landName(option.value);
    tabellenkoerper.replaceChildren(...verbrauchszeilen(uebersicht, auswahl.value).map(tabellenzeile));
  };
  auswahl.replaceChildren(
    ...uebersicht.nummernlaender.map((land) => {
      const option = el(document, "option");
      option.value = land;
      return option;
    }),
  );
  zeichne();
  auswahl.addEventListener("change", () => zeigeOderMeldeAusfall(zeichne));
  document.addEventListener(LANG_EVENT, () => zeigeOderMeldeAusfall(zeichne));
  status.replaceChildren();
  ergebnis.hidden = false;
}

zeigeStatus("minutenverbrauch.laedt");
const uebersicht = await ladeMinutenverbrauch();
zeigeOderMeldeAusfall(() => zeigeUebersicht(uebersicht));

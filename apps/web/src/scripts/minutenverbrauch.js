import { LANG_EVENT, t } from "../lib/i18n.js";
import { groessterVerbrauch, ladeMinutenverbrauch, minutenwort, passendeLaender, uhrgroesse, verbrauchsangaben } from "../lib/minutenverbrauch.js";
import { el } from "../lib/render.js";
import { landName } from "../lib/subscribe.js";

const ZUERST_GEZEIGT = "DE";
const MEISTE_RAUTEN = 12;
const WENDEN_MS = 700;
const NETZE = ["festnetz", "handy"];

const status = document.querySelector("[data-verbrauch-status]");
const ergebnis = document.querySelector("[data-verbrauch-ergebnis]");
const buehne = document.querySelector("[data-verbrauch-buehne]");
const suche = buehne.querySelector("[data-verbrauch-suche]");
const ziel = buehne.querySelector("[data-verbrauch-land]");
const auswahl = ergebnis.querySelector("select");
const tabelle = ergebnis.querySelector("table");
const [tabellenkoerper] = tabelle.tBodies;
const keinTreffer = ergebnis.querySelector("[data-verbrauch-leer]");
const ruhig = matchMedia("(prefers-reduced-motion: reduce)");

function zeigeStatus(key) {
  const satz = el(document, "p", "", t(key));
  satz.dataset.i18n = key;
  status.replaceChildren(satz);
}

function verbrauchszelle({ von, bis, text }) {
  const rauten = el(document, "span", "mv-rauten");
  rauten.setAttribute("aria-hidden", "true");
  rauten.style.setProperty("--von", Math.min(von, MEISTE_RAUTEN));
  rauten.style.setProperty("--bis", Math.min(bis, MEISTE_RAUTEN));
  const zelle = el(document, "td");
  zelle.append(el(document, "span", "", text), rauten);
  return zelle;
}

function tabellenzeile({ code, land, festnetz, handy }, gewaehlt) {
  const name = el(document, "th", "", land);
  name.scope = "row";
  const zeile = el(document, "tr");
  zeile.dataset.land = code;
  if (code === gewaehlt) zeile.dataset.gewaehlt = "";
  zeile.append(name, verbrauchszelle(festnetz), verbrauchszelle(handy));
  return zeile;
}

function leereBuehne() {
  delete buehne.dataset.bereit;
  delete ziel.dataset.land;
  ziel.textContent = "";
  for (const wert of buehne.querySelectorAll("[data-wert]")) wert.textContent = "–";
  for (const wort of buehne.querySelectorAll("[data-wort]")) wort.textContent = "";
}

function zeigeOderMeldeAusfall(zeige) {
  try {
    zeige();
  } catch {
    ergebnis.hidden = true;
    leereBuehne();
    zeigeStatus("minutenverbrauch.nichtVerfuegbar");
  }
}

function wendeUhr(uhr) {
  if (ruhig.matches) return;
  uhr.querySelector("svg").animate({ rotate: ["180deg", "0deg"] }, { duration: WENDEN_MS, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
}

function zeigeAufDerBuehne(angabe, groesster) {
  const neuesLand = ziel.dataset.land !== angabe.code;
  ziel.dataset.land = angabe.code;
  ziel.textContent = angabe.land;
  for (const netz of NETZE) {
    const uhr = buehne.querySelector(`[data-verbrauch-netz="${netz}"]`);
    uhr.querySelector("[data-wert]").textContent = angabe[netz].text;
    uhr.querySelector("[data-wort]").textContent = minutenwort(angabe[netz]);
    uhr.style.setProperty("--gr", uhrgroesse(angabe[netz].bis, groesster));
    if (neuesLand && buehne.dataset.bereit !== undefined) wendeUhr(uhr);
  }
}

function zeigeUebersicht(uebersicht) {
  let angaben = [];
  let gewaehlt = ZUERST_GEZEIGT;

  const lies = () => {
    for (const option of auswahl.options) option.textContent = landName(option.value);
    angaben = verbrauchsangaben(uebersicht, auswahl.value);
  };
  const zeichne = () => {
    const passend = passendeLaender(angaben, suche.value);
    const aufDerBuehne = angaben.find(({ code }) => code === gewaehlt) ?? passend[0] ?? angaben[0];
    gewaehlt = aufDerBuehne.code;
    tabellenkoerper.replaceChildren(...passend.map((angabe) => tabellenzeile(angabe, gewaehlt)));
    tabelle.hidden = passend.length === 0;
    keinTreffer.hidden = passend.length > 0;
    zeigeAufDerBuehne(aufDerBuehne, groessterVerbrauch(angaben));
  };
  const liesUndZeichne = () =>
    zeigeOderMeldeAusfall(() => {
      lies();
      zeichne();
    });

  auswahl.replaceChildren(
    ...uebersicht.nummernlaender.map((land) => {
      const option = el(document, "option");
      option.value = land;
      return option;
    }),
  );
  lies();
  zeichne();
  auswahl.addEventListener("change", liesUndZeichne);
  document.addEventListener(LANG_EVENT, liesUndZeichne);
  suche.addEventListener("input", () =>
    zeigeOderMeldeAusfall(() => {
      const [bester] = passendeLaender(angaben, suche.value);
      if (bester && suche.value.trim()) gewaehlt = bester.code;
      zeichne();
    }),
  );
  tabellenkoerper.addEventListener("click", (event) => {
    const zeile = event.target.closest("tr");
    if (!zeile) return;
    gewaehlt = zeile.dataset.land;
    zeigeOderMeldeAusfall(zeichne);
  });
  status.replaceChildren();
  ergebnis.hidden = false;
  buehne.dataset.bereit = "";
}

zeigeStatus("minutenverbrauch.laedt");
const uebersicht = await ladeMinutenverbrauch();
zeigeOderMeldeAusfall(() => zeigeUebersicht(uebersicht));

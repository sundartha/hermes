import { LANG_EVENT, t } from "../lib/i18n.js";
import { groessterVerbrauch, ladeMinutenverbrauch, minutenwort, passendeLaender, registerbuchstaben, uhrgroesse, verbrauchsangaben } from "../lib/minutenverbrauch.js";
import { el } from "../lib/render.js";
import { landName } from "../lib/subscribe.js";

const ZUERST_GEZEIGT = "DE";
const MEISTE_RAUTEN = 12;
const WENDEN_MS = 700;
const SCHREIBEN_MS = 900;
const FEDERZUG = ["rotate(0deg)", "rotate(-4deg)", "rotate(3deg) translateX(3px)", "rotate(-2deg) translateX(1px)", "rotate(2deg) translateX(4px)", "rotate(0deg)"];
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
const feder = buehne.querySelector(".wunsch-feder");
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

function tabellenzeile({ code, land, festnetz, handy }, gewaehlt, buchstabe) {
  const name = el(document, "th", "", land);
  name.scope = "row";
  const zeile = el(document, "tr");
  zeile.dataset.land = code;
  if (code === gewaehlt) zeile.dataset.gewaehlt = "";
  if (buchstabe) {
    zeile.dataset.anfang = buchstabe;
    name.dataset.anfang = buchstabe;
  }
  zeile.append(name, verbrauchszelle(festnetz), verbrauchszelle(handy));
  return zeile;
}

function leereBuehne() {
  delete buehne.dataset.bereit;
  buehne.dataset.aus = "";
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

function schreibeMit() {
  if (ruhig.matches) return;
  feder.animate({ transform: FEDERZUG }, { duration: SCHREIBEN_MS, easing: "ease-in-out" });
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
  if (neuesLand && buehne.dataset.bereit !== undefined) schreibeMit();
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
    const buchstaben = registerbuchstaben(passend.map(({ land }) => land));
    tabellenkoerper.replaceChildren(...passend.map((angabe, stelle) => tabellenzeile(angabe, gewaehlt, buchstaben[stelle])));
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
  delete buehne.dataset.aus;
  buehne.dataset.bereit = "";
}

zeigeStatus("minutenverbrauch.laedt");
const uebersicht = await ladeMinutenverbrauch();
zeigeOderMeldeAusfall(() => zeigeUebersicht(uebersicht));

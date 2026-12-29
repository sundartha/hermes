import { antwortMitFrist } from "./antwort-mit-frist.js";
import { t } from "./i18n.js";
import { MINUTENVERBRAUCH_URL } from "./routes.js";
import { fill, landNamen, landNamenInJederSprache, vergleicheNamen } from "./subscribe.js";

const FRIST_MS = 30_000;
const AUFGELOESTER_CODE_MEHRERER_INSELN = "AN";
const KLEINSTE_UHR = 0.6;
const STELLEN = 3;
const AM_ANFANG = 0;
const ANDERER_NAME = 1;
const MITTENDRIN = 2;

const zielName = (code) =>
  code === AUFGELOESTER_CODE_MEHRERER_INSELN ? t("minutenverbrauch.antillen") : landNamen(code.split("/"));

const spanneAlsText = ([von, bis]) => (von === bis ? `${von}` : fill(t("minutenverbrauch.spanne"), { von, bis }));

const netzangabe = ([von, bis]) => ({ von, bis, text: spanneAlsText([von, bis]) });

const ohneAkzente = (text) => text.normalize("NFD").replace(/\p{M}/gu, "");

const schlicht = (text) => ohneAkzente(text).toLowerCase().trim();

const ausgeschriebenUndInDerAnderenSprache = (code) => code.split("/").flatMap(landNamenInJederSprache).map(schlicht);

export async function ladeMinutenverbrauch() {
  const { body } = await antwortMitFrist(MINUTENVERBRAUCH_URL, { fristMs: FRIST_MS });
  return body;
}

export function verbrauchsangaben({ laender }, nummernland) {
  return laender
    .filter(({ verbrauch }) => verbrauch[nummernland])
    .map(({ land, verbrauch }) => ({
      code: land,
      land: zielName(land),
      weitereNamen: ausgeschriebenUndInDerAnderenSprache(land),
      festnetz: netzangabe(verbrauch[nummernland].festnetz),
      handy: netzangabe(verbrauch[nummernland].handy),
    }))
    .sort((eine, andere) => vergleicheNamen(eine.land, andere.land));
}

export function verbrauchszeilen(uebersicht, nummernland) {
  return verbrauchsangaben(uebersicht, nummernland).map(({ land, festnetz, handy }) => ({ land, festnetz: festnetz.text, handy: handy.text }));
}

function trefferart(angabe, gesucht) {
  const name = schlicht(angabe.land);
  if (name.startsWith(gesucht)) return AM_ANFANG;
  if (angabe.weitereNamen.some((weiterer) => weiterer.startsWith(gesucht))) return ANDERER_NAME;
  return name.includes(gesucht) ? MITTENDRIN : null;
}

export function passendeLaender(angaben, suche) {
  const gesucht = schlicht(suche);
  if (!gesucht) return angaben;
  const treffer = angaben.map((angabe) => ({ angabe, art: trefferart(angabe, gesucht) })).filter(({ art }) => art !== null);
  const besteZuerst = treffer.toSorted((einer, anderer) => einer.art - anderer.art);
  return besteZuerst.map(({ angabe }) => angabe);
}

export function groessterVerbrauch(angaben) {
  return Math.max(...angaben.flatMap(({ festnetz, handy }) => [festnetz.bis, handy.bis]));
}

export function uhrgroesse(verbrauch, groesster) {
  if (groesster <= 1) return KLEINSTE_UHR;
  const anteil = Math.log(verbrauch) / Math.log(groesster);
  return Number((KLEINSTE_UHR + (1 - KLEINSTE_UHR) * anteil).toFixed(STELLEN));
}

export const minutenwort = ({ bis }) => t(bis === 1 ? "minutenverbrauch.minute" : "minutenverbrauch.minuten");

const anfangsbuchstabe = (name) => ohneAkzente(name).charAt(0).toUpperCase();

export function registerbuchstaben(namen) {
  return namen.map((name, stelle) => {
    const buchstabe = anfangsbuchstabe(name);
    const davor = stelle > 0 ? anfangsbuchstabe(namen[stelle - 1]) : "";
    return buchstabe === davor ? "" : buchstabe;
  });
}

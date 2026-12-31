import { applyStaticTranslations, getLang } from "../../lib/i18n.js";
import { WUNSCH_URL } from "../../lib/routes.js";
import { reportEvent } from "../statistik-melden.js";

const FRIST_MS = 20_000;
const SCHREIBT_NOCH_MS = 500;
const MELDUNG_ZU = Object.freeze({ 400: "wunsch.pruefen", 429: "wunsch.zuviel" });

const formular = document.querySelector("[data-wunsch]");
const zettel = formular.parentElement;
const abschnitt = formular.closest("section");
const danke = zettel.querySelector("[data-wunsch-danke]");
const meldung = formular.querySelector("[data-wunsch-meldung]");
const knopf = formular.querySelector("button");
const { wunsch } = formular.elements;

let hoertAufZuSchreiben = 0;
let istUnterwegs = false;

function schreibeMit() {
  abschnitt.setAttribute("data-schreibt", "");
  clearTimeout(hoertAufZuSchreiben);
  hoertAufZuSchreiben = setTimeout(() => abschnitt.removeAttribute("data-schreibt"), SCHREIBT_NOCH_MS);
}

function zeige(element, schluessel) {
  if (schluessel) element.setAttribute("data-i18n", schluessel);
  else {
    element.removeAttribute("data-i18n");
    element.replaceChildren();
  }
  applyStaticTranslations(element.parentElement);
}

async function sende() {
  const felder = new URLSearchParams(new FormData(formular));
  felder.set("sprache", getLang());
  try {
    const { ok, status } = await fetch(WUNSCH_URL, { method: "POST", body: felder, signal: AbortSignal.timeout(FRIST_MS) });
    return ok ? null : (MELDUNG_ZU[status] ?? "wunsch.fehler");
  } catch {
    return "wunsch.fehler";
  }
}

function zeigeDanke(istDa) {
  danke.hidden = !istDa;
  formular.toggleAttribute("inert", istDa);
  zettel.toggleAttribute("data-geschickt", istDa);
  (istDa ? danke : wunsch).focus({ preventScroll: true });
}

function sperreOhneFokusverlust(gesperrt) {
  istUnterwegs = gesperrt;
  knopf.setAttribute("aria-disabled", String(gesperrt));
  zeige(knopf.firstElementChild, gesperrt ? "wunsch.sendet" : "wunsch.knopf");
}

async function schickeAb(ereignis) {
  ereignis.preventDefault();
  if (istUnterwegs) return;
  zeige(meldung, null);
  sperreOhneFokusverlust(true);
  const fehler = await sende();
  sperreOhneFokusverlust(false);
  if (fehler) return zeige(meldung, fehler);
  reportEvent("Wunsch abgeschickt");
  formular.reset();
  zeigeDanke(true);
}

wunsch.addEventListener("input", schreibeMit);
formular.addEventListener("submit", schickeAb);
danke.querySelector("button").addEventListener("click", () => zeigeDanke(false));

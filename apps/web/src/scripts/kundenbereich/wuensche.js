import { ApiError, HTTP_FORBIDDEN, HTTP_UNAUTHORIZED, deleteWish, fetchWishes } from "../../lib/api.js";
import { languageName, wishTime } from "../../lib/subscribe.js";
import { ziehtUm } from "../umzug.js";

const HTTP_NOT_FOUND = 404;
const ZUSTAND_ZU = Object.freeze({ [HTTP_UNAUTHORIZED]: "abgemeldet", [HTTP_FORBIDDEN]: "gesperrt" });

const eines = (name, in_ = document) => in_.querySelector(`[data-${name}]`);
const stand = eines("stand");
const liste = eines("liste");
const aeltere = eines("aeltere");
const aeltereFehler = eines("aeltere-fehler");
const vorlage = eines("vorlage");

let aeltesteId = null;

function zeigeZustand(zustand) {
  for (const teil of document.querySelectorAll("[data-zustand]")) teil.hidden = teil.dataset.zustand !== zustand;
}

const zustandZu = (fehler) => (fehler instanceof ApiError && ZUSTAND_ZU[fehler.status]) || "fehler";

function zeigeAntwort(eintrag, email) {
  const antwort = eines("antwort", eintrag);
  antwort.hidden = !email;
  eines("ohne", eintrag).hidden = Boolean(email);
  if (!email) return;
  antwort.textContent = email;
  antwort.href = `mailto:${encodeURIComponent(email).replace("%40", "@")}`;
}

function herkunftsangabe({ herkunft, sprache }) {
  if (herkunft !== "chat") return sprache === "en" ? "auf der englischen Seite geschrieben" : "";
  return /^de\b/.test(sprache) ? "aus dem Chat" : `aus dem Chat, auf ${languageName(sprache)}`;
}

function zeigeHerkunft(eintrag, wunsch) {
  const herkunft = eines("herkunft", eintrag);
  herkunft.textContent = herkunftsangabe(wunsch);
  herkunft.hidden = !herkunft.textContent;
}

function fragtNach(eintrag, fragt) {
  eines("loeschen", eintrag).hidden = fragt;
  eines("wirklich", eintrag).hidden = !fragt;
  eines("behalten", eintrag).hidden = !fragt;
}

async function istGeloescht(id) {
  try {
    await deleteWish(id);
    return true;
  } catch (fehler) {
    return fehler instanceof ApiError && fehler.status === HTTP_NOT_FOUND;
  }
}

function nimmHeraus(eintrag) {
  const naechster = eintrag.nextElementSibling ?? eintrag.previousElementSibling;
  eintrag.remove();
  stand.textContent = "Der Wunsch ist gelöscht.";
  if (naechster) return eines("loeschen", naechster).focus();
  eines("titel").focus();
  return aeltere.hidden ? zeigeZustand("leer") : ladeAeltere();
}

async function loesche(eintrag, id) {
  const wirklich = eines("wirklich", eintrag);
  const fehler = eines("fehler", eintrag);
  if (wirklich.getAttribute("aria-disabled") === "true") return;
  wirklich.setAttribute("aria-disabled", "true");
  fehler.hidden = true;
  if (await istGeloescht(id)) {
    nimmHeraus(eintrag);
    return;
  }
  wirklich.removeAttribute("aria-disabled");
  fehler.hidden = false;
}

function baueEintrag({ id, eingegangenAt, wunsch, email, sprache, herkunft }) {
  const eintrag = vorlage.content.firstElementChild.cloneNode(true);
  const zeit = eintrag.querySelector("time");
  zeit.dateTime = eingegangenAt;
  zeit.textContent = wishTime(eingegangenAt);
  zeigeHerkunft(eintrag, { herkunft, sprache });
  eines("text", eintrag).textContent = wunsch;
  zeigeAntwort(eintrag, email);
  eines("loeschen", eintrag).addEventListener("click", () => {
    fragtNach(eintrag, true);
    eines("behalten", eintrag).focus();
  });
  eines("behalten", eintrag).addEventListener("click", () => {
    fragtNach(eintrag, false);
    eines("loeschen", eintrag).focus();
  });
  eines("wirklich", eintrag).addEventListener("click", () => loesche(eintrag, id));
  return eintrag;
}

function haengeAn({ wuensche, weitere }) {
  liste.append(...wuensche.map(baueEintrag));
  aeltesteId = wuensche.at(-1)?.id ?? aeltesteId;
  aeltere.hidden = !weitere;
  zeigeZustand(liste.childElementCount > 0 ? "liste" : "leer");
}

async function ladeAeltere() {
  aeltereFehler.hidden = true;
  aeltere.disabled = true;
  try {
    haengeAn(await fetchWishes(aeltesteId));
  } catch {
    aeltereFehler.hidden = false;
  }
  aeltere.disabled = false;
}

async function lade() {
  zeigeZustand(null);
  stand.textContent = "Die Wünsche werden geladen.";
  try {
    haengeAn(await fetchWishes());
  } catch (fehler) {
    zeigeZustand(zustandZu(fehler));
  }
  stand.textContent = "";
}

if (!ziehtUm()) {
  eines("nochmal").addEventListener("click", lade);
  aeltere.addEventListener("click", ladeAeltere);
  lade();
}

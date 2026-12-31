import { LANG_EVENT, applyStaticTranslations, festeSprache, getLang, merkeSprache, setLang } from "../lib/i18n.js";
import { HOME_PATH } from "../lib/routes.js";

function setzeLinksDerSprache(lang, seite) {
  for (const link of seite.querySelectorAll("[data-href-de]")) {
    if (!link.dataset.hrefEn) link.dataset.hrefEn = link.getAttribute("href");
    link.setAttribute("href", lang === "de" ? link.dataset.hrefDe : link.dataset.hrefEn);
  }
}

function markLangButtons(lang, seite) {
  for (const btn of seite.querySelectorAll("[data-lang]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.lang === lang));
  }
}

export function zeigeSprache(lang, seite = document) {
  seite.documentElement.setAttribute("lang", lang);
  applyStaticTranslations(seite, lang);
  setzeLinksDerSprache(lang, seite);
  markLangButtons(lang, seite);
}

function waehle(lang) {
  const fest = festeSprache();
  if (!fest || fest === lang) {
    setLang(lang);
    return;
  }
  merkeSprache(lang);
  location.assign(`${HOME_PATH}${location.hash}`);
}

export function wireSprachwahl(onChange = () => {}) {
  const apply = (lang) => {
    zeigeSprache(lang);
    onChange(lang);
  };
  for (const btn of document.querySelectorAll("[data-lang]")) {
    btn.addEventListener("click", () => waehle(btn.dataset.lang));
  }
  document.addEventListener(LANG_EVENT, () => apply(document.documentElement.lang));
  if (getLang() !== document.documentElement.lang) apply(getLang());
}

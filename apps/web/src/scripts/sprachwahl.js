import { LANG_EVENT, applyStaticTranslations, getLang, setLang } from "../lib/i18n.js";

function translateLegalLinks(lang) {
  for (const link of document.querySelectorAll("[data-href-de]")) {
    if (!link.dataset.hrefEn) link.dataset.hrefEn = link.getAttribute("href");
    link.setAttribute("href", lang === "de" ? link.dataset.hrefDe : link.dataset.hrefEn);
  }
}

function markLangButtons(lang) {
  for (const btn of document.querySelectorAll("[data-lang]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.lang === lang));
  }
}

export function wireSprachwahl(onChange = () => {}) {
  const apply = (lang) => {
    document.documentElement.lang = lang;
    applyStaticTranslations(document, lang);
    translateLegalLinks(lang);
    markLangButtons(lang);
    onChange(lang);
  };
  for (const btn of document.querySelectorAll("[data-lang]")) {
    btn.addEventListener("click", () => setLang(btn.dataset.lang));
  }
  document.addEventListener(LANG_EVENT, () => apply(document.documentElement.lang));
  if (getLang() !== document.documentElement.lang) apply(getLang());
}

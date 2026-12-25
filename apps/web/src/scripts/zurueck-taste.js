// Die Zurück-Taste holt eine Seite oft unverändert aus dem Zwischenspeicher des Browsers, mit altem Stand.
export function beiRueckkehrAusZwischenspeicher(frischeAuf) {
  window.addEventListener("pageshow", (ereignis) => {
    if (ereignis.persisted) frischeAuf();
  });
}

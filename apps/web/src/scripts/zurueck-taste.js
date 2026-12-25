export function beiRueckkehrAusZwischenspeicher(frischeAuf) {
  window.addEventListener("pageshow", (ereignis) => {
    if (ereignis.persisted) frischeAuf();
  });
}

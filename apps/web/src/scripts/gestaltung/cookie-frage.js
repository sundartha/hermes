(() => {
  const { schluessel, fassung } = document.currentScript.dataset;
  const beantwortet = () => {
    try {
      return JSON.parse(localStorage.getItem(schluessel))?.version === Number(fassung);
    } catch {
      return false;
    }
  };
  if (beantwortet()) return;

  const zeige = () => {
    const frage = document.querySelector("[data-consent-root]");
    if (frage) frage.hidden = false;
    return Boolean(frage);
  };
  if (zeige()) return;
  new MutationObserver((_aenderungen, beobachter) => {
    if (zeige()) beobachter.disconnect();
  }).observe(document.documentElement, { childList: true, subtree: true });
})();

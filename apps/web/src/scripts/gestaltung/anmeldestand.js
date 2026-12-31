(() => {
  const HOECHSTENS_WARTEN_MS = 3_000;
  const { abfrage } = document.currentScript.dataset;
  if (location.origin !== new URL(abfrage).origin) return;

  const zeige = (stand) => {
    document.documentElement.dataset.anmeldestand = stand;
  };

  let juengste;
  const frage = async () => {
    juengste?.abort();
    const diese = new AbortController();
    juengste = diese;
    zeige("offen");
    const frist = setTimeout(() => diese.abort(), HOECHSTENS_WARTEN_MS);
    const angemeldet = await fetch(abfrage, { signal: diese.signal }).then(
      (antwort) => antwort.ok,
      () => false,
    );
    clearTimeout(frist);
    if (diese === juengste) zeige(angemeldet ? "angemeldet" : "abgemeldet");
  };

  frage();
  window.addEventListener("pageshow", (ereignis) => {
    if (ereignis.persisted) frage();
  });
})();

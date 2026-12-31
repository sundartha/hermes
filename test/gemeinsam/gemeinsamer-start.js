export async function gemeinsamerStart(t, starte) {
  const aufraeumen = [];
  const kontext = { signal: t.signal, mock: t.mock, after: (schritt) => aufraeumen.push(schritt) };
  let freigeben;
  const alleFaelleFertig = new Promise((fertig) => (freigeben = fertig));
  let lauf;
  t.after(async () => {
    freigeben();
    try {
      await lauf;
    } finally {
      for (const schritt of aufraeumen.reverse()) await schritt();
    }
  });
  return new Promise((bereit, fehlgeschlagen) => {
    lauf = starte(kontext, (umgebung) => {
      bereit(umgebung);
      return alleFaelleFertig;
    });
    lauf.catch(fehlgeschlagen);
  });
}

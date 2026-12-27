export async function konfigurationMit(umgebung, ladeFrisch) {
  const namen = Object.keys(umgebung);
  const gesichert = Object.fromEntries(namen.map((name) => [name, process.env[name]]));
  const setze = (werte) => {
    for (const [name, wert] of Object.entries(werte)) {
      if (wert === undefined) delete process.env[name];
      else process.env[name] = wert;
    }
  };
  try {
    setze(umgebung);
    return await ladeFrisch();
  } finally {
    setze(gesichert);
  }
}

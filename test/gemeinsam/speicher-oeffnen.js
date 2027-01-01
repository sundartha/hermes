export async function oeffneSpeicherAn(modul) {
  await modul.oeffneSpeicher();
  const { macheKundendaten } = await import("../../src/kundendaten/eingang.ts");
  const { macheAnrufdaten } = await import("../../src/anrufdaten/eingang.ts");
  const verbindungen = { lesend: modul.leseVerbindung, schreibend: modul.schreibVerbindung };
  return { ...modul, ...macheKundendaten(verbindungen), ...macheAnrufdaten(verbindungen) };
}

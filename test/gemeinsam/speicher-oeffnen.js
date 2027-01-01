export async function oeffneSpeicherAn(modul) {
  await modul.oeffneSpeicher();
  const { macheKundendaten } = await import("../../src/kundendaten/eingang.ts");
  const { macheAnrufdaten } = await import("../../src/anrufdaten/eingang.ts");
  const { macheNummerndaten } = await import("../../src/nummern/eingang.ts");
  const { leseVerbindung: lesend, schreibVerbindung: schreibend, nachLaufendenSchreibern, anrufeDesKundenLoeschen } = modul;
  const kundendaten = macheKundendaten({ lesend, schreibend, nachLaufendenSchreibern, anrufeDesKundenLoeschen });
  const nummerndaten = macheNummerndaten({ ...modul, lesend, schreibend, kundendaten });
  return { ...modul, ...kundendaten, ...macheAnrufdaten({ lesend, schreibend }), ...nummerndaten };
}

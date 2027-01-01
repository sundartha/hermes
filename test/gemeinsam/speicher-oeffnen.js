export async function oeffneSpeicherAn(modul) {
  await modul.oeffneSpeicher();
  const { macheAnrufdaten } = await import("../../src/anrufdaten/eingang.ts");
  return { ...modul, ...macheAnrufdaten({ lesend: modul.leseVerbindung, schreibend: modul.schreibVerbindung }) };
}

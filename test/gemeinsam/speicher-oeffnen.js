import { macheKundendaten } from "../../src/kundendaten/eingang.ts";

export async function oeffneSpeicherAn(modul) {
  await modul.oeffneSpeicher();
  const { leseVerbindung, schreibVerbindung, nachLaufendenSchreibern, anrufeDesKundenLoeschen } = modul;
  const kundendaten = macheKundendaten({ lesend: leseVerbindung, schreibend: schreibVerbindung, nachLaufendenSchreibern, anrufeDesKundenLoeschen });
  return { ...modul, ...kundendaten };
}

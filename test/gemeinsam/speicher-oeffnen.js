import { macheKundendaten } from "../../src/kundendaten/eingang.ts";

export async function oeffneSpeicherAn(modul) {
  await modul.oeffneSpeicher();
  return { ...modul, ...macheKundendaten({ lesend: modul.leseVerbindung, schreibend: modul.schreibVerbindung }) };
}

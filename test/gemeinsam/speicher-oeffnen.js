export async function oeffneSpeicherAn(modul) {
  await modul.oeffneSpeicher();
  const { macheKundendaten } = await import("../../src/kundendaten/eingang.ts");
  const { macheAnrufAnlegen, macheAnrufdaten } = await import("../../src/anrufdaten/eingang.ts");
  const { macheAnrufAnspruch, macheAnrufedaten, macheAnrufende } = await import("../../src/anrufe/eingang.ts");
  const { macheNummerndaten } = await import("../../src/nummern/eingang.ts");
  const { macheRueckfragedaten } = await import("../../src/consult/eingang.ts");
  const { machePosteingangsdaten } = await import("../../src/posteingang/eingang.ts");
  const { anrufZaehlen, macheAbrechnungsdaten } = await import("../../src/billing/eingang.ts");
  const { macheBetriebsdaten } = await import("../../src/betrieb/eingang.ts");
  const { leseVerbindung: lesend, schreibVerbindung: schreibend, nachLaufendenSchreibern, schreibvorgaenge, schreibreihe, wache, eigeneKennung, besitzLage } = modul;
  const kundendaten = macheKundendaten({ lesend, schreibend, nachLaufendenSchreibern });
  const anrufdaten = macheAnrufdaten({ lesend, schreibend, schreibvorgaenge, schreibreihe, wache, nachLaufendenSchreibern });
  const anrufAnlegen = macheAnrufAnlegen({ runner: lesend, schreiber: schreibend, schreibvorgaenge, schreibreihe, wache, anrufZaehlen });
  const anrufAnspruch = macheAnrufAnspruch({ schreibvorgaenge, schreibreihe, anrufBeanspruchen: anrufAnlegen.anrufBeanspruchen });
  const anrufende = macheAnrufende({ runner: lesend, schreibreihe, wache });
  const anrufedaten = macheAnrufedaten({ lesend, schreibend, besitzLage, schreibeJeAnruf: schreibreihe.schreibeJeAnruf });
  const nummerndaten = macheNummerndaten({ ...modul, ...anrufdaten, lesend, schreibend, kundendaten });
  const rueckfragedaten = macheRueckfragedaten({ lesend });
  const posteingangsdaten = machePosteingangsdaten({
    lesend,
    schreibend,
    posteingangGesehen: anrufdaten.posteingangGesehen,
    zusammenfassungSchreiben: anrufdaten.zusammenfassungSchreiben,
  });
  const betriebsdaten = macheBetriebsdaten({ lesend, schreibend, eigeneKennung });
  const abrechnungsdaten = macheAbrechnungsdaten({ runner: lesend, schreiber: schreibend });
  return { ...modul, ...kundendaten, ...anrufdaten, ...anrufAnlegen, ...anrufAnspruch, ...anrufende, ...anrufedaten, ...nummerndaten, ...rueckfragedaten, ...posteingangsdaten, ...betriebsdaten, ...abrechnungsdaten };
}

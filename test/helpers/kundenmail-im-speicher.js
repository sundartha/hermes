export function kundenmailImSpeicher() {
  const auftraege = new Map();
  return {
    kundenmailVormerken: async (auftrag) => {
      const schluessel = `${auftrag.anlass}:${auftrag.aboKennung}`;
      if (!auftraege.has(schluessel)) auftraege.set(schluessel, { ...auftrag });
    },
  };
}

export function kundenmailImSpeicher() {
  const auftraege = new Map();
  return {
    kundenmailVormerken: async (auftrag) => {
      const schluessel = `${auftrag.anlass}:${auftrag.aboKennung}`;
      if (!auftraege.has(schluessel)) auftraege.set(schluessel, { ...auftrag });
    },
    kundenmailFreigeben: async (freigabe) => {
      const auftrag = auftraege.get(`${freigabe?.anlass}:${freigabe?.aboKennung}`);
      if (auftrag && !auftrag.freigegeben) Object.assign(auftrag, { freigegeben: true, planSlug: freigabe.planSlug ?? auftrag.planSlug });
    },
  };
}

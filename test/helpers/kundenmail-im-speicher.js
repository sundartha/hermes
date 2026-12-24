export function kundenmailImSpeicher() {
  const auftraege = new Map();
  const vertragWartet = (aboKennung) => {
    const vertrag = auftraege.get(`vertrag:${aboKennung}`);
    return Boolean(vertrag && !vertrag.freigegeben);
  };
  return {
    kundenmailVormerken: async (auftrag) => {
      const schluessel = `${auftrag.anlass}:${auftrag.aboKennung}`;
      if (auftraege.has(schluessel) || vertragWartet(auftrag.aboKennung)) return;
      auftraege.set(schluessel, { daten: {}, ...auftrag, freigegeben: auftrag.freigeben === true });
    },
    kundenmailFreigeben: async (freigabe) => {
      const auftrag = auftraege.get(`${freigabe?.anlass}:${freigabe?.aboKennung}`);
      if (auftrag && !auftrag.freigegeben) Object.assign(auftrag, { freigegeben: true, planSlug: freigabe.planSlug ?? auftrag.planSlug });
    },
  };
}

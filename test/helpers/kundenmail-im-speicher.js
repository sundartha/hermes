export function kundenmailImSpeicher() {
  const zeilen = [];
  const vertragWartet = (aboKennung) =>
    zeilen.some((zeile) => zeile.anlass === "vertrag" && zeile.aboKennung === aboKennung && !zeile.freigegeben);
  return {
    kundenmailVormerken: async (auftrag) => {
      const thema = auftrag.thema ?? auftrag.anlass;
      const stand = auftrag.stand ?? "";
      const desThemas = zeilen.filter((zeile) => zeile.thema === thema && zeile.aboKennung === auftrag.aboKennung);
      const neueste = desThemas.at(-1);
      const unveraendert = neueste && neueste.anlass === auftrag.anlass && neueste.stand === stand;
      if (unveraendert || vertragWartet(auftrag.aboKennung)) return;
      zeilen.push({ daten: {}, ...auftrag, thema, stand, folge: Math.max(-1, ...desThemas.map((zeile) => zeile.folge)) + 1, freigegeben: auftrag.freigeben === true });
    },
    kundenmailVerwerfen: async ({ thema, tenantId, aboKennung, jetzt } = {}) => {
      for (const zeile of zeilen) {
        if (zeile.thema === thema && zeile.tenantId === tenantId && zeile.aboKennung === aboKennung && !zeile.versendet) zeile.entfallen ??= jetzt ?? true;
      }
    },
    kundenmailFreigeben: async (freigabe) => {
      const auftrag = zeilen.find(
        (zeile) => zeile.anlass === freigabe?.anlass && zeile.tenantId === freigabe?.tenantId && zeile.aboKennung === freigabe?.aboKennung && !zeile.freigegeben,
      );
      if (auftrag) Object.assign(auftrag, { freigegeben: true, planSlug: freigabe.planSlug ?? auftrag.planSlug, daten: freigabe.daten });
    },
  };
}

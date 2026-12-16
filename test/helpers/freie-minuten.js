const PERIODENBEGINN_2026_01_01_SEKUNDEN = 1_767_225_600;

export const KONTINGENT_JE_TARIF = Object.freeze({ starter: 30, business: 120 });

export function aboMitFreienMinuten() {
  return { planSlug: "starter", currentPeriodStart: PERIODENBEGINN_2026_01_01_SEKUNDEN, zustand: "aktiv" };
}

export const nutzungsereignisseNachgeladen = async () => true;

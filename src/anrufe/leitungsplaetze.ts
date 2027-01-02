import { type Leitungsanbieter, ANRUFSTART_WARTEFRIST_MAX_MS } from "../begriffe/eingang.ts";
import { MS_PER_SECOND } from "../utils/eingang.ts";

export const ANBIETER = Object.freeze({ TELNYX: "telnyx", ELEVENLABS: "elevenlabs" });

export const LEITUNGSPLATZ_ENTSCHEIDUNG = Object.freeze({
  FREI: "frei",
  ANBIETER_VOLL: "anbieter_voll",
  KUNDE_VOLL: "kunde_voll",
});

export type Entscheidung = (typeof LEITUNGSPLATZ_ENTSCHEIDUNG)[keyof typeof LEITUNGSPLATZ_ENTSCHEIDUNG];

export interface Platzzeile {
  anbieter: string;
  callId: string;
  tenantId: string;
  richtung: string;
}

export interface Platzwunsch {
  tenantId: string;
  weg: Leitungsanbieter;
  hoechstzahlKunde?: number | undefined;
}

export interface Grenzen {
  kapazitaet: Record<Leitungsanbieter, number>;
  reserve: Record<Leitungsanbieter, number>;
}

export interface Belegung {
  anbieter: Leitungsanbieter;
  belegt: number;
  kapazitaet: number;
}

export const RICHTUNG = Object.freeze({ AUSGEHEND: "ausgehend", EINGEHEND: "eingehend", WARTEND: "wartend" });

export const AUSGEHEND_JE_KUNDE = 2;
export const EINGEHEND_JE_KUNDE = 2;
export const WARTENDE_JE_KUNDE = 2;
export const WARTENDE_GESAMT = 10;
export const WARTE_ANBIETER = "warteschlange";
const WARTE_PUFFER_S = 30;
export const WARTE_ABLAUF_S = ANRUFSTART_WARTEFRIST_MAX_MS / MS_PER_SECOND + WARTE_PUFFER_S;

export async function ladeGrenzen(): Promise<Grenzen> {
  const { config } = await import("../config.ts");
  return {
    kapazitaet: { [ANBIETER.TELNYX]: config.store.telnyxPlaetze, [ANBIETER.ELEVENLABS]: config.store.elevenLabsPlaetze },
    reserve: { [ANBIETER.TELNYX]: config.store.telnyxPlaetzeReserve, [ANBIETER.ELEVENLABS]: config.store.elevenLabsPlaetzeReserve },
  };
}
export const BEDARF: Readonly<Record<Leitungsanbieter, readonly Leitungsanbieter[]>> = Object.freeze({
  [ANBIETER.TELNYX]: [ANBIETER.TELNYX],
  [ANBIETER.ELEVENLABS]: [ANBIETER.ELEVENLABS, ANBIETER.TELNYX],
});

const laufendeAnrufe = (aktuell: readonly Platzzeile[], { tenantId, richtung }: { tenantId: string; richtung: string }) =>
  new Set(aktuell.filter((zeile) => zeile.tenantId === tenantId && zeile.richtung === richtung).map((zeile) => zeile.callId)).size;

export function entscheideAus(aktuell: readonly Platzzeile[], { tenantId, weg, hoechstzahlKunde = Infinity }: Platzwunsch, { kapazitaet, reserve }: Grenzen): Entscheidung {
  if (laufendeAnrufe(aktuell, { tenantId, richtung: RICHTUNG.AUSGEHEND }) >= hoechstzahlKunde) return LEITUNGSPLATZ_ENTSCHEIDUNG.KUNDE_VOLL;
  const hatPlatz = (anbieter: Leitungsanbieter) => {
    const belegt = aktuell.filter((zeile) => zeile.anbieter === anbieter);
    const ausgehend = belegt.filter((zeile) => zeile.richtung === RICHTUNG.AUSGEHEND);
    return ausgehend.length + 1 <= kapazitaet[anbieter] - reserve[anbieter] && belegt.length + 1 <= kapazitaet[anbieter];
  };
  return BEDARF[weg].every(hatPlatz)
    ? LEITUNGSPLATZ_ENTSCHEIDUNG.FREI
    : LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL;
}

export function entscheideEingehendAus(aktuell: readonly Platzzeile[], { tenantId }: { tenantId: string }): Entscheidung {
  const laufend = laufendeAnrufe(aktuell, { tenantId, richtung: RICHTUNG.EINGEHEND });
  return laufend >= EINGEHEND_JE_KUNDE ? LEITUNGSPLATZ_ENTSCHEIDUNG.KUNDE_VOLL : LEITUNGSPLATZ_ENTSCHEIDUNG.FREI;
}

export function entscheideWartendeAus(aktuell: readonly Platzzeile[], { tenantId }: { tenantId: string }): Entscheidung {
  const wartende = new Map(
    aktuell.filter((zeile) => zeile.richtung === RICHTUNG.WARTEND).map((zeile) => [zeile.callId, zeile.tenantId]),
  );
  const vomKunden = [...wartende.values()].filter((kunde) => kunde === tenantId).length;
  if (vomKunden >= WARTENDE_JE_KUNDE) return LEITUNGSPLATZ_ENTSCHEIDUNG.KUNDE_VOLL;
  return wartende.size >= WARTENDE_GESAMT ? LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL : LEITUNGSPLATZ_ENTSCHEIDUNG.FREI;
}

export const belegungAus = (zeilen: readonly Platzzeile[], { kapazitaet }: Pick<Grenzen, "kapazitaet">): Belegung[] =>
  Object.values(ANBIETER).map((anbieter) => ({
    anbieter,
    belegt: zeilen.filter((zeile) => zeile.anbieter === anbieter).length,
    kapazitaet: kapazitaet[anbieter],
  }));

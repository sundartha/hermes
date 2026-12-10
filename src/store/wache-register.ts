import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";

export const WACHE_FELDER = [
  "id",
  "tenantId",
  "to",
  "from",
  "direction",
  "status",
  "startedAt",
  "answeredAt",
  "elNachlaufStartedAt",
  "maxDurationS",
  "costProfile",
  "provider",
  "twilioSid",
  "callControlId",
  "elCallControlId",
  "elevenlabsConversationId",
  "elFallbackAt",
  "bridgedAt",
] as const;

type Quelle = { id: string } & Record<string, unknown>;
export type WacheEintrag = Record<string, unknown> & { id: string; angelegtBestaetigt: boolean };

export interface WacheRegister {
  eintragen: (quelle: Quelle, angelegtBestaetigt: boolean) => void;
  bestaetigen: (id: string) => void;
  nachfuehren: (quelle: Quelle | null | undefined) => void;
  austragen: (id: string) => void;
  austragenWennBestaetigt: (id: string) => void;
  hat: (id: string) => boolean;
  kennungen: () => string[];
  leeren: () => void;
  bewachte: () => WacheEintrag[];
}

function auszug(quelle: Quelle): Record<string, unknown> {
  return Object.fromEntries(WACHE_FELDER.map((feld) => [feld, quelle[feld]]));
}

export function macheWacheRegister(): WacheRegister {
  const eintraege = new Map<string, WacheEintrag>();
  return {
    eintragen(quelle, angelegtBestaetigt) {
      eintraege.set(quelle.id, { ...auszug(quelle), id: quelle.id, angelegtBestaetigt });
    },
    bestaetigen(id) {
      const eintrag = eintraege.get(id);
      if (eintrag) eintrag.angelegtBestaetigt = true;
    },
    nachfuehren(quelle) {
      const eintrag = quelle ? eintraege.get(quelle.id) : undefined;
      if (quelle && eintrag) Object.assign(eintrag, auszug(quelle));
    },
    austragen(id) {
      eintraege.delete(id);
    },
    austragenWennBestaetigt(id) {
      if (eintraege.get(id)?.angelegtBestaetigt) eintraege.delete(id);
    },
    hat: (id) => eintraege.has(id),
    kennungen: () => [...eintraege.keys()],
    leeren() {
      eintraege.clear();
    },
    bewachte: () => [...eintraege.values()].filter((eintrag) => eintrag["status"] === ANRUF_AKTIV),
  };
}

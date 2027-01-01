import { ANRUF_AKTIV, type GespeicherterAnruf } from "../begriffe/eingang.ts";

export const WACHE_FELDER = [
  "id",
  "tenantId",
  "to",
  "from",
  "direction",
  "status",
  "startedAt",
  "answeredAt",
  "maxDurationS",
  "minutenfaktor",
  "costProfile",
  "provider",
  "twilioSid",
  "callControlId",
  "elCallControlId",
  "elevenlabsConversationId",
  "elFallbackAt",
  "bridgedAt",
] as const satisfies readonly (keyof GespeicherterAnruf)[];

type WacheFeld = (typeof WACHE_FELDER)[number];
type Quelle = Pick<GespeicherterAnruf, WacheFeld>;
type Auszug = Partial<Record<WacheFeld, unknown>>;
export type WacheEintrag = Auszug & Pick<GespeicherterAnruf, "id"> & { angelegtBestaetigt: boolean };

export interface WacheRegister {
  eintragen: (quelle: Quelle, angelegtBestaetigt: boolean) => void;
  bestaetigen: (id: string) => void;
  nachfuehren: (quelle: Quelle | null | undefined) => void;
  austragen: (id: string) => void;
  beenden: (id: string) => void;
  austragenWennBestaetigt: (id: string) => void;
  hat: (id: string) => boolean;
  mandantVon: (id: string) => string | undefined;
  abgehobenVon: (id: string) => string | null;
  abhebenMerken: (id: string, answeredAt: string) => void;
  kennungenVon: (tenantId: string) => string[];
  kennungen: () => string[];
  leeren: () => void;
  bewachte: () => WacheEintrag[];
}

function auszug(quelle: Quelle, felder: readonly WacheFeld[]): Auszug {
  return Object.fromEntries(felder.map((feld) => [feld, quelle[feld]]));
}

function mitBestehendemAbheben(neu: Auszug, alt: Auszug | undefined): Auszug {
  return neu.answeredAt || !alt?.answeredAt ? neu : { ...neu, answeredAt: alt.answeredAt };
}

export function macheWacheRegister(): WacheRegister {
  const eintraege = new Map<string, WacheEintrag>();
  const bewachte = () => [...eintraege.values()].filter((eintrag) => eintrag.status === ANRUF_AKTIV);
  return {
    eintragen(quelle, angelegtBestaetigt) {
      const neu = mitBestehendemAbheben(auszug(quelle, WACHE_FELDER), eintraege.get(quelle.id));
      eintraege.set(quelle.id, { ...neu, id: quelle.id, angelegtBestaetigt });
    },
    bestaetigen(id) {
      const eintrag = eintraege.get(id);
      if (eintrag) eintrag.angelegtBestaetigt = true;
    },
    nachfuehren(quelle) {
      const eintrag = quelle ? eintraege.get(quelle.id) : undefined;
      if (quelle && eintrag) Object.assign(eintrag, mitBestehendemAbheben(auszug(quelle, WACHE_FELDER), eintrag));
    },
    austragen(id) {
      eintraege.delete(id);
    },
    beenden(id) {
      eintraege.delete(id);
    },
    austragenWennBestaetigt(id) {
      if (eintraege.get(id)?.angelegtBestaetigt) eintraege.delete(id);
    },
    hat: (id) => eintraege.has(id),
    mandantVon: (id) => {
      const mandant = eintraege.get(id)?.tenantId;
      return typeof mandant === "string" ? mandant : undefined;
    },
    abgehobenVon: (id) => {
      const abgehoben = eintraege.get(id)?.answeredAt;
      return typeof abgehoben === "string" ? abgehoben : null;
    },
    abhebenMerken(id, answeredAt) {
      const eintrag = eintraege.get(id);
      if (eintrag && !eintrag.answeredAt) eintrag.answeredAt = answeredAt;
    },
    kennungenVon: (tenantId) => [...eintraege.values()].filter((eintrag) => eintrag.tenantId === tenantId).map((eintrag) => eintrag.id),
    kennungen: () => [...eintraege.keys()],
    leeren() {
      eintraege.clear();
    },
    bewachte,
  };
}

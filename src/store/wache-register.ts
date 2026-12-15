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

export const TARIF_FELDER = [
  "id",
  "tenantId",
  "to",
  "from",
  "direction",
  "status",
  "startedAt",
  "answeredAt",
  "elNachlaufStartedAt",
  "costProfile",
] as const;

type Quelle = { id: string } & Record<string, unknown>;
export type WacheEintrag = Record<string, unknown> & { id: string; angelegtBestaetigt: boolean };
type TarifEintrag = Record<string, unknown>;

interface TarifStand {
  aktive: TarifEintrag[];
  offen: number;
  zuletztGelesen: boolean;
}

export interface TarifLesen {
  gelungen: (gelesen: Quelle[]) => void;
  gescheitert: () => void;
}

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
  lesenBeginnt: (tenantId: string) => TarifLesen;
  laufende: (tenantId: string) => TarifEintrag[];
}

function auszug(quelle: Quelle, felder: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(felder.map((feld) => [feld, quelle[feld]]));
}

function mitBestehendemAbheben(neu: Record<string, unknown>, alt: Record<string, unknown> | undefined): Record<string, unknown> {
  return neu["answeredAt"] || !alt?.["answeredAt"] ? neu : { ...neu, answeredAt: alt["answeredAt"] };
}

export function macheWacheRegister(): WacheRegister {
  const eintraege = new Map<string, WacheEintrag>();
  const staende = new Map<string, TarifStand>();
  const bewachte = () => [...eintraege.values()].filter((eintrag) => eintrag["status"] === ANRUF_AKTIV);
  const tarifStand = (tenantId: string): TarifStand => {
    const stand = staende.get(tenantId) ?? { aktive: [], offen: 0, zuletztGelesen: false };
    staende.set(tenantId, stand);
    return stand;
  };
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
      for (const stand of staende.values()) stand.aktive = stand.aktive.filter((anruf) => anruf["id"] !== id);
    },
    austragenWennBestaetigt(id) {
      if (eintraege.get(id)?.angelegtBestaetigt) eintraege.delete(id);
    },
    hat: (id) => eintraege.has(id),
    mandantVon: (id) => {
      const mandant = eintraege.get(id)?.["tenantId"];
      return typeof mandant === "string" ? mandant : undefined;
    },
    abgehobenVon: (id) => {
      const abgehoben = eintraege.get(id)?.["answeredAt"];
      return typeof abgehoben === "string" ? abgehoben : null;
    },
    abhebenMerken(id, answeredAt) {
      const eintrag = eintraege.get(id);
      if (eintrag && !eintrag["answeredAt"]) eintrag["answeredAt"] = answeredAt;
    },
    kennungenVon: (tenantId) => [...eintraege.values()].filter((eintrag) => eintrag["tenantId"] === tenantId).map((eintrag) => eintrag.id),
    kennungen: () => [...eintraege.keys()],
    leeren() {
      eintraege.clear();
      staende.clear();
    },
    bewachte,
    lesenBeginnt(tenantId) {
      const stand = tarifStand(tenantId);
      stand.offen += 1;
      return {
        gelungen(gelesen) {
          stand.aktive = gelesen.map((anruf) => auszug(anruf, TARIF_FELDER));
          stand.offen -= 1;
          stand.zuletztGelesen = true;
        },
        gescheitert() {
          stand.offen -= 1;
          stand.zuletztGelesen = false;
        },
      };
    },
    laufende(tenantId) {
      const hier = bewachte().filter((eintrag) => eintrag["tenantId"] === tenantId);
      const stand = tarifStand(tenantId);
      const gemerkt = stand.offen === 0 && stand.zuletztGelesen ? [] : stand.aktive.filter((anruf) => !eintraege.has(String(anruf["id"])));
      return [...hier, ...gemerkt];
    },
  };
}

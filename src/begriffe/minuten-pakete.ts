export const MINUTENPAKETE = Object.freeze([
  Object.freeze({ slug: "small", minutes: 10, amountCents: 599, currency: "eur", featured: false }),
  Object.freeze({ slug: "medium", minutes: 30, amountCents: 1299, currency: "eur", featured: true }),
  Object.freeze({ slug: "large", minutes: 60, amountCents: 2299, currency: "eur", featured: false }),
] as const);

export const MINUTENPAKET_SLUGS = ["small", "medium", "large"] as const;

export type Minutenpaket = (typeof MINUTENPAKETE)[number];

export interface BestelltesPaket {
  rechnung: string;
  auftrag: string;
  paket: string;
  minuten: number;
  preisCents: number;
  sprache: "de" | "en";
  bestelltAt: Date;
  bezahltAt: Date | null;
  storniertAt: Date | null;
}

export type NeuesPaket = Omit<BestelltesPaket, "bezahltAt" | "storniertAt"> & { zustimmungWortlaut: string };

export interface Zeitraumwechsel {
  altAbIso: string;
  neuAbIso: string;
  kontingent: number;
  verbraucht: number;
}

export interface MinutenpaketSpeicher {
  minutenpaketAnlegen: (tenantId: string, paket: NeuesPaket) => Promise<void>;
  minutenpaketZumAuftrag: (tenantId: string, auftrag: string) => Promise<BestelltesPaket | null>;
  offeneMinutenpakete: (tenantId: string) => Promise<BestelltesPaket[]>;
  kundenMitOffenemMinutenpaket: () => Promise<string[]>;
  minutenpaketGutschreiben: (tenantId: string, rechnung: string, jetzt: Date) => Promise<boolean>;
  minutenpaketStornieren: (tenantId: string, rechnung: string, jetzt: Date) => Promise<void>;
  zusatzminuten: (tenantId: string, abIso: string) => Promise<number>;
  paketrestMitnehmen: (tenantId: string, wechsel: Zeitraumwechsel) => Promise<void>;
}

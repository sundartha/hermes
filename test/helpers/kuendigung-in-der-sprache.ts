import type { TestContext } from "node:test";
import type { makePgTestStore } from "../pg-helpers.js";
import * as ablauf from "./kuendigung-in-der-sprache-ablauf.js";

type Speicher = Awaited<ReturnType<typeof makePgTestStore>>["store"];

export interface Mail {
  subject: string;
  text: string;
}

export interface Brevo {
  mails: Mail[];
  faelltAus: () => void;
  istZurueck: () => void;
}

export interface AboFelder {
  metadata?: Record<string, unknown> | null;
}

export interface Instanz {
  store: Speicher;
  nachversand: () => Promise<void>;
}

export interface SpracheUmgebung extends Instanz {
  brevo: Brevo;
  kuendigen: (aboFelder: AboFelder) => Promise<{ status: number }>;
  abschliessen: (koerper: Record<string, unknown>) => Promise<Record<string, string>>;
  neustart: () => Promise<Instanz>;
  spracheInDatenbank: () => Promise<string | null | undefined>;
}

export const TENANT: string = ablauf.TENANT;
export const PLAN_SLUG: string = ablauf.PLAN_SLUG;
export const NEUES_PERIODENENDE: number = ablauf.NEUES_PERIODENENDE;
export const HTTP_OK: number = ablauf.HTTP_OK;

export const mitHermes: (t: TestContext, lauf: (h: SpracheUmgebung) => Promise<void>) => Promise<void> = ablauf.mitHermes;

import type { TestContext } from "node:test";
import type { makePgTestStore } from "../pg-helpers.js";
import type { stripeAbo } from "./abo-abgleich-mit-liste.js";
import * as ablauf from "./kuendigung-ueber-stripe-meldung-ablauf.js";

type PgTest = Awaited<ReturnType<typeof makePgTestStore>>;
type Metadaten = Record<string, unknown>;

export type StripeAbo = ReturnType<typeof stripeAbo> & { customer: string; metadata: Metadaten };

export interface Mail {
  to: string[];
  subject: string;
  text: string;
}

export interface Schreibzugriff {
  pfad: string;
  koerper: string;
}

export interface Anbieter {
  abos: StripeAbo[];
  mails: Mail[];
  stripeSchreibzugriffe: Schreibzugriff[];
  brevoErreichbar: boolean;
}

export interface StripeEreignis {
  id: string;
  type: string;
  created: number;
  data: { object: StripeAbo };
}

export interface HttpAntwort {
  status: number;
  body: string;
}

export interface HermesUmgebung extends PgTest {
  anbieter: Anbieter;
  cookie: string;
  basis: string;
  sende: (ereignis: StripeEreignis) => Promise<{ status: number }>;
  setzeAbos: (liste: StripeAbo[]) => void;
  brevoFaelltAus: () => void;
  brevoIstZurueck: () => void;
  post: (pfad: string, body: unknown) => Promise<HttpAntwort>;
  kundenmailVersuch: () => Promise<void>;
  kundenmailLauf: () => Promise<void>;
}

export interface HermesAufbau {
  abos: StripeAbo[];
  kopie?: Record<string, unknown>;
  ohneMailer?: boolean;
}

export const KUENDIGUNG: Readonly<{
  sub: string;
  tenant: string;
  mail: string;
  stripeKunde: string;
  abo: string;
  publicUrl: string;
  periodenende: number;
  textfassungDeutsch: string;
  textfassungEnglisch: string;
  textfassungOhneSprache: string;
}> = ablauf.KUENDIGUNG;

export const BETREFF: Readonly<{ deutsch: string; englisch: string }> = ablauf.BETREFF;

export const gekuendigtesAbo: (optionen?: { metadata?: Metadaten; kuendigungZumEnde?: boolean }) => StripeAbo =
  ablauf.gekuendigtesAbo;

export const aboGeaendert: (abo: StripeAbo) => StripeEreignis = ablauf.aboGeaendert;

export const mitHermes: (
  t: TestContext,
  aufbau: HermesAufbau,
  lauf: (h: HermesUmgebung) => Promise<void>,
) => Promise<void> = ablauf.mitHermes;

export const wirkungsdatum: (locale: string) => string = ablauf.wirkungsdatum;

export const pruefeDeutscheMail: (mail: Mail | undefined) => void = ablauf.pruefeDeutscheMail;

export const pruefeEnglischeMail: (mail: Mail | undefined) => void = ablauf.pruefeEnglischeMail;

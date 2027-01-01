import type { Ortszeit, Standort } from "./sprache-zeit.ts";

export const BOOTSTRAP_TENANT_ID = "owner";

export const TENANT_STATUS = Object.freeze({
  ACTIVE: "active",
  SUSPENDED: "suspended",
  CLOSED: "closed",
});

const TENANT_ID_PREFIX = "t_";
export const tenantIdForSubject = (sub: string): string => `${TENANT_ID_PREFIX}${sub}`;

export const KYC_LEVEL = Object.freeze({
  NONE: "none",
  OTP: "otp",
  CARD: "card",
  ID_VERIFIED: "id_verified",
});
export const KYC_ORDER = Object.freeze([
  KYC_LEVEL.NONE,
  KYC_LEVEL.OTP,
  KYC_LEVEL.CARD,
  KYC_LEVEL.ID_VERIFIED,
]);

export type KycStufe = (typeof KYC_ORDER)[number];

export const KYC_OUTBOUND_MIN = KYC_LEVEL.CARD;

export interface GespeicherterKunde extends Standort {
  id: string;
  status: string;
  ownerName: string | null;
  firstName: string | null;
  privateNumber: string | null;
  idpSubject: string | null;
  kycLevel: KycStufe | null;
  suspendedAt: string | null;
  stripeCustomerId: string | null;
  stripePaymentMethodId: string | null;
  stripePaymentMethodType: string | null;
  stripeSubscriptionId: string | null;
  stripePlanSlug: string | null;
  stripePreisKennung: string | null;
  stripeCurrentPeriodEnd: number | null;
  stripeCurrentPeriodStart: number | null;
  stripeCancelAtPeriodEnd: boolean | null;
  stripeAboZustand: string | null;
  stripeEndetAm: number | null;
  numberReleasePending: boolean | null;
}

export type Mandant = Pick<GespeicherterKunde, "id" | "status"> & Partial<GespeicherterKunde>;

export function ownerIdentity(firstName: unknown, lastName: unknown): Pick<GespeicherterKunde, "firstName" | "ownerName"> {
  const vorname = typeof firstName === "string" ? firstName.trim() : "";
  const nachname = typeof lastName === "string" ? lastName.trim() : "";
  return { firstName: vorname || null, ownerName: [vorname, nachname].filter(Boolean).join(" ") || null };
}

export const SUBSCRIPTION_PATCH_FIELDS = Object.freeze({
  subscriptionId: "stripeSubscriptionId",
  planSlug: "stripePlanSlug",
  preisKennung: "stripePreisKennung",
  currentPeriodEnd: "stripeCurrentPeriodEnd",
  currentPeriodStart: "stripeCurrentPeriodStart",
  cancelAtPeriodEnd: "stripeCancelAtPeriodEnd",
  zustand: "stripeAboZustand",
  endetAm: "stripeEndetAm",
} as const satisfies Record<string, keyof GespeicherterKunde>);

type Abozuordnung = typeof SUBSCRIPTION_PATCH_FIELDS;
export type Abofeld = keyof Abozuordnung;
type GespeichertesAbo = { -readonly [F in Abofeld]: GespeicherterKunde[Abozuordnung[F]] };

export interface KundenAbo extends Omit<GespeichertesAbo, "cancelAtPeriodEnd"> {
  cancelAtPeriodEnd: NonNullable<GespeichertesAbo["cancelAtPeriodEnd"]>;
}

export interface KundenStripe {
  customerId: GespeicherterKunde["stripeCustomerId"];
  paymentMethodId: GespeicherterKunde["stripePaymentMethodId"];
  paymentMethodType: GespeicherterKunde["stripePaymentMethodType"];
}

export interface AboLesung {
  abo: KundenAbo;
  stripe: KundenStripe;
  felder: Partial<GespeicherterKunde>;
}

export interface Freigabevermerk {
  numberReleasePending: NonNullable<GespeicherterKunde["numberReleasePending"]>;
}

export interface KontoLoeschKandidat extends Pick<GespeicherterKunde, "id"> {
  suspendedAt: NonNullable<GespeicherterKunde["suspendedAt"]>;
}

export interface KontoLoeschStand
  extends Pick<KontoLoeschKandidat, "suspendedAt">,
    Pick<GespeicherterKunde, "stripeCustomerId" | "stripeSubscriptionId"> {
  workosKennungen: string[];
}

export interface Kundeneinstellungen {
  agentName: string;
  greeting: string;
  allowCalendar: boolean;
  allowBooking: boolean;
  allowSummaries: boolean;
  smsSummaryOptIn: boolean;
  allowPersonalData: boolean;
  allowBankData: boolean;
  allowResearch: boolean;
  allowCallMemory: boolean;
  agentStyle: string | null;
}

export interface Kundenkontext extends Partial<Ortszeit> {
  tenantId: GespeicherterKunde["id"];
  ownerName: NonNullable<GespeicherterKunde["ownerName"]>;
  firstName: NonNullable<GespeicherterKunde["firstName"]>;
  settings: Kundeneinstellungen;
}

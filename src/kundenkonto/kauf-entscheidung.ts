import { z } from "zod";
import { isKnownPlanSlug, KAUF_OHNE_KONTO_MERKMAL, KUNDENZUSTAND } from "../begriffe/eingang.ts";
import type { Kundenzustand } from "../billing/eingang.ts";
import { HTTP_BAD_REQUEST, HTTP_CONFLICT, normalizeEmail } from "../utils/eingang.ts";
import { CHECKOUT_RETURN } from "./portal-paths.ts";

const PLAN_TEXT = z.string().refine(isKnownPlanSlug);
export const BEKANNTER_PLAN = PLAN_TEXT.nullable().catch(null);

const CHECKOUT_FELDER = z.object({ plan: BEKANNTER_PLAN, sprache: z.unknown() });
export const CHECKOUT_KOERPER = CHECKOUT_FELDER.catch({ plan: null });

const GEGEBENE_ZUSTIMMUNG = z.object({ fassung: z.string() });
const BEREIT_FELDER = z.object({
  kasse: z.unknown(),
  email: z.unknown(),
  sprache: z.unknown(),
  zustimmung: GEGEBENE_ZUSTIMMUNG.nullable().catch(null),
});
export const BEREIT_KOERPER = BEREIT_FELDER.catch({ zustimmung: null });

const EMAIL_ADRESSE = z.string().email();
export const KAEUFER_EMAIL = z.string().transform(normalizeEmail).pipe(EMAIL_ADRESSE);

interface Zustimmung {
  text: string;
  fassung: string;
}

interface Hindernis {
  status: number;
  koerper: { error: string; zustimmung?: Zustimmung };
}

export function zustimmungHindernis(zustimmung: { fassung: string } | null, aktuell: Zustimmung): Hindernis | null {
  if (!zustimmung) return { status: HTTP_BAD_REQUEST, koerper: { error: "consent_required" } };
  if (zustimmung.fassung === aktuell.fassung) return null;
  return { status: HTTP_CONFLICT, koerper: { error: "consent_outdated", zustimmung: aktuell } };
}

const ZUSTIMMUNG_VORSILBE = "zustimmung_";

export const zustimmungsEintrag = (text: string, zeitpunkt: Date): Record<string, string> => ({
  [`${ZUSTIMMUNG_VORSILBE}${zeitpunkt.toISOString()}`]: text,
});

export const hatZustimmung = (metadata: Readonly<Record<string, string>>): boolean =>
  Object.keys(metadata).some((name) => name.startsWith(ZUSTIMMUNG_VORSILBE));

interface Kasse {
  sessionId: string;
  status: string | null;
  customerId: string | null;
  metadata: Record<string, string>;
}

export const istKaufOhneKonto = (kasse: Pick<Kasse, "metadata">): boolean => kasse.metadata[KAUF_OHNE_KONTO_MERKMAL] === "1";

export const istBezahltOhneKonto = (kasse: Pick<Kasse, "status" | "metadata">): boolean => kasse.status === "complete" && istKaufOhneKonto(kasse);

export const istEigenerKauf = (kasse: Pick<Kasse, "status" | "customerId"> | null, stripeKunde: string | null): boolean =>
  stripeKunde !== null && kasse?.status === "complete" && kasse.customerId === stripeKunde;

export function kassenLage(kasse: Omit<Kasse, "customerId"> | null, { tenant, gezeigt }: { tenant: string | undefined; gezeigt: unknown }): "nutzbar" | "abgelaufen" {
  if (!kasse || kasse.status === "expired") return "abgelaufen";
  if (istKaufOhneKonto(kasse) === Boolean(tenant)) return "abgelaufen";
  if (kasse.status === "open" && kasse.sessionId !== gezeigt) return "abgelaufen";
  return "nutzbar";
}

type AboErgebnis = Kundenzustand["ergebnis"];

const ZIEL_JE_ERGEBNIS: Readonly<Record<AboErgebnis, string | null>> = Object.freeze({
  [KUNDENZUSTAND.AKTIV]: CHECKOUT_RETURN.SUB_OK,
  [KUNDENZUSTAND.ZAHLUNG_OFFEN]: CHECKOUT_RETURN.SUB_PENDING,
  zwei_laufende: CHECKOUT_RETURN.SUB_PENDING,
  [KUNDENZUSTAND.BEENDET]: CHECKOUT_RETURN.SUB_FAILED,
  weiss_nicht: null,
});

export function zielNachAbgleich({ ergebnis, stripeFehler }: { ergebnis: AboErgebnis | null; stripeFehler: boolean }): string | null {
  if (stripeFehler) return CHECKOUT_RETURN.SUB_PENDING;
  return ergebnis && ZIEL_JE_ERGEBNIS[ergebnis];
}

export const zielOhneErkanntesAbo = (kaufAbgeschlossen: boolean): string =>
  kaufAbgeschlossen ? CHECKOUT_RETURN.SUB_PENDING : CHECKOUT_RETURN.SUB_FAILED;

type AboNachKauf = "bezahlt" | "beendet" | "unklar";

const ABO_JE_ERGEBNIS: Readonly<Record<AboErgebnis, AboNachKauf>> = Object.freeze({
  [KUNDENZUSTAND.AKTIV]: "bezahlt",
  [KUNDENZUSTAND.ZAHLUNG_OFFEN]: "bezahlt",
  [KUNDENZUSTAND.BEENDET]: "beendet",
  zwei_laufende: "unklar",
  weiss_nicht: "unklar",
});

export const aboNachKauf = (ergebnis: AboErgebnis): AboNachKauf => ABO_JE_ERGEBNIS[ergebnis];

interface NamensAngaben {
  individual_name?: string | null | undefined;
  name?: string | null | undefined;
}

export interface KaeuferName {
  firstName: string | undefined;
  lastName: string | undefined;
}

export function nameAus({ individual_name: angegeben, name }: NamensAngaben): KaeuferName {
  const [vorname, ...nachname] = (angegeben ?? name ?? "").split(/\s/).filter(Boolean);
  return { firstName: vorname, lastName: nachname.length > 0 ? nachname.join(" ") : undefined };
}

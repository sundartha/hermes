import { z } from "zod";
import { isKnownPlanSlug, KAUF_OHNE_KONTO_MERKMAL } from "../begriffe/eingang.ts";
import { HTTP_BAD_REQUEST, HTTP_CONFLICT, normalizeEmail } from "../utils/eingang.ts";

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

interface Kasse {
  sessionId: string;
  status: string | null;
  metadata: Record<string, string>;
}

export const istKaufOhneKonto = (kasse: Pick<Kasse, "metadata">): boolean => kasse.metadata[KAUF_OHNE_KONTO_MERKMAL] === "1";

export function kassenLage(kasse: Kasse | null, { tenant, gezeigt }: { tenant: string | undefined; gezeigt: unknown }): "nutzbar" | "abgelaufen" {
  if (!kasse || kasse.status === "expired") return "abgelaufen";
  if (istKaufOhneKonto(kasse) === Boolean(tenant)) return "abgelaufen";
  if (kasse.status === "open" && kasse.sessionId !== gezeigt) return "abgelaufen";
  return "nutzbar";
}

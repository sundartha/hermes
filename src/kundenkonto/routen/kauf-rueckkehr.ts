import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { KUNDENZUSTAND, type KundenStripe } from "../../begriffe/eingang.ts";
import { aboAbgleichen, profileAuditDetail, provisionAuditDetail, type stripeBilling } from "../../billing/eingang.ts";
import { fehlerText, pruefeAbfrage } from "../../utils/eingang.ts";
import { BEKANNTER_PLAN, istEigenerKauf, istKaufOhneKonto, zielNachAbgleich, zielOhneErkanntesAbo } from "../kauf-entscheidung.ts";
import type { KaufErgebnis } from "../kauf-konto.ts";
import type { Kontenablage } from "../konten-ablage.ts";
import { CHECKOUT_RETURN, rueckkehrZiel } from "../portal-paths.ts";
import { KAUF_COOKIE, readSignedCookie, setzeSitzungsCookie } from "../sitzungs-cookie.ts";
import { LOGIN_ROUTE, resolveWebSession } from "../web-auth.ts";
import { asyncBilling } from "./billing-fehler.ts";
import { leseKaufSitzung, type KassenDienste } from "./kasse.ts";

type Sitzungspruefung = Parameters<typeof resolveWebSession>[0];
type Websitzung = Awaited<ReturnType<typeof resolveWebSession>>;

interface RueckkehrDienste extends Pick<KassenDienste, "audit" | "abgleichDienste"> {
  store: {
    aboGelesen: (tenant: string) => Promise<{ stripe: Pick<KundenStripe, "customerId"> }>;
    stripeAbgleich: { uhr: () => Promise<string> };
  };
  billing: Pick<typeof stripeBilling, "retrieveCheckoutSession">;
  config: { auth: { sessionSecret: string; sessionTtlSeconds: number } };
  sessions: Sitzungspruefung["sessions"];
  accounts: Sitzungspruefung["accounts"] & Pick<Kontenablage, "sitzungAusKauf">;
  mandantFuerStripeKunde: (kunde: string) => Promise<KaufErgebnis>;
}

interface Abhaengigkeiten extends RueckkehrDienste {
  webAuthPendingMw: RequestHandler;
}

interface Einloesung {
  ziel: string;
  sitzung?: { id: string };
}

const RUECKKEHR_ABFRAGE = z.object({ session_id: z.string().min(1), plan: BEKANNTER_PLAN });
const ANGEMELDET = z.object({ tenant: z.object({ tenantId: z.string() }) });

const bekommtSitzung = (ergebnis: string | null): boolean => ergebnis === KUNDENZUSTAND.AKTIV || ergebnis === KUNDENZUSTAND.ZAHLUNG_OFFEN;

async function eigenerKaufAbgeschlossen({ store, billing }: RueckkehrDienste, tenant: string, sessionId: string): Promise<boolean> {
  const { customerId } = (await store.aboGelesen(tenant)).stripe;
  if (!customerId) return false;
  return istEigenerKauf(await leseKaufSitzung(billing, sessionId), customerId);
}

async function beendeRueckkehr(dienste: RueckkehrDienste, req: Request, res: Response): Promise<void> {
  const { audit, abgleichDienste } = dienste;
  const tenant = ANGEMELDET.parse(req).tenant.tenantId;
  const abfrage = pruefeAbfrage(res, { schema: RUECKKEHR_ABFRAGE, meldung: "session_id_required" }, req.query);
  if (!abfrage) return;

  const abgleich = await aboAbgleichen({ tenant, deps: abgleichDienste(req) });
  const { ergebnis, aktivierung } = abgleich;
  const ausgang =
    ergebnis === KUNDENZUSTAND.AKTIV
      ? `ok ${profileAuditDetail(aktivierung?.profile)} ${provisionAuditDetail(aktivierung?.provisioned)}`
      : (ergebnis ?? "stripe_error");
  audit("self_service_subscribe", req, `tenant=${tenant} plan=${String(abfrage.plan)} outcome=${ausgang}`);
  const ziel = zielNachAbgleich(abgleich) ?? zielOhneErkanntesAbo(await eigenerKaufAbgeschlossen(dienste, tenant, abfrage.session_id));
  res.redirect(rueckkehrZiel(ziel, abfrage.plan));
}

async function kaufEinloesen(
  dienste: RueckkehrDienste,
  req: Request,
  { customerId, angemeldet }: { customerId: string; angemeldet: Websitzung },
): Promise<Einloesung> {
  const { store, mandantFuerStripeKunde, abgleichDienste, accounts, config, audit } = dienste;
  const seit = await store.stripeAbgleich.uhr();
  const mandant = await mandantFuerStripeKunde(customerId);
  if (!mandant) return { ziel: CHECKOUT_RETURN.SUB_FAILED };
  if (mandant.vergeben) return { ziel: CHECKOUT_RETURN.SUB_ACCOUNT_EXISTS };
  const tenant = mandant.id;
  const abgleich = await aboAbgleichen({ tenant, seit, gelesen: mandant.gelesen, deps: abgleichDienste(req) });
  const { ergebnis } = abgleich;
  audit("self_service_subscribe", req, `tenant=${tenant} kauf=ohne_anmeldung outcome=${ergebnis ?? "stripe_error"}`);
  const ziel = zielNachAbgleich(abgleich) ?? zielOhneErkanntesAbo(true);
  if (!bekommtSitzung(ergebnis)) return { ziel };
  if (angemeldet?.acct.tenantId === tenant) return { ziel };
  const sitzung = await accounts.sitzungAusKauf({ tenantId: tenant, ttlSeconds: config.auth.sessionTtlSeconds });
  return sitzung ? { ziel, sitzung } : { ziel: LOGIN_ROUTE };
}

async function kaufRueckkehr(dienste: RueckkehrDienste, { req, res, next }: { req: Request; res: Response; next: NextFunction }): Promise<void> {
  const { billing, config, sessions, accounts } = dienste;
  const { sessionSecret: secret, sessionTtlSeconds: ttlSeconds } = config.auth;
  const sessionId = readSignedCookie(req, KAUF_COOKIE, secret);
  const abfrage = RUECKKEHR_ABFRAGE.safeParse(req.query).data;
  if (!sessionId || abfrage?.session_id !== sessionId) {
    next();
    return;
  }
  const leiteWeiter = (ziel: string): void => {
    res.redirect(ziel === LOGIN_ROUTE ? ziel : rueckkehrZiel(ziel, abfrage.plan));
  };
  try {
    const angemeldet = await resolveWebSession({ secret, sessions, accounts }, req);
    const kasse = await leseKaufSitzung(billing, sessionId);
    if (!kasse || !istKaufOhneKonto(kasse)) {
      next();
      return;
    }
    if (kasse.status !== "complete" || !kasse.customerId) {
      leiteWeiter(CHECKOUT_RETURN.SUB_FAILED);
      return;
    }
    const { ziel, sitzung } = await kaufEinloesen(dienste, req, { customerId: kasse.customerId, angemeldet });
    if (sitzung) setzeSitzungsCookie(res, { id: sitzung.id, secret, ttlSeconds });
    leiteWeiter(ziel);
  } catch (fehler) {
    console.error("[self-service] Rueckkehr nach Kauf ohne Anmeldung:", fehlerText(fehler));
    leiteWeiter(CHECKOUT_RETURN.SUB_PENDING);
  }
}

export function makeKaufRueckkehrRoute({ webAuthPendingMw, ...dienste }: Abhaengigkeiten): Router {
  const router = Router();
  router.get(
    "/api/self-service/billing/return",
    (req, res, next) => {
      kaufRueckkehr(dienste, { req, res, next }).catch(next);
    },
    webAuthPendingMw,
    asyncBilling(
      (req, res) => beendeRueckkehr(dienste, req, res),
      (res, req) => {
        res.redirect(rueckkehrZiel(CHECKOUT_RETURN.SUB_PENDING, RUECKKEHR_ABFRAGE.safeParse(req.query).data?.plan));
      },
    ),
  );
  return router;
}

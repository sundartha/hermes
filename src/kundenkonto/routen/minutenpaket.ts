import { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { MINUTENPAKET_SLUGS, type KundenStripe } from "../../begriffe/eingang.ts";
import { minutenpaketKaufen, seitenSprache, ZAHLUNG_GESCHEITERT, type PaketDienste } from "../../billing/eingang.ts";
import { widerrufZustimmung } from "../../i18n/eingang.ts";
import { HTTP_CONFLICT, HTTP_PAYMENT_REQUIRED, antworteFehler, pruefeKoerper } from "../../utils/eingang.ts";
import { zustimmungHindernis } from "../kauf-entscheidung.ts";
import { asyncBilling, billingUnavailable } from "./billing-fehler.ts";

export const MINUTENPAKET_PATH = "/api/self-service/billing/minute-packs";

const ANGEMELDET = z.object({ tenant: z.object({ tenantId: z.string() }) });
const BESTELLUNG = z.object({
  paket: z.enum(MINUTENPAKET_SLUGS),
  auftrag: z.string().uuid(),
  sprache: z.string().catch(""),
  zustimmung: z.object({ fassung: z.string() }).nullable().catch(null),
});

interface Abhaengigkeiten {
  webAuthMw: RequestHandler;
  dienste: PaketDienste & { store: { aboGelesen: (tenant: string) => Promise<{ stripe: Pick<KundenStripe, "customerId"> }> } };
  audit: (aktion: string, req: Request, angaben: string) => unknown;
}

async function bestelle({ dienste, audit }: Abhaengigkeiten, req: Request, res: Response): Promise<void> {
  const eingabe = pruefeKoerper(res, { schema: BESTELLUNG }, req.body);
  if (!eingabe) return;
  const { paket, auftrag, sprache, zustimmung } = eingabe;
  const kaufsprache = seitenSprache(sprache);
  const aktuell = widerrufZustimmung(kaufsprache);
  const hindernis = zustimmungHindernis(zustimmung, aktuell);
  if (hindernis) {
    res.status(hindernis.status).json(hindernis.koerper);
    return;
  }
  const tenant = ANGEMELDET.parse(req).tenant.tenantId;
  const { customerId } = (await dienste.store.aboGelesen(tenant)).stripe;
  const melde = (ausgang: string) => void audit("self_service_minute_pack", req, `tenant=${tenant} pack=${paket} outcome=${ausgang}`);
  const ergebnis = await minutenpaketKaufen({ paket, auftrag, sprache: kaufsprache, zustimmungWortlaut: aktuell.text }, { tenant, customerId, dienste, melde });
  if (ergebnis.ok) res.json(ergebnis.wert);
  else antworteFehler(res, ergebnis.fehler === ZAHLUNG_GESCHEITERT ? HTTP_PAYMENT_REQUIRED : HTTP_CONFLICT, ergebnis.fehler);
}

export function makeMinutenpaketRoute(abhaengigkeiten: Abhaengigkeiten): Router {
  const router = Router();
  router.post(
    MINUTENPAKET_PATH,
    abhaengigkeiten.webAuthMw,
    asyncBilling((req, res) => bestelle(abhaengigkeiten, req, res), billingUnavailable),
  );
  return router;
}

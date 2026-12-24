import { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { aboStandFuer, type AboLeser } from "../../billing/eingang.ts";
import { HTTP_CONFLICT, antworteFehler } from "../../utils/http.ts";
import { asyncBilling, billingUnavailable } from "./billing-fehler.ts";

export const ABO_STAND_PATH = "/api/self-service/billing/subscription";

interface Abhaengigkeiten {
  webAuthPendingMw: RequestHandler;
  konto: { tenantStripe: (tenant: string) => Promise<{ customerId?: string | null | undefined }> };
  billing: AboLeser;
  config: Parameters<typeof aboStandFuer>[0]["config"];
}

const ANGEMELDET = z.object({ tenant: z.object({ tenantId: z.string() }) });

async function zeigeAboStand({ konto, billing, config }: Abhaengigkeiten, req: Request, res: Response): Promise<void> {
  const { customerId } = await konto.tenantStripe(ANGEMELDET.parse(req).tenant.tenantId);
  const stand = await aboStandFuer({ billing, config, customerId });
  if (!stand.ok) {
    antworteFehler(res, HTTP_CONFLICT, stand.fehler);
    return;
  }
  res.json(stand.wert);
}

export function makeAboVerwaltenRoutes(abhaengigkeiten: Abhaengigkeiten): Router {
  const router = Router();

  router.get(
    ABO_STAND_PATH,
    abhaengigkeiten.webAuthPendingMw,
    asyncBilling((req, res) => zeigeAboStand(abhaengigkeiten, req, res), billingUnavailable),
  );

  return router;
}

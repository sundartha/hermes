import { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import {
  aboAuftragAusfuehren,
  aboStandFuer,
  proVorschauFuer,
  type AbgleichAbhaengigkeiten,
  type AboAuftrag,
  type AboSchreiber,
} from "../../billing/eingang.ts";
import { HTTP_CONFLICT, antworteFehler } from "../../utils/http.ts";
import { asyncBilling, billingUnavailable } from "./billing-fehler.ts";

export const ABO_STAND_PATH = "/api/self-service/billing/subscription";

interface Abhaengigkeiten {
  webAuthPendingMw: RequestHandler;
  konto: { tenantStripe: (tenant: string) => Promise<{ customerId?: string | null | undefined }> };
  billing: AboSchreiber;
  config: Parameters<typeof aboStandFuer>[0]["config"];
  abgleichDienste: (req: Request) => AbgleichAbhaengigkeiten["deps"] & { billing: AboSchreiber };
}

const AUFTRAEGE: readonly AboAuftrag[] = ["cancel", "resume"];

const ANGEMELDET = z.object({ tenant: z.object({ tenantId: z.string() }) });

async function stripeKunde({ konto }: Abhaengigkeiten, req: Request) {
  const tenant = ANGEMELDET.parse(req).tenant.tenantId;
  const { customerId } = await konto.tenantStripe(tenant);
  return { tenant, customerId };
}

function antworte(res: Response, ergebnis: Awaited<ReturnType<typeof aboStandFuer | typeof proVorschauFuer | typeof aboAuftragAusfuehren>>): void {
  if (!ergebnis.ok) {
    antworteFehler(res, HTTP_CONFLICT, ergebnis.fehler);
    return;
  }
  res.json(ergebnis.wert);
}

async function zeigeAboStand(abhaengigkeiten: Abhaengigkeiten, req: Request, res: Response): Promise<void> {
  const { billing, config } = abhaengigkeiten;
  const { customerId } = await stripeKunde(abhaengigkeiten, req);
  antworte(res, await aboStandFuer({ billing, config, customerId }));
}

async function zeigeProVorschau(abhaengigkeiten: Abhaengigkeiten, req: Request, res: Response): Promise<void> {
  const { billing, config } = abhaengigkeiten;
  const { customerId } = await stripeKunde(abhaengigkeiten, req);
  antworte(res, await proVorschauFuer({ billing, config, customerId }));
}

export function makeAboVerwaltenRoutes(abhaengigkeiten: Abhaengigkeiten): Router {
  const router = Router();

  router.get(
    ABO_STAND_PATH,
    abhaengigkeiten.webAuthPendingMw,
    asyncBilling((req, res) => zeigeAboStand(abhaengigkeiten, req, res), billingUnavailable),
  );

  router.get(
    `${ABO_STAND_PATH}/upgrade-preview`,
    abhaengigkeiten.webAuthPendingMw,
    asyncBilling((req, res) => zeigeProVorschau(abhaengigkeiten, req, res), billingUnavailable),
  );

  for (const auftrag of AUFTRAEGE) {
    router.post(
      `${ABO_STAND_PATH}/${auftrag}`,
      abhaengigkeiten.webAuthPendingMw,
      asyncBilling(async (req, res) => {
        const kunde = await stripeKunde(abhaengigkeiten, req);
        antworte(res, await aboAuftragAusfuehren(auftrag, { ...kunde, dienste: abhaengigkeiten.abgleichDienste(req) }));
      }, billingUnavailable),
    );
  }

  return router;
}

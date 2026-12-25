import { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import {
  aboAuftragAusfuehren,
  aboStandFuer,
  proVorschauFuer,
  ZAHLUNG_GESCHEITERT,
  type AbgleichAbhaengigkeiten,
  type AboAuftrag,
  type AboSchreiber,
} from "../../billing/eingang.ts";
import { pruefeKoerper } from "../../utils/eingabe-pruefen.ts";
import { HTTP_CONFLICT, HTTP_PAYMENT_REQUIRED, antworteFehler } from "../../utils/http.ts";
import { asyncBilling, billingUnavailable } from "./billing-fehler.ts";

export const ABO_STAND_PATH = "/api/self-service/billing/subscription";

interface Abhaengigkeiten {
  webAuthPendingMw: RequestHandler;
  konto: { tenantStripe: (tenant: string) => Promise<{ customerId?: string | null | undefined }> };
  billing: AboSchreiber;
  config: Parameters<typeof aboStandFuer>[0]["config"];
  abgleichDienste: (req: Request) => AbgleichAbhaengigkeiten["deps"] & { billing: AboSchreiber };
}

const OHNE_EINGABE = ["cancel", "resume", "downgrade"] as const;
const PRO_AUFTRAG = z.object({ prorationDate: z.number().int() });

const ANGEMELDET = z.object({ tenant: z.object({ tenantId: z.string() }) });

async function stripeKunde({ konto }: Abhaengigkeiten, req: Request) {
  const tenant = ANGEMELDET.parse(req).tenant.tenantId;
  const { customerId } = await konto.tenantStripe(tenant);
  return { tenant, customerId };
}

function antworte(res: Response, ergebnis: Awaited<ReturnType<typeof aboStandFuer | typeof proVorschauFuer | typeof aboAuftragAusfuehren>>): void {
  if (!ergebnis.ok) {
    const status = ergebnis.fehler === ZAHLUNG_GESCHEITERT ? HTTP_PAYMENT_REQUIRED : HTTP_CONFLICT;
    antworteFehler(res, status, ergebnis.fehler);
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

async function beauftrage(abhaengigkeiten: Abhaengigkeiten, auftrag: AboAuftrag, { req, res }: { req: Request; res: Response }) {
  const kunde = await stripeKunde(abhaengigkeiten, req);
  antworte(res, await aboAuftragAusfuehren(auftrag, { ...kunde, dienste: abhaengigkeiten.abgleichDienste(req) }));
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

  for (const art of OHNE_EINGABE) {
    router.post(
      `${ABO_STAND_PATH}/${art}`,
      abhaengigkeiten.webAuthPendingMw,
      asyncBilling((req, res) => beauftrage(abhaengigkeiten, { art }, { req, res }), billingUnavailable),
    );
  }

  router.post(
    `${ABO_STAND_PATH}/upgrade`,
    abhaengigkeiten.webAuthPendingMw,
    asyncBilling(async (req, res) => {
      const eingabe = pruefeKoerper(res, { schema: PRO_AUFTRAG }, req.body);
      if (eingabe) await beauftrage(abhaengigkeiten, { art: "upgrade", ...eingabe }, { req, res });
    }, billingUnavailable),
  );

  return router;
}

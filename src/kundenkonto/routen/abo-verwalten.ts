import { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import {
  aboAuftragAusfuehren,
  aboStandFuer,
  einrichtungBeginnen,
  EINRICHTUNG_NICHT_GEFUNDEN,
  proVorschauFuer,
  ZAHLUNG_GESCHEITERT,
  type AbgleichAbhaengigkeiten,
  type AboAuftrag,
  type AboSchreiber,
} from "../../billing/eingang.ts";
import { ok } from "../../utils/ergebnis.ts";
import { pruefeKoerper } from "../../utils/eingabe-pruefen.ts";
import {
  HTTP_CONFLICT,
  HTTP_NOT_FOUND,
  HTTP_PAYMENT_REQUIRED,
  antworteFehler,
} from "../../utils/http.ts";
import { asyncBilling, billingUnavailable } from "./billing-fehler.ts";

export const ABO_STAND_PATH = "/api/self-service/billing/subscription";
const ZAHLUNGSMITTEL_PATH = "/api/self-service/billing/payment-method";

interface Abhaengigkeiten {
  webAuthPendingMw: RequestHandler;
  konto: { tenantStripe: (tenant: string) => Promise<{ customerId?: string | null | undefined }> };
  billing: AboSchreiber;
  config: Parameters<typeof aboStandFuer>[0]["config"] & { billing: { stripePublishableKey: string } };
  abgleichDienste: (req: Request) => AbgleichAbhaengigkeiten["deps"] & { billing: AboSchreiber };
}

const OHNE_EINGABE = [
  { pfad: "cancel", art: "cancel" },
  { pfad: "resume", art: "resume" },
  { pfad: "keep-pro", art: "keep_pro" },
  { pfad: "abort-upgrade", art: "abort_upgrade" },
] as const;
const HEBT_KUENDIGUNG_AUF = z.boolean().default(false);
const STARTER_AUFTRAG = z.object({ liftsCancellation: HEBT_KUENDIGUNG_AUF }).default({});
const PRO_AUFTRAG = z.object({ prorationDate: z.number().int(), liftsCancellation: HEBT_KUENDIGUNG_AUF });

const CENTS = z.number().int().nonnegative();
const ZAHLUNGSMITTEL_AUFTRAG = z.object({
  setupIntentId: z.string().regex(/^seti_\w+$/),
  announcedCents: CENTS.default(0),
});

const STATUS_JE_FEHLER: Readonly<Record<string, number>> = {
  [ZAHLUNG_GESCHEITERT]: HTTP_PAYMENT_REQUIRED,
  [EINRICHTUNG_NICHT_GEFUNDEN]: HTTP_NOT_FOUND,
};

const ANGEMELDET = z.object({ tenant: z.object({ tenantId: z.string() }) });

async function stripeKunde({ konto }: Abhaengigkeiten, req: Request) {
  const tenant = ANGEMELDET.parse(req).tenant.tenantId;
  const { customerId } = await konto.tenantStripe(tenant);
  return { tenant, customerId };
}

type Antwortbar = Awaited<ReturnType<typeof aboStandFuer | typeof proVorschauFuer | typeof einrichtungBeginnen | typeof aboAuftragAusfuehren>>;

function antworte(res: Response, ergebnis: Antwortbar): void {
  if (!ergebnis.ok) {
    antworteFehler(res, STATUS_JE_FEHLER[ergebnis.fehler] ?? HTTP_CONFLICT, ergebnis.fehler);
    return;
  }
  res.json(ergebnis.wert);
}

async function zeigeAboStand(abhaengigkeiten: Abhaengigkeiten, req: Request, res: Response): Promise<void> {
  const { billing, config } = abhaengigkeiten;
  const { customerId } = await stripeKunde(abhaengigkeiten, req);
  const stand = await aboStandFuer({ billing, config, customerId });
  const publishableKey = config.billing.stripePublishableKey || null;
  antworte(res, stand.ok ? ok({ ...stand.wert, publishableKey }) : stand);
}

async function zeigeProVorschau(abhaengigkeiten: Abhaengigkeiten, req: Request, res: Response): Promise<void> {
  const { billing, config } = abhaengigkeiten;
  const { customerId } = await stripeKunde(abhaengigkeiten, req);
  antworte(res, await proVorschauFuer({ billing, config, customerId }));
}

async function beginneZahlungsmittel(abhaengigkeiten: Abhaengigkeiten, req: Request, res: Response): Promise<void> {
  const { billing, config } = abhaengigkeiten;
  const { customerId } = await stripeKunde(abhaengigkeiten, req);
  antworte(res, await einrichtungBeginnen({ billing, config, customerId }));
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

  for (const { pfad, art } of OHNE_EINGABE) {
    router.post(
      `${ABO_STAND_PATH}/${pfad}`,
      abhaengigkeiten.webAuthPendingMw,
      asyncBilling((req, res) => beauftrage(abhaengigkeiten, { art }, { req, res }), billingUnavailable),
    );
  }

  router.post(
    `${ABO_STAND_PATH}/downgrade`,
    abhaengigkeiten.webAuthPendingMw,
    asyncBilling(async (req, res) => {
      const eingabe = pruefeKoerper(res, { schema: STARTER_AUFTRAG }, req.body);
      if (eingabe) await beauftrage(abhaengigkeiten, { art: "downgrade", ...eingabe }, { req, res });
    }, billingUnavailable),
  );

  router.post(
    `${ABO_STAND_PATH}/upgrade`,
    abhaengigkeiten.webAuthPendingMw,
    asyncBilling(async (req, res) => {
      const eingabe = pruefeKoerper(res, { schema: PRO_AUFTRAG }, req.body);
      if (eingabe) await beauftrage(abhaengigkeiten, { art: "upgrade", ...eingabe }, { req, res });
    }, billingUnavailable),
  );

  router.post(
    ZAHLUNGSMITTEL_PATH,
    abhaengigkeiten.webAuthPendingMw,
    asyncBilling(
      (req, res) => beginneZahlungsmittel(abhaengigkeiten, req, res),
      billingUnavailable,
    ),
  );

  router.post(
    `${ZAHLUNGSMITTEL_PATH}/confirm`,
    abhaengigkeiten.webAuthPendingMw,
    asyncBilling(async (req, res) => {
      const eingabe = pruefeKoerper(res, { schema: ZAHLUNGSMITTEL_AUFTRAG }, req.body);
      if (eingabe)
        await beauftrage(abhaengigkeiten, { art: "payment_method", ...eingabe }, { req, res });
    }, billingUnavailable),
  );

  return router;
}

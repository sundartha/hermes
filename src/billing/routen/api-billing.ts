import { Router, type Request, type RequestHandler, type Response } from "express";
import { MICRO_CENTS_PER_CENT, providerMicroCentsToBucketCents, type GespeicherteNummer } from "../../begriffe/eingang.ts";
import { operatorRoutes, HTTP_SERVER_ERROR, antworteFehler } from "../../utils/eingang.ts";

interface Abrechnung {
  providerToBucketRateMicro: number;
  platformFixedCostUsdCentsPerMonth: number;
  numberMonthlyCostCents: number;
}
interface Speicher {
  aktiveNummern: () => Promise<GespeicherteNummer[]>;
}

type Weiter = (fehler?: unknown) => void;

interface Konfiguration {
  billing: Abrechnung;
}

interface Abhaengigkeiten {
  config: Konfiguration;
  store: Speicher;
  operatorAuth: { webAuthMw: RequestHandler; adminMw: RequestHandler } | null | undefined;
}

async function zeigePlattformkosten({
  config,
  store,
  res,
}: {
  config: Konfiguration;
  store: Speicher;
  res: Response;
}): Promise<void> {
  const activeNumbers = (await store.aktiveNummern()).length;
  const elevenLabsUsdCents = config.billing.platformFixedCostUsdCentsPerMonth;
  const elevenLabsCents =
    providerMicroCentsToBucketCents(elevenLabsUsdCents * MICRO_CENTS_PER_CENT, config.billing.providerToBucketRateMicro);
  if (elevenLabsCents === null) {
    antworteFehler(
      res,
      HTTP_SERVER_ERROR,
      "fixed_costs_not_computable",
    );
    return;
  }
  const didRentCents = config.billing.numberMonthlyCostCents * activeNumbers;
  const fixedCostCentsPerMonth = elevenLabsCents + didRentCents;
  res.json({
    currency: "EUR",
    listPriceNotBilled: true,
    elevenLabsUsdCents,
    elevenLabsCents,
    numberMonthlyCostCents: config.billing.numberMonthlyCostCents,
    didRentCents,
    activeNumbers,
    fixedCostCentsPerMonth,
  });
}

export function makeBillingRoutes({
  config,
  store,
  operatorAuth,
}: Abhaengigkeiten): Router {
  const router = Router();
  const operator = operatorRoutes({ router, operatorAuth });

  operator.get("/api/billing/platform-costs", (req: Request, res: Response, next: Weiter) => {
    zeigePlattformkosten({ config, store, res }).catch(next);
  });

  return router;
}

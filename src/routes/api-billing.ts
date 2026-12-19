import { Router, type Request, type RequestHandler, type Response } from "express";
import { MICRO_CENTS_PER_CENT, providerMicroCentsToBucketCents } from "../begriffe/abrechnung.ts";
import { speicherBereiche } from "../store.js";
import { operatorRoutes } from "../wiring/operator-routes.ts";
import { HTTP_SERVER_ERROR, antworteFehler } from "../utils/http.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";

interface Abrechnung {
  providerToBucketRateMicro: number;
  platformFixedCostUsdCentsPerMonth: number;
  numberMonthlyCostCents: number;
}
interface Speicher {
  load: () => unknown;
  save: () => unknown;
  nutzungsereignisseNachladen?: (tenantId?: string) => Promise<void>;
}

type Weiter = (fehler?: unknown) => void;

interface Konfiguration {
  billing: Abrechnung;
}

interface Bereiche {
  tts: { platformTtsUsageView: (nowIso: string) => unknown };
  nummern: { aktiveNummern: () => Promise<unknown[]> };
}

const bereicheVon: (store: Speicher) => Bereiche = speicherBereiche;
interface Abhaengigkeiten {
  config: Konfiguration;
  store: Speicher;
  operatorAuth: { webAuthMw: RequestHandler; adminMw: RequestHandler } | null | undefined;
}

async function zeigePlattformkosten({
  config,
  bereiche,
  res,
}: {
  config: Konfiguration;
  bereiche: Bereiche;
  res: Response;
}): Promise<void> {
  const nowIso = jetztDatum().toISOString();
  const activeNumbers = (await bereiche.nummern.aktiveNummern()).length;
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
  const ttsQuota = await bereiche.tts.platformTtsUsageView(nowIso);
  res.json({
    currency: "EUR",
    listPriceNotBilled: true,
    elevenLabsUsdCents,
    elevenLabsCents,
    numberMonthlyCostCents: config.billing.numberMonthlyCostCents,
    didRentCents,
    activeNumbers,
    fixedCostCentsPerMonth,
    ttsQuota,
  });
}

export function makeBillingRoutes({
  config,
  store,
  operatorAuth,
}: Abhaengigkeiten): Router {
  const router = Router();
  const bereiche = bereicheVon(store);
  const operator = operatorRoutes({ router, operatorAuth });

  operator.get("/api/billing/platform-costs", (req: Request, res: Response, next: Weiter) => {
    zeigePlattformkosten({ config, bereiche, res }).catch(next);
  });

  return router;
}

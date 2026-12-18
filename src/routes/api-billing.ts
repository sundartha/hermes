import { Router, type Request, type RequestHandler, type Response } from "express";
import { SWEEP_TRIGGER, PROVIDER_COST_RECORD_WINDOW_MS } from "../billing/cost-truing.ts";
import { kostenBuchBericht } from "../billing/kosten-deckung.ts";
import { providerMicroCentsToBucketCents, tariffDriftReportFromConfig } from "../billing/cost-calibration.ts";
import { MICRO_CENTS_PER_CENT } from "../begriffe/abrechnung.ts";
import { speicherBereiche } from "../store.js";
import { operatorRoutes } from "../wiring/operator-routes.ts";
import { HTTP_SERVER_ERROR, antworteFehler } from "../utils/http.ts";
import { jetztDatum, jetztMs } from "../utils/zeitquelle.ts";

type KostenBerichtArgs = Parameters<typeof kostenBuchBericht>[0];
type Anrufe = Parameters<typeof tariffDriftReportFromConfig>[0];
type Abrechnung = KostenBerichtArgs["billing"] &
  Parameters<typeof tariffDriftReportFromConfig>[1] & {
    platformFixedCostUsdCentsPerMonth: number;
    numberMonthlyCostCents: number;
  };
type Zustand = NonNullable<KostenBerichtArgs["state"]> & { calls: Anrufe };
interface Speicher {
  load: () => Zustand;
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
  berichtAnrufe: { anrufeFuerBericht: () => Promise<Anrufe> };
  kostenkorrektur: { abgleichZustand: () => Promise<KostenBerichtArgs["state"]> };
}

interface Kostenabgleich {
  runCostTruingSweep: (auswahl: { trigger: string }) => Promise<{ skipped: boolean; coveragePercent?: number | undefined }>;
}

const bereicheVon: (store: Speicher) => Bereiche = speicherBereiche;
interface Abhaengigkeiten {
  config: Konfiguration;
  store: Speicher;
  audit: (aktion: string, req: Request, detail: string) => unknown;
  costTruing: Kostenabgleich;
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
  audit,
  costTruing,
  operatorAuth,
}: Abhaengigkeiten): Router {
  const router = Router();
  const bereiche = bereicheVon(store);
  const operator = operatorRoutes({ router, operatorAuth });

  const zeigeSweep = async (req: Request, res: Response): Promise<void> => {
    const result = await costTruing.runCostTruingSweep({ trigger: SWEEP_TRIGGER.MANUAL });
    audit("cost_truing_sweep", req, `skipped=${String(result.skipped)} deckung=${String(result.coveragePercent ?? "-")}%`);
    res.json(result);
  };

  operator.post("/api/billing/cost-truing/sweep", (req: Request, res: Response, next: Weiter) => {
    zeigeSweep(req, res).catch(next);
  });

  const zeigeDrift = async (res: Response): Promise<void> => {
    const calls = await bereiche.berichtAnrufe.anrufeFuerBericht();
    res.json({ prefixes: tariffDriftReportFromConfig(calls, config.billing) });
  };

  operator.get("/api/billing/cost-drift", (req: Request, res: Response, next: Weiter) => {
    zeigeDrift(res).catch(next);
  });

  operator.get("/api/billing/platform-costs", (req: Request, res: Response, next: Weiter) => {
    zeigePlattformkosten({ config, bereiche, res }).catch(next);
  });

  const zeigeKostenDeckung = async (res: Response): Promise<void> => {
    const state = await bereiche.kostenkorrektur.abgleichZustand();
    res.json(kostenBuchBericht({
      state, billing: config.billing, nowMs: jetztMs(),
      deckungFensterMs: PROVIDER_COST_RECORD_WINDOW_MS,
    }));
  };

  operator.get("/api/billing/kosten-deckung", (req: Request, res: Response, next: Weiter) => {
    zeigeKostenDeckung(res).catch(next);
  });

  return router;
}

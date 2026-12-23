import { Router, type NextFunction, type Request, type Response } from "express";
import { WIDERRUF_PATH } from "../begriffe/abrechnung.ts";
import { createRateLimiter, RATE_LIMIT_BODY, respondTooManyRequests } from "../middleware.ts";
import { pruefeKoerper } from "../utils/eingabe-pruefen.ts";
import { antworteFehler, HTTP_SERVICE_UNAVAILABLE } from "../utils/http.ts";
import { MS_PER_DAY, MS_PER_MINUTE, MS_PER_SECOND } from "../utils/timer.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";
import { fehlerKennung } from "./cancellation-mail.ts";
import { ERKLAERUNG } from "./widerruf-erklaerung.ts";
import { eingangsZeit } from "./widerruf-mailtexte.ts";
import { bestaetigeEingang, meldeUns, type ZustellDienste } from "./widerruf-zustellung.ts";

const WEBSITE_ORIGINS: readonly string[] = Object.freeze([
  "https://sundartha.com",
  "https://www.sundartha.com",
  "https://hermes-web-staging.onrender.com",
]);

const DROSSEL_FENSTER_MINUTEN = 15;
const DROSSEL_FENSTER_MS = DROSSEL_FENSTER_MINUTEN * MS_PER_MINUTE;
const NICHT_GESPEICHERT = "not_saved";

function erlaubeWebsite(req: Request, res: Response, next: NextFunction): void {
  const origin = req.get("origin");
  res.vary("Origin");
  if (origin !== undefined && WEBSITE_ORIGINS.includes(origin)) res.set("Access-Control-Allow-Origin", origin);
  next();
}

export function makeWiderrufRoutes({
  dienste,
  versucheJeFenster,
}: {
  dienste: ZustellDienste;
  versucheJeFenster: number;
}): Router {
  const router = Router();

  async function nimmEntgegen(req: Request, res: Response): Promise<void> {
    const erklaerung = pruefeKoerper(res, { schema: ERKLAERUNG }, req.body);
    if (!erklaerung) return;
    const widerruf = await dienste.ablage.anlegen(erklaerung, jetztDatum());
    if (!widerruf) {
      respondTooManyRequests(res, { retryAfterS: MS_PER_DAY / MS_PER_SECOND, body: RATE_LIMIT_BODY });
      return;
    }
    const confirmationSent = await bestaetigeEingang(dienste, widerruf);
    res.json({ receivedAt: eingangsZeit(widerruf), confirmationSent });
    await meldeUns(dienste, widerruf, confirmationSent);
  }

  const drossel = createRateLimiter(versucheJeFenster, { windowMs: DROSSEL_FENSTER_MS });
  router.post(WIDERRUF_PATH, erlaubeWebsite, drossel, (req, res) => {
    nimmEntgegen(req, res).catch((err: unknown) => {
      console.error(`[widerruf] Eingang nicht gespeichert: ${fehlerKennung(err)}`);
      antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, NICHT_GESPEICHERT);
    });
  });

  return router;
}

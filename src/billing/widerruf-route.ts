import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { WIDERRUF_PATH, WIDERRUF_RUECKGAENGIG_PATH } from "../begriffe/abrechnung.ts";
import { createRateLimiter, RATE_LIMIT_BODY, respondTooManyRequests } from "../middleware.ts";
import { pruefeKoerper } from "../utils/eingabe-pruefen.ts";
import { antworteFehler, HTTP_CONFLICT, HTTP_NOT_FOUND, HTTP_SERVICE_UNAVAILABLE } from "../utils/http.ts";
import { MS_PER_DAY, MS_PER_MINUTE, MS_PER_SECOND } from "../utils/timer.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";
import { fehlerKennung } from "./cancellation-mail.ts";
import { ERKLAERUNG } from "./widerruf-erklaerung.ts";
import { eingangsZeit } from "./widerruf-mailtexte.ts";
import { nimmZurueck } from "./widerruf-rueckgaengig.ts";
import { bestaetigeEingang, meldeRueckgaengig, meldeUns, type ZustellDienste } from "./widerruf-zustellung.ts";

const WEBSITE_ORIGINS: readonly string[] = Object.freeze([
  "https://sundartha.com",
  "https://www.sundartha.com",
  "https://hermes-web-staging.onrender.com",
]);

const DROSSEL_FENSTER_MINUTEN = 15;
const DROSSEL_FENSTER_MS = DROSSEL_FENSTER_MINUTEN * MS_PER_MINUTE;
const NICHT_GESPEICHERT = "not_saved";

const RUECKNAHME = z.object({ schluessel: z.string().min(1) });

const RUECKNAHME_MELDUNGEN = {
  de: {
    rueckgaengig: "Der Widerruf ist rückgängig gemacht.",
    beendet: "Das Abo ist bereits beendet. Du kannst jederzeit neu abschließen.",
  },
  en: {
    rueckgaengig: "The withdrawal has been undone.",
    beendet: "The subscription has already ended. You can subscribe again at any time.",
  },
};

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

  async function macheRueckgaengig(req: Request, res: Response): Promise<void> {
    const angabe = pruefeKoerper(res, { schema: RUECKNAHME }, req.body);
    if (!angabe) return;
    const ruecknahme = await nimmZurueck(dienste, angabe.schluessel);
    if (ruecknahme.ausgang === "unbekannt") {
      antworteFehler(res, HTTP_NOT_FOUND, "not_found");
      return;
    }
    const meldungen = RUECKNAHME_MELDUNGEN[ruecknahme.widerruf.sprache];
    if (ruecknahme.ausgang === "beendet") {
      res.status(HTTP_CONFLICT).json({ error: "already_ended", message: meldungen.beendet });
      return;
    }
    res.json({ status: "undone", message: meldungen.rueckgaengig });
    if (ruecknahme.neu) await meldeRueckgaengig(dienste, ruecknahme.widerruf);
  }

  const drossel = createRateLimiter(versucheJeFenster, { windowMs: DROSSEL_FENSTER_MS });
  const nimmAn = (pfad: string, ablauf: (req: Request, res: Response) => Promise<void>): void => {
    router.post(pfad, erlaubeWebsite, drossel, (req, res) => {
      ablauf(req, res).catch((err: unknown) => {
        console.error(`[widerruf] ${pfad} nicht gespeichert: ${fehlerKennung(err)}`);
        antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, NICHT_GESPEICHERT);
      });
    });
  };
  nimmAn(WIDERRUF_PATH, nimmEntgegen);
  nimmAn(WIDERRUF_RUECKGAENGIG_PATH, macheRueckgaengig);

  return router;
}

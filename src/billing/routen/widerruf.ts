import { Router, type NextFunction, type RequestHandler, type Request, type Response } from "express";
import { z } from "zod";
import {
  type GespeicherterKunde,
  type Kundenkontext,
  WIDERRUF_ANGABEN_PATH,
  WIDERRUF_PATH,
  WIDERRUF_RUECKGAENGIG_PATH,
} from "../../begriffe/eingang.ts";
import {
  createGeteilterRateLimiter,
  createRateLimiter,
  RATE_LIMIT_BODY,
  respondTooManyRequests,
  pruefeKoerper,
  antworteFehler,
  HTTP_CONFLICT,
  HTTP_NOT_FOUND,
  HTTP_SERVICE_UNAVAILABLE,
  MS_PER_DAY,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  jetztDatum,
  type ZaehleVersuch,
} from "../../utils/eingang.ts";
import { fehlerKennung } from "../mail-hilfen.ts";
import { darfAntwortLesen, darfKundenangabenLesen, ERKLAERUNG, RUECKNAHME, vertragsName } from "../widerruf-eingaben.ts";
import { eingangsZeit } from "../widerruf-mailtexte.ts";
import { nimmZurueck } from "../widerruf-rueckgaengig.ts";
import { bestaetigeEingang, meldeRueckgaengig, meldeUns, type ZustellDienste } from "../widerruf-zustellung.ts";

export interface KundenAngaben extends Pick<Kundenkontext, "ownerName"> {
  planSlug: GespeicherterKunde["stripePlanSlug"];
}

const VERSUCHE_JE_FENSTER = 10;
const DROSSEL_FENSTER_MINUTEN = 15;
const DROSSEL_FENSTER_MS = DROSSEL_FENSTER_MINUTEN * MS_PER_MINUTE;
const NICHT_GESPEICHERT = "not_saved";

const ANGEMELDET = z.object({ tenant: z.object({ tenantId: z.string(), email: z.string() }) });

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

export function erlaubeWebsite(req: Request, res: Response, next: NextFunction): void {
  const origin = req.get("origin");
  res.vary("Origin");
  if (darfAntwortLesen(origin)) res.set("Access-Control-Allow-Origin", origin);
  next();
}

function erlaubeWebsiteMitCookies(req: Request, res: Response, next: NextFunction): void {
  const origin = req.get("origin");
  res.vary("Origin");
  if (darfKundenangabenLesen(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Credentials", "true");
  }
  next();
}

export function makeWiderrufRoutes({
  dienste,
  zaehleVersuch,
  angaben,
}: {
  dienste: ZustellDienste;
  zaehleVersuch: ZaehleVersuch;
  angaben: {
    webAuthPendingMw: RequestHandler;
    abrufeJeMinute: number;
    lese: (tenantId: string) => Promise<KundenAngaben>;
  };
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

  const drossel = createGeteilterRateLimiter({
    zaehlen: zaehleVersuch,
    zweck: "widerruf",
    limit: VERSUCHE_JE_FENSTER,
    windowMs: DROSSEL_FENSTER_MS,
  });
  const nimmAn = (pfad: string, ablauf: (req: Request, res: Response) => Promise<void>): void => {
    router.post(pfad, erlaubeWebsite, drossel, (req, res) => {
      ablauf(req, res).catch((err: unknown) => {
        console.error(`[widerruf] ${pfad} nicht gespeichert: ${fehlerKennung(err)}`);
        antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, NICHT_GESPEICHERT);
      });
    });
  };
  async function zeigeAngaben(req: Request, res: Response): Promise<void> {
    const { tenantId, email } = ANGEMELDET.parse(req).tenant;
    const { ownerName, planSlug } = await angaben.lese(tenantId);
    res.json({ name: ownerName, vertrag: vertragsName(planSlug), email });
  }

  router.get(
    WIDERRUF_ANGABEN_PATH,
    erlaubeWebsiteMitCookies,
    createRateLimiter(angaben.abrufeJeMinute),
    angaben.webAuthPendingMw,
    (req, res) => {
      zeigeAngaben(req, res).catch((err: unknown) => {
        console.error(`[widerruf] ${WIDERRUF_ANGABEN_PATH}: ${fehlerKennung(err)}`);
        antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, NICHT_GESPEICHERT);
      });
    },
  );
  nimmAn(WIDERRUF_PATH, nimmEntgegen);
  nimmAn(WIDERRUF_RUECKGAENGIG_PATH, macheRueckgaengig);

  return router;
}

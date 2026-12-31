import { Router, type Express, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { WUENSCHE_BETREIBER_PATH, WUNSCH_PATH } from "../begriffe/eingang.ts";
import { erlaubeWebsite, fehlerKennung } from "../billing/eingang.ts";
import {
  HTTP_BAD_REQUEST,
  HTTP_NO_CONTENT,
  HTTP_NOT_FOUND,
  HTTP_SERVER_ERROR,
  HTTP_SERVICE_UNAVAILABLE,
  MS_PER_DAY,
  MS_PER_MINUTE,
  antworteFehler,
  createGeteilterRateLimiter,
  jetztDatum,
  operatorRoutes,
  type ZaehleVersuch,
} from "../utils/eingang.ts";
import { WUNSCH_TEXT, meldeEingang, type Hinweisversand } from "./kundenwunsch-eingang.ts";
import { makeWunschAblage, type Runner, type WunschAblage } from "./kundenwunsch-ablage.ts";

const EMAIL_MAX = 254;
const FALLE_MAX = 200;
const VERSUCHE_JE_FENSTER = 5;
const FENSTER_MINUTEN = 15;
const FENSTER_MS = FENSTER_MINUTEN * MS_PER_MINUTE;
const WUENSCHE_AM_TAG = 60;
const UNGUELTIG = "invalid_body";
const NICHT_GESPEICHERT = "not_saved";
const INTERNER_FEHLER = "internal_error";
const UNBEKANNT = "not_found";

const EMAIL = z.string().max(EMAIL_MAX).email();

const WUNSCH = z.object({
  wunsch: WUNSCH_TEXT,
  email: z.union([z.literal(""), EMAIL]).default(""),
  sprache: z.enum(["de", "en"]).default("de"),
  website: z.string().max(FALLE_MAX).default(""),
});

const NUMMER = z.string().regex(/^[1-9]\d{0,17}$/);

interface Dienste extends Hinweisversand {
  ablage: WunschAblage;
}

const HINWEIS = {
  subject: "Neuer Kundenwunsch",
  einleitung: "Über „Was wünschst du dir?“ auf der Startseite ist ein neuer Wunsch eingegangen.\n\nHier könnt ihr ihn lesen:",
};

function annahme(dienste: Dienste, zaehleVersuch: ZaehleVersuch): RequestHandler {
  const tagesgrenze = createGeteilterRateLimiter({
    zaehlen: zaehleVersuch,
    zweck: "wunsch-tag",
    limit: WUENSCHE_AM_TAG,
    windowMs: MS_PER_DAY,
    schluessel: () => "alle",
  });

  async function speichere(wunsch: z.infer<typeof WUNSCH>, res: Response): Promise<void> {
    await dienste.ablage.anlegen({ ...wunsch, herkunft: "startseite" }, jetztDatum());
    res.status(HTTP_NO_CONTENT).end();
    await meldeEingang(dienste, HINWEIS);
  }

  return (req, res, next) => {
    const { data: wunsch } = WUNSCH.safeParse(req.body);
    if (!wunsch) {
      antworteFehler(res, HTTP_BAD_REQUEST, UNGUELTIG);
      return;
    }
    if (wunsch.website) {
      res.status(HTTP_NO_CONTENT).end();
      return;
    }
    tagesgrenze(req, res, (fehler?: unknown) => {
      if (fehler) {
        next(fehler);
        return;
      }
      speichere(wunsch, res).catch((err: unknown) => {
        console.error(`[wunsch] nicht gespeichert: ${fehlerKennung(err)}`);
        antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, NICHT_GESPEICHERT);
      });
    });
  };
}

function fuerBetreiber(bearbeite: (req: Request, res: Response) => Promise<void>): (req: Request, res: Response) => void {
  return (req, res) => {
    bearbeite(req, res).catch((err: unknown) => {
      console.error(`[wunsch] Betreiberansicht: ${fehlerKennung(err)}`);
      antworteFehler(res, HTTP_SERVER_ERROR, INTERNER_FEHLER);
    });
  };
}

export function mountKundenwunsch({
  app,
  runner,
  zaehleVersuch,
  operatorAuth,
  ...versand
}: {
  app: Express;
  runner: Runner;
  zaehleVersuch: ZaehleVersuch;
  operatorAuth: { webAuthMw: RequestHandler; adminMw: RequestHandler };
} & Hinweisversand): () => Promise<void> {
  const router = Router();
  const ablage = makeWunschAblage(runner);
  const betreiber = operatorRoutes({ router, operatorAuth });

  router.post(
    WUNSCH_PATH,
    erlaubeWebsite,
    createGeteilterRateLimiter({ zaehlen: zaehleVersuch, zweck: "wunsch", limit: VERSUCHE_JE_FENSTER, windowMs: FENSTER_MS }),
    annahme({ ablage, ...versand }, zaehleVersuch),
  );
  betreiber.get(
    WUENSCHE_BETREIBER_PATH,
    fuerBetreiber(async (req, res) => {
      const { data: vor = null, success } = NUMMER.optional().safeParse(req.query["vor"]);
      if (success) res.json(await ablage.seite(vor));
      else antworteFehler(res, HTTP_BAD_REQUEST, UNGUELTIG);
    }),
  );
  betreiber.post(
    `${WUENSCHE_BETREIBER_PATH}/:id/loeschen`,
    fuerBetreiber(async (req, res) => {
      const { data: id } = NUMMER.safeParse(req.params["id"]);
      if (id && (await ablage.loeschen(id))) res.status(HTTP_NO_CONTENT).end();
      else antworteFehler(res, HTTP_NOT_FOUND, UNBEKANNT);
    }),
  );
  app.use(router);
  return () => ablage.abgelaufeneLoeschen(jetztDatum());
}

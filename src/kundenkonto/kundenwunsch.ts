import { Router, type Express, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { KONTAKT_ADRESSE, WUENSCHE_BETREIBER_PATH, WUENSCHE_SEITE, WUNSCH_PATH } from "../begriffe/eingang.ts";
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
import { makeWunschAblage, type Runner, type WunschAblage } from "./kundenwunsch-ablage.ts";

const WUNSCH_MAX = 2000;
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
const TEXT = z.string().min(1).max(WUNSCH_MAX);
const mitEinheitlichenZeilen = (text: string): string => text.replace(/\r\n/g, "\n").trim();

const WUNSCH = z.object({
  wunsch: z.string().transform(mitEinheitlichenZeilen).pipe(TEXT),
  email: z.union([z.literal(""), EMAIL]).default(""),
  sprache: z.enum(["de", "en"]).default("de"),
  website: z.string().max(FALLE_MAX).default(""),
});

const NUMMER = z.string().regex(/^[1-9]\d{0,17}$/);

interface Mailer {
  sendMail: (mail: { to: string; subject: string; text: string }) => Promise<unknown>;
}

interface Dienste {
  ablage: WunschAblage;
  mailer: Mailer | null;
  publicUrl: string;
}

async function melde({ mailer, publicUrl }: Dienste): Promise<void> {
  try {
    await mailer?.sendMail({
      to: KONTAKT_ADRESSE,
      subject: "Neuer Kundenwunsch",
      text: `Über „Was wünschst du dir?“ auf der Startseite ist ein neuer Wunsch eingegangen.\n\nHier könnt ihr ihn lesen:\n${publicUrl}${WUENSCHE_SEITE}`,
    });
  } catch (err) {
    console.error(`[wunsch] gespeichert, Hinweis nicht verschickt: ${fehlerKennung(err)}`);
  }
}

function annahme(dienste: Dienste, zaehleVersuch: ZaehleVersuch): RequestHandler {
  const tagesgrenze = createGeteilterRateLimiter({
    zaehlen: zaehleVersuch,
    zweck: "wunsch-tag",
    limit: WUENSCHE_AM_TAG,
    windowMs: MS_PER_DAY,
    schluessel: () => "alle",
  });

  async function speichere(wunsch: z.infer<typeof WUNSCH>, res: Response): Promise<void> {
    await dienste.ablage.anlegen(wunsch, jetztDatum());
    res.status(HTTP_NO_CONTENT).end();
    await melde(dienste);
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
  mailer: Mailer | null;
  publicUrl: string;
  zaehleVersuch: ZaehleVersuch;
  operatorAuth: { webAuthMw: RequestHandler; adminMw: RequestHandler };
}): () => Promise<void> {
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

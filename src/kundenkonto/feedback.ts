import { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { FEEDBACK_PATH } from "../begriffe/eingang.ts";
import { fehlerKennung } from "../billing/eingang.ts";
import { sprachangabeField, spracheVon } from "../i18n/eingang.ts";
import {
  HTTP_SERVICE_UNAVAILABLE,
  MS_PER_DAY,
  antworteFehler,
  createGeteilterRateLimiter,
  internalOnly,
  jetztDatum,
  pruefeKoerper,
  type ZaehleVersuch,
} from "../utils/eingang.ts";
import { WUNSCH_TEXT, meldeEingang, type Hinweisversand } from "./kundenwunsch-eingang.ts";
import { makeWunschAblage, type Runner } from "./kundenwunsch-ablage.ts";

const JE_KUNDE_AM_TAG = 10;
const AM_TAG = 60;
const NICHT_GESPEICHERT = "not_saved";

const FEEDBACK = z.object({
  feedback: WUNSCH_TEXT,
  language: sprachangabeField(),
  reply_by_email: z.boolean().default(false),
});

const HINWEIS = {
  subject: "Neues Feedback aus dem Chat",
  einleitung: "Ein Kunde hat aus dem Chat Feedback geschickt.\n\nHier könnt ihr es lesen:",
};

interface Eingegangen {
  tenantId: string;
  feedback: z.infer<typeof FEEDBACK>;
}

export interface FeedbackAnnahme {
  zaehleVersuch: ZaehleVersuch;
  nimmAn: (eingegangen: Eingegangen) => Promise<{ received: true; reply_by_email: boolean }>;
  melde: () => Promise<void>;
}

export function makeFeedbackAnnahme({
  runner,
  accounts,
  zaehleVersuch,
  ...versand
}: {
  runner: Runner;
  accounts: { accountByTenant: (tenantId: string) => Promise<{ email: string } | null> };
  zaehleVersuch: ZaehleVersuch;
} & Hinweisversand): FeedbackAnnahme {
  const ablage = makeWunschAblage(runner);
  return {
    zaehleVersuch,
    async nimmAn({ tenantId, feedback: { feedback, language, reply_by_email: antwortErlaubt } }) {
      const email = antwortErlaubt ? ((await accounts.accountByTenant(tenantId))?.email ?? null) : null;
      await ablage.anlegen({ wunsch: feedback, email, sprache: spracheVon(language), herkunft: "chat" }, jetztDatum());
      return { received: true, reply_by_email: email !== null };
    },
    melde: () => meldeEingang(versand, HINWEIS),
  };
}

export function makeFeedbackRoutes({
  annahme,
  tenant: { requestTenant, requireTenant },
}: {
  annahme: FeedbackAnnahme | undefined;
  tenant: { requestTenant: (req: Request) => string; requireTenant: (req: Request, res: Response) => string | null };
}): Router {
  const router = Router();
  if (!annahme) return router;
  const { zaehleVersuch, nimmAn, melde } = annahme;

  const bremse = (zweck: string, limit: number, schluessel: (req: Request) => string): RequestHandler =>
    createGeteilterRateLimiter({ zaehlen: zaehleVersuch, zweck, limit, windowMs: MS_PER_DAY, schluessel });

  const pruefe: RequestHandler = (req, res, next) => {
    const tenantId = requireTenant(req, res);
    const feedback = tenantId && pruefeKoerper(res, { schema: FEEDBACK }, req.body);
    if (!feedback) return;
    Object.assign(res.locals, { eingegangen: { tenantId, feedback } });
    next();
  };

  const speichere = async (res: Response<unknown, { eingegangen: Eingegangen }>): Promise<void> => {
    res.json(await nimmAn(res.locals.eingegangen));
    await melde();
  };

  router.post(
    FEEDBACK_PATH,
    internalOnly,
    pruefe,
    bremse("feedback", JE_KUNDE_AM_TAG, requestTenant),
    bremse("feedback-tag", AM_TAG, () => "alle"),
    (_req, res: Response<unknown, { eingegangen: Eingegangen }>) => {
      speichere(res).catch((err: unknown) => {
        console.error(`[feedback] nicht gespeichert: ${fehlerKennung(err)}`);
        antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, NICHT_GESPEICHERT);
      });
    },
  );
  return router;
}

import { Router, type Express, type Request, type Response } from "express";
import { z } from "zod";
import { KONTAKT_ADRESSE, WUNSCH_PATH } from "../begriffe/eingang.ts";
import { erlaubeWebsite, fehlerKennung } from "../billing/eingang.ts";
import {
  HTTP_BAD_REQUEST,
  HTTP_NO_CONTENT,
  HTTP_SERVICE_UNAVAILABLE,
  MS_PER_DAY,
  MS_PER_MINUTE,
  anteiligesLimit,
  antworteFehler,
  clampAtWordBoundary,
  createRateLimiter,
  makeFixedWindowCounter,
  RATE_SWEEP_INTERVAL_MS,
  sende429WennGesperrt,
} from "../utils/eingang.ts";

const WUNSCH_MAX = 2000;
const EMAIL_MAX = 254;
const FALLE_MAX = 200;
const BETREFF_MAX = 60;
const VERSUCHE_JE_FENSTER = 5;
const FENSTER_MINUTEN = 15;
const FENSTER_MS = FENSTER_MINUTEN * MS_PER_MINUTE;
const MAILS_AM_TAG = 60;
const UNGUELTIG = "invalid_body";
const NICHT_ZUGESTELLT = "not_sent";
const OHNE_MAILVERSAND = "mail_not_configured";

const EMAIL = z.string().max(EMAIL_MAX).email();
const TEXT = z.string().min(1).max(WUNSCH_MAX);
const mitEinheitlichenZeilen = (text: string): string => text.replace(/\r\n/g, "\n").trim();

const WUNSCH = z.object({
  wunsch: z.string().transform(mitEinheitlichenZeilen).pipe(TEXT),
  email: z.union([z.literal(""), EMAIL]).default(""),
  sprache: z.enum(["de", "en"]).default("de"),
  website: z.string().max(FALLE_MAX).default(""),
});

type Wunsch = z.infer<typeof WUNSCH>;

interface Mailer {
  sendMail: (mail: { to: string; subject: string; text: string }) => Promise<unknown>;
}

const SPRACHNAME = { de: "Deutsch", en: "Englisch" } as const;

function wunschMail({ wunsch, email, sprache }: Wunsch): { subject: string; text: string } {
  const antwort = email
    ? `Antwort an: ${email} (selbst eingetragen, nicht geprüft)`
    : "Ohne E-Mail-Adresse geschickt, eine Antwort ist nicht möglich.";
  const einzeilig = wunsch.replace(/[\s\p{Cc}]+/gu, " ");
  return {
    subject: `Kundenwunsch: ${clampAtWordBoundary(einzeilig, BETREFF_MAX)}`,
    text: `Über „Was wünschst du dir?“ auf der Startseite kam dieser Wunsch:\n\n${wunsch}\n\n${antwort}\nSprache der Seite: ${SPRACHNAME[sprache]}`,
  };
}

export function mountKundenwunsch({ app, mailer, instanzen }: { app: Express; mailer: Mailer | null; instanzen: number }): void {
  const router = Router();
  const zaehleMail = makeFixedWindowCounter({ windowMs: MS_PER_DAY, limit: anteiligesLimit(MAILS_AM_TAG, instanzen), sweepMs: RATE_SWEEP_INTERVAL_MS });

  async function nimmEntgegen(req: Request, res: Response): Promise<void> {
    const { data: wunsch } = WUNSCH.safeParse(req.body);
    if (!wunsch) {
      antworteFehler(res, HTTP_BAD_REQUEST, UNGUELTIG);
      return;
    }
    if (wunsch.website) {
      res.status(HTTP_NO_CONTENT).end();
      return;
    }
    if (!mailer) {
      console.error(`[wunsch] nicht zugestellt: ${OHNE_MAILVERSAND}`);
      antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, OHNE_MAILVERSAND);
      return;
    }
    if (!sende429WennGesperrt(res, zaehleMail(WUNSCH_PATH))) return;
    await mailer.sendMail({ to: KONTAKT_ADRESSE, ...wunschMail(wunsch) });
    res.status(HTTP_NO_CONTENT).end();
  }

  router.post(
    WUNSCH_PATH,
    erlaubeWebsite,
    createRateLimiter(anteiligesLimit(VERSUCHE_JE_FENSTER, instanzen), { windowMs: FENSTER_MS }),
    (req, res) => {
      nimmEntgegen(req, res).catch((err: unknown) => {
        console.error(`[wunsch] nicht zugestellt: ${fehlerKennung(err)}`);
        antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, NICHT_ZUGESTELLT);
      });
    },
  );
  app.use(router);
}

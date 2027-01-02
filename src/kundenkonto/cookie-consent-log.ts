import express, { type Express, type Request, type Response, type Router } from "express";
import { z } from "zod";
import type { Laeufer } from "../kundendaten/eingang.ts";
import { fehlerText, HTTP_BAD_REQUEST, HTTP_NO_CONTENT, HTTP_SERVER_ERROR, withParserErrors } from "../utils/eingang.ts";

export const COOKIE_CONSENT_PATH = "/api/cookie-consent";

const DAYS_PER_YEAR = 365;
const RETENTION_YEARS = 3;
export const COOKIE_CONSENT_RETENTION_DAYS = RETENTION_YEARS * DAYS_PER_YEAR;

const BODY_LIMIT = "1kb";
const BEACON_CONTENT_TYPE = "text/plain";
const MAX_CONSENT_VERSION = 999;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const WEB_PROTOCOLS = new Set(["https:", "http:"]);

const TEXT = z.string();
const GANZZAHL = z.number().int();
const VERSION = GANZZAHL.min(1).max(MAX_CONSENT_VERSION);
const CONSENT_SCHEMA = z.object({
  id: z.string().regex(UUID_V4),
  version: VERSION,
  statistics: z.boolean(),
  marketing: z.boolean(),
});

interface Zustimmung {
  consentId: string;
  version: number;
  statistics: boolean;
  marketing: boolean;
}

interface Eintrag extends Zustimmung {
  site: string;
}

interface CookieConsentLog {
  record: (eintrag: Eintrag) => Promise<unknown>;
  pruneOlderThanDays: (days: number) => Promise<number>;
}

function bodyAsObject(body: unknown): unknown {
  const text = TEXT.safeParse(body);
  if (!text.success) return body;
  try {
    return JSON.parse(text.data);
  } catch {
    return null;
  }
}

export function parseConsentRecord(body: unknown): Zustimmung | null {
  const parsed = CONSENT_SCHEMA.safeParse(bodyAsObject(body));
  if (!parsed.success) return null;
  const { id, version, statistics, marketing } = parsed.data;
  return { consentId: id, version, statistics, marketing };
}

export function siteFromOrigin(origin: unknown): string | null {
  const text = TEXT.min(1).safeParse(origin);
  if (!text.success) return null;
  try {
    const url = new URL(text.data);
    return WEB_PROTOCOLS.has(url.protocol) ? url.host : null;
  } catch {
    return null;
  }
}

export function makeCookieConsentLog(runner: Laeufer): CookieConsentLog {
  return {
    record: ({ consentId, version, statistics, marketing, site }) =>
      runner.withClient((client) =>
        client.query(
          `INSERT INTO cookie_consent_log (consent_id, version, statistics, marketing, site)
           VALUES ($1, $2, $3, $4, $5)`,
          [consentId, version, statistics, marketing, site],
        ),
      ),
    pruneOlderThanDays: async (days) => {
      const result = await runner.withClient((client) =>
        client.query(
          `DELETE FROM cookie_consent_log WHERE at < now() - make_interval(days => $1) RETURNING id`,
          [days],
        ),
      );
      return result.rows.length;
    },
  };
}

async function loescheAbgelaufene(consentLog: CookieConsentLog): Promise<void> {
  const removed = await consentLog.pruneOlderThanDays(COOKIE_CONSENT_RETENTION_DAYS);
  if (removed > 0) console.log(`[cookie-consent] ${String(removed)} Protokollzeilen nach Fristablauf geloescht`);
}

export function makeCookieConsentRoutes({ consentLog }: { consentLog: CookieConsentLog }): Router {
  const router = express.Router();
  async function speichere(eintrag: Eintrag, res: Response): Promise<void> {
    await consentLog.record(eintrag);
    res.status(HTTP_NO_CONTENT).end();
  }
  function recordCookieConsent(req: Request, res: Response): void {
    res.set("Access-Control-Allow-Origin", "*");
    const site = siteFromOrigin(req.get("origin"));
    const record = parseConsentRecord(req.body);
    if (!site || !record) {
      res.status(HTTP_BAD_REQUEST).json({ error: "invalid_consent_record" });
      return;
    }
    speichere({ ...record, site }, res).catch((err: unknown) => {
      console.error("[cookie-consent] Protokoll-Schreibfehler:", fehlerText(err));
      res.status(HTTP_SERVER_ERROR).json({ error: "internal_error" });
    });
  }
  router.post(
    COOKIE_CONSENT_PATH,
    withParserErrors(express.text({ type: BEACON_CONTENT_TYPE, inflate: false, limit: BODY_LIMIT })),
    recordCookieConsent,
  );
  return router;
}

export function mountCookieConsentLog({ app, runner }: { app: Express; runner: Laeufer }): () => Promise<void> {
  const consentLog = makeCookieConsentLog(runner);
  app.use(makeCookieConsentRoutes({ consentLog }));
  return () => loescheAbgelaufene(consentLog);
}

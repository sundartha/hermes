import { HTTP_BAD_REQUEST, HTTP_NO_CONTENT, HTTP_SERVER_ERROR, MS_PER_DAY, imHintergrund, stelleTakt } from "../utils/eingang.ts";
import express from "express";
import { z } from "zod";

export const COOKIE_CONSENT_PATH = "/api/cookie-consent";

const DAYS_PER_YEAR = 365;
const RETENTION_YEARS = 3;
export const COOKIE_CONSENT_RETENTION_DAYS = RETENTION_YEARS * DAYS_PER_YEAR;
const RETENTION_SWEEP_INTERVAL_MS = MS_PER_DAY;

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

function bodyAsObject(body) {
  if (!TEXT.safeParse(body).success) return body;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

export function parseConsentRecord(body) {
  const parsed = CONSENT_SCHEMA.safeParse(bodyAsObject(body));
  if (!parsed.success) return null;
  const { id, version, statistics, marketing } = parsed.data;
  return { consentId: id, version, statistics, marketing };
}

export function siteFromOrigin(origin) {
  const text = TEXT.min(1).safeParse(origin);
  if (!text.success) return null;
  try {
    const url = new URL(text.data);
    return WEB_PROTOCOLS.has(url.protocol) ? url.host : null;
  } catch {
    return null;
  }
}

export function makeCookieConsentLog(runner) {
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

export function scheduleCookieConsentRetention(consentLog) {
  const aufraeumen = async () => {
    const removed = await consentLog.pruneOlderThanDays(COOKIE_CONSENT_RETENTION_DAYS);
    if (removed > 0) console.log(`[cookie-consent] ${removed} Protokollzeilen nach Fristablauf geloescht`);
  };
  const meldeFehler = (err) => console.error("[cookie-consent] Aufbewahrungs-Sweep fehlgeschlagen:", err.message);
  const run = () => imHintergrund(aufraeumen, meldeFehler);
  run();
  stelleTakt(run, RETENTION_SWEEP_INTERVAL_MS).unref();
}

export function makeCookieConsentRoutes({ consentLog }) {
  const router = express.Router();
  async function recordCookieConsent(req, res) {
    res.set("Access-Control-Allow-Origin", "*");
    const site = siteFromOrigin(req.get("origin"));
    const record = parseConsentRecord(req.body);
    if (!site || !record)
      return res.status(HTTP_BAD_REQUEST).json({ error: "invalid_consent_record" });
    try {
      await consentLog.record({ ...record, site });
      res.status(HTTP_NO_CONTENT).end();
    } catch (err) {
      console.error("[cookie-consent] Protokoll-Schreibfehler:", err.message);
      res.status(HTTP_SERVER_ERROR).json({ error: "internal_error" });
    }
  }
  router.post(
    COOKIE_CONSENT_PATH,
    express.text({ type: BEACON_CONTENT_TYPE, limit: BODY_LIMIT }),
    recordCookieConsent,
  );
  return router;
}

export function mountCookieConsentLog({ app, runner }) {
  const consentLog = makeCookieConsentLog(runner);
  scheduleCookieConsentRetention(consentLog);
  app.use(makeCookieConsentRoutes({ consentLog }));
}

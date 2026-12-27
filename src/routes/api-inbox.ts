import { Router, type NextFunction, type Request, type Response } from "express";
import { internalOnly, lehneEingabeAb, pruefeKoerper } from "../utils/eingang.ts";
import { z } from "zod";
import type { AnrufMitErgebnis } from "../begriffe/eingang.ts";
import { sprachangabeField } from "../i18n/eingang.ts";

export const INBOX_MAX_ENTRIES = 20;

const POLL_KOERPER = z.preprocess(
  (koerper) => (Array.isArray(koerper) ? {} : koerper),
  z.object({ include_seen: z.unknown(), offset: z.unknown(), language: sprachangabeField().optional() }).default({}),
);

type UebersetzbarerAnruf = AnrufMitErgebnis & { id: string; language?: unknown };

type AnrufeUebersetzen = (anrufe: UebersetzbarerAnruf[]) => Promise<UebersetzbarerAnruf[]>;

interface InboxSeite {
  entries: unknown[];
  remaining: number;
  marked: number;
}

interface Abhaengigkeiten {
  store: {
    takeInboxEntries: (
      tenantId: string,
      optionen: { limit: number; includeSeen: boolean; uebersetzen: AnrufeUebersetzen },
    ) => InboxSeite | Promise<InboxSeite>;
  };
  ergebnisseIn: (anfrage: { tenantId: string; sprache: string; anrufe: UebersetzbarerAnruf[] }) => Promise<UebersetzbarerAnruf[]>;
  audit: (aktion: string, req: Request, detail: string) => void;
  tenant: { requireTenant: (req: Request, res: Response) => string | null | undefined };
}

export function makeInboxRoutes({ store, ergebnisseIn, audit, tenant }: Abhaengigkeiten): Router {
  const { requireTenant } = tenant;
  const router = Router();

  const poll = async (req: Request, res: Response) => {
    const tenantId = requireTenant(req, res);
    if (!tenantId) return;
    const koerper = pruefeKoerper(res, { schema: POLL_KOERPER }, req.body);
    if (!koerper) return;
    const { include_seen: seen, offset, language } = koerper;
    const includeSeen = seen === true;
    const skip = includeSeen && offset !== undefined ? offset : 0;
    if (typeof skip !== "number" || !Number.isSafeInteger(skip) || skip < 0) {
      lehneEingabeAb(res, true, "invalid_offset");
      return;
    }
    const uebersetzen: AnrufeUebersetzen = async (anrufe) =>
      language
        ? [...anrufe.slice(0, skip), ...(await ergebnisseIn({ tenantId, sprache: language, anrufe: anrufe.slice(skip) }))]
        : anrufe;
    const page = await store.takeInboxEntries(
      tenantId,
      skip > 0
        ? { limit: skip + INBOX_MAX_ENTRIES, includeSeen: true, uebersetzen }
        : { limit: INBOX_MAX_ENTRIES, includeSeen, uebersetzen },
    );
    const { remaining, marked } = page;
    const entries = page.entries.slice(skip);
    audit("inbox_poll", req, `neu=${String(marked)} rest=${String(remaining)}`);
    res.json({ entries, remaining });
  };

  router.post("/api/inbox/poll", internalOnly, (req: Request, res: Response, next: NextFunction) => {
    poll(req, res).catch(next);
  });

  return router;
}

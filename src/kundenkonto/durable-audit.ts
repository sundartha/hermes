import type { Request } from "express";
import { fehlerText, imHintergrund } from "../utils/eingang.ts";

type Audit = (action: string, req: Request | null, detail?: string) => void;

interface Senke {
  record: (eintrag: { action: string; tenantId: string | null; detail: string | null }) => unknown;
}

interface DurableAuditZugang {
  audit: Audit;
  auditStoreRef: { current: Senke | null | undefined };
  tenantId?: string | null;
}

export function makeDurableAudit({ audit, auditStoreRef, tenantId = null }: DurableAuditZugang): Audit {
  const meldeSchreibfehler = (fehler: unknown): void => {
    console.error("[audit] durabler Eintrag fehlgeschlagen:", fehlerText(fehler));
  };
  return (action, req, detail = "") => {
    audit(action, req, detail);
    const sink = auditStoreRef.current;
    if (!sink) return;
    imHintergrund(() => sink.record({ action, tenantId, detail: detail || null }), meldeSchreibfehler);
  };
}

import { fehlerText, imHintergrund } from "../utils/eingang.ts";

export function makeDurableAudit({ audit, auditStoreRef, tenantId = null }) {
  const meldeSchreibfehler = (fehler) => {
    console.error("[audit] durabler Eintrag fehlgeschlagen:", fehlerText(fehler));
  };
  return (action, req, detail = "") => {
    audit(action, req, detail);
    const sink = auditStoreRef.current;
    if (!sink) return;
    imHintergrund(() => sink.record({ action, tenantId, detail: detail || null }), meldeSchreibfehler);
  };
}

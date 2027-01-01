import type { Laeufer } from "../kundendaten/eingang.ts";

interface AuditEintrag {
  actorSub?: string | null;
  tenantId?: string | null;
  action: string;
  detail?: string | null;
}

interface AuditStore {
  record: (eintrag: AuditEintrag) => Promise<unknown>;
}

export function makeAuditStore(runner: Laeufer): AuditStore {
  return {
    record: ({ actorSub = null, tenantId = null, action, detail = null }) =>
      runner.withClient((client) =>
        client.query(
          `INSERT INTO audit_log (actor_sub, tenant_id, action, detail) VALUES ($1,$2,$3,$4)`,
          [actorSub, tenantId, action, detail],
        ),
      ),
  };
}

import crypto from "node:crypto";
import { z } from "zod";
import type { Laeufer, Verbindung } from "../kundendaten/eingang.ts";

const EINTRAGEN_SQL = `INSERT INTO session (id, sub, tenant_id, expires_at, workos_session_id)
     VALUES ($1, $2, $3, now() + ($4 || ' seconds')::interval, $5)`;
const LESEN_SQL = `SELECT id, sub, tenant_id AS "tenantId", expires_at, invalidated_at,
                  workos_session_id AS "workosSessionId"
           FROM session WHERE id = $1`;
const BEENDEN_SQL = `UPDATE session SET invalidated_at = now() WHERE id = $1 AND invalidated_at IS NULL`;
const ALLE_BEENDEN_SQL = `UPDATE session SET invalidated_at = now() WHERE tenant_id = $1 AND invalidated_at IS NULL`;

const SITZUNGEN = z.array(
  z.object({
    id: z.string(),
    sub: z.string(),
    tenantId: z.string(),
    expires_at: z.date(),
    invalidated_at: z.date().nullable(),
    workosSessionId: z.string().nullable(),
  }),
);

type Sitzung = z.infer<typeof SITZUNGEN>[number];

interface NeueSitzung {
  sub: string;
  tenantId: string;
  ttlSeconds: number;
  workosSessionId?: string | null | undefined;
}

interface Sitzungen {
  create: (angaben: NeueSitzung) => Promise<{ id: string }>;
  get: (id: string) => Promise<Sitzung | null>;
  invalidateById: (id: string) => Promise<void>;
  invalidateByTenant: (tenantId: string) => Promise<void>;
}

export async function sitzungEintragen(
  client: Verbindung,
  { sub, tenantId, ttlSeconds, workosSessionId = null }: NeueSitzung,
): Promise<{ id: string }> {
  const id = crypto.randomUUID();
  await client.query(EINTRAGEN_SQL, [id, sub, tenantId, String(ttlSeconds), workosSessionId]);
  return { id };
}

export async function sitzungenBeenden(client: Verbindung, tenantId: string): Promise<void> {
  await client.query(ALLE_BEENDEN_SQL, [tenantId]);
}

export function makeSessions(runner: Laeufer): Sitzungen {
  return {
    create: (angaben) => runner.withClient((client) => sitzungEintragen(client, angaben)),
    async get(id) {
      const { rows } = await runner.withClient((client) => client.query(LESEN_SQL, [id]));
      return SITZUNGEN.parse(rows)[0] ?? null;
    },
    async invalidateById(id) {
      await runner.withClient((client) => client.query(BEENDEN_SQL, [id]));
    },
    invalidateByTenant: (tenantId) => runner.withClient((client) => sitzungenBeenden(client, tenantId)),
  };
}

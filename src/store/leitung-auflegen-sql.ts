interface Verbindung {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
}

interface Laeufer {
  withClient: <T>(arbeit: (client: Verbindung) => Promise<T>) => Promise<T>;
}

export interface Vermerk {
  leitung: string;
  weg: "callControl" | "texml";
  provider: string | null;
  callId: string;
  tenantId: string;
  gewolltUm: string;
  versuche: number;
}

const SPALTEN = "leitung, weg, provider, call_id, tenant_id, gewollt_um, versuche";
const inMs = (parameter: string) => `now() + ${parameter}::double precision * interval '1 millisecond'`;

const VERMERKEN_SQL = `INSERT INTO leitung_auflegen (leitung, weg, provider, call_id, tenant_id, faellig_um, lease_bis, versuche)
  VALUES ($1, $2, $3, $4, $5, now(), ${inMs("$6")}, 1)
  ON CONFLICT (leitung) DO UPDATE SET lease_bis = ${inMs("$6")}, versuche = leitung_auflegen.versuche + 1
  WHERE leitung_auflegen.lease_bis IS NULL OR leitung_auflegen.lease_bis <= now()
  RETURNING ${SPALTEN}`;
const FAELLIG_SQL = `WITH faellig AS (
  SELECT leitung FROM leitung_auflegen
  WHERE faellig_um <= now() AND (lease_bis IS NULL OR lease_bis <= now())
  ORDER BY faellig_um LIMIT $1 FOR UPDATE SKIP LOCKED)
UPDATE leitung_auflegen a SET lease_bis = ${inMs("$2")}, versuche = a.versuche + 1
FROM faellig WHERE a.leitung = faellig.leitung
RETURNING a.leitung, a.weg, a.provider, a.call_id, a.tenant_id, a.gewollt_um, a.versuche`;
const VERSCHIEBEN_SQL = `UPDATE leitung_auflegen SET faellig_um = ${inMs("$2")}, lease_bis = NULL WHERE leitung = $1`;
const ERLEDIGEN_SQL = `DELETE FROM leitung_auflegen WHERE leitung = $1`;

const vermerkVon = (zeile: Record<string, unknown>): Vermerk => ({
  leitung: String(zeile["leitung"]),
  weg: zeile["weg"] === "texml" ? "texml" : "callControl",
  provider: typeof zeile["provider"] === "string" ? zeile["provider"] : null,
  callId: String(zeile["call_id"]),
  tenantId: String(zeile["tenant_id"]),
  gewolltUm: zeile["gewollt_um"] instanceof Date ? zeile["gewollt_um"].toISOString() : String(zeile["gewollt_um"]),
  versuche: Number(zeile["versuche"]),
});

export interface LeitungAuflegenSpeicher {
  vermerkeAuflegen: (vermerk: { leitung: string; weg: "callControl" | "texml"; provider: string | null | undefined; callId: string; tenantId: string; leaseMs: number }) => Promise<Vermerk | null>;
  faelligeAuflegungen: (anfrage: { limit: number; leaseMs: number }) => Promise<Vermerk[]>;
  verschiebeAuflegen: (anfrage: { leitung: string; wartenMs: number }) => Promise<void>;
  auflegenErledigt: (leitung: string) => Promise<void>;
}

export function macheLeitungAuflegenSql(runner: Laeufer): LeitungAuflegenSpeicher {
  const frage = (sql: string, werte: unknown[]) => runner.withClient(async (client) => (await client.query(sql, werte)).rows);
  return {
    vermerkeAuflegen: async ({ leitung, weg, provider, callId, tenantId, leaseMs }) => {
      const zeile = (await frage(VERMERKEN_SQL, [leitung, weg, provider ?? null, callId, tenantId, leaseMs]))[0];
      return zeile ? vermerkVon(zeile) : null;
    },
    faelligeAuflegungen: async ({ limit, leaseMs }) =>
      (await frage(FAELLIG_SQL, [limit, leaseMs])).map(vermerkVon),
    verschiebeAuflegen: async ({ leitung, wartenMs }) => {
      await frage(VERSCHIEBEN_SQL, [leitung, wartenMs]);
    },
    auflegenErledigt: async (leitung) => {
      await frage(ERLEDIGEN_SQL, [leitung]);
    },
  };
}

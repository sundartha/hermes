import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { liesUeberAlleKunden, type Leser } from "../db/ueber-alle-kunden.ts";
import { beanspruecheJeKunde } from "./kunde-mit-faelligem.ts";

interface Zeile extends Record<string, unknown> {
  leitung: string;
  tenant_id: string;
}

interface Laeufer {
  withClient: <T>(arbeit: (client: Leser<Zeile>) => Promise<T>) => Promise<T>;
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

const GRUND = "Beansprucht faellige Leitungen mehrerer Kunden in einem Zug";
const SPALTEN = "leitung, weg, provider, call_id, tenant_id, gewollt_um, versuche";
const IST_FAELLIG = "faellig_um <= now() AND (lease_bis IS NULL OR lease_bis <= now())";
const inMs = (parameter: string) => `now() + ${parameter}::double precision * interval '1 millisecond'`;

const VERMERKEN_SQL = `INSERT INTO leitung_auflegen (leitung, weg, provider, call_id, tenant_id, faellig_um, lease_bis, versuche)
  VALUES ($1, $2, $3, $4, $5, now(), ${inMs("$6")}, 1)
  ON CONFLICT (leitung) DO UPDATE SET lease_bis = ${inMs("$6")}, versuche = leitung_auflegen.versuche + 1
  WHERE ($7::boolean OR leitung_auflegen.versuche = 0) AND (leitung_auflegen.lease_bis IS NULL OR leitung_auflegen.lease_bis <= now())
  RETURNING ${SPALTEN}`;
const FAELLIGE_SUCHEN_SQL = `SELECT leitung, tenant_id FROM leitung_auflegen WHERE ${IST_FAELLIG} ORDER BY faellig_um LIMIT $1`;
const BEANSPRUCHEN_SQL = `UPDATE leitung_auflegen SET lease_bis = ${inMs("$3")}, versuche = versuche + 1
  WHERE leitung IN (SELECT leitung FROM leitung_auflegen
    WHERE tenant_id = $1 AND leitung = ANY($2::text[]) AND ${IST_FAELLIG} FOR UPDATE SKIP LOCKED)
  RETURNING ${SPALTEN}`;
const VERSCHIEBEN_SQL = `UPDATE leitung_auflegen SET faellig_um = ${inMs("$3")}, lease_bis = NULL WHERE tenant_id = $1 AND leitung = $2`;
const ERLEDIGEN_SQL = "DELETE FROM leitung_auflegen WHERE tenant_id = $1 AND leitung = $2";
const KUNDE_SQL = "SELECT leitung, tenant_id FROM leitung_auflegen WHERE leitung = $1";

const vermerkVon = (zeile: Zeile): Vermerk => ({
  leitung: zeile.leitung,
  weg: zeile["weg"] === "texml" ? "texml" : "callControl",
  provider: typeof zeile["provider"] === "string" ? zeile["provider"] : null,
  callId: String(zeile["call_id"]),
  tenantId: zeile.tenant_id,
  gewolltUm: new Date(Number(zeile["gewollt_um"])).toISOString(),
  versuche: Number(zeile["versuche"]),
});

export interface LeitungAuflegenSpeicher {
  vermerkeAuflegen: (vermerk: { leitung: string; weg: "callControl" | "texml"; provider: string | null | undefined; callId: string; tenantId: string; leaseMs: number; meldetSichNoch: boolean }) => Promise<Vermerk | null>;
  faelligeAuflegungen: (anfrage: { limit: number; leaseMs: number }) => Promise<Vermerk[]>;
  verschiebeAuflegen: (anfrage: { leitung: string; tenantId: string; wartenMs: number }) => Promise<void>;
  auflegenErledigt: (anfrage: { leitung: string; tenantId: string }) => Promise<void>;
  kundeDerLeitung: (leitung: string) => Promise<string | undefined>;
}

export function macheLeitungAuflegenSql({ runner, schreiber }: { runner: Laeufer; schreiber: Laeufer }): LeitungAuflegenSpeicher {
  const beimKunden = (tenantId: string, sql: string, werte: unknown[]) =>
    schreiber.withClient((client) => imMandantenArbeit(client, { tenantId }, async () => (await client.query(sql, werte)).rows));
  return {
    vermerkeAuflegen: async ({ leitung, weg, provider, callId, tenantId, leaseMs, meldetSichNoch }) => {
      const [zeile] = await beimKunden(tenantId, VERMERKEN_SQL, [leitung, weg, provider ?? null, callId, tenantId, leaseMs, meldetSichNoch]);
      return zeile ? vermerkVon(zeile) : null;
    },
    faelligeAuflegungen: async ({ limit, leaseMs }) => {
      const beansprucht = await beanspruecheJeKunde({ runner, schreiber }, {
        grund: GRUND,
        suche: FAELLIGE_SUCHEN_SQL,
        werte: [limit],
        beanspruchen: (client, { tenantId, zeilen }) => client.query(BEANSPRUCHEN_SQL, [tenantId, zeilen.map(({ leitung }) => leitung), leaseMs]),
      });
      return beansprucht.map(vermerkVon);
    },
    verschiebeAuflegen: async ({ leitung, tenantId, wartenMs }) => {
      await beimKunden(tenantId, VERSCHIEBEN_SQL, [tenantId, leitung, wartenMs]);
    },
    auflegenErledigt: async ({ leitung, tenantId }) => {
      await beimKunden(tenantId, ERLEDIGEN_SQL, [tenantId, leitung]);
    },
    kundeDerLeitung: async (leitung) => (await liesUeberAlleKunden(runner, KUNDE_SQL, { werte: [leitung] }))[0]?.tenant_id,
  };
}

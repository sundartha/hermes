import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import type { Leser } from "../db/ueber-alle-kunden.ts";
import { MS_PER_MINUTE, angehalteneZeit } from "../utils/eingang.ts";
import { beanspruecheJeKunde } from "./kunde-mit-faelligem.ts";

interface Zeile extends Record<string, unknown> {
  call_id: string;
  tenant_id: string;
}

interface Laeufer {
  withClient: <T>(arbeit: (client: Leser<Zeile>) => Promise<T>) => Promise<T>;
}

export interface FaelligeNachfrage {
  callId: string;
  lebteUm: string | null;
}

export interface LeitungNachfrageSpeicher {
  faelligeNachfragen: (anfrage: { limit: number }) => Promise<FaelligeNachfrage[]>;
  vermerkeLeitungLebt: (vermerk: { callId: string; tenantId: string; lebteUm: string }) => Promise<void>;
}

const ABSTAND_MS = MS_PER_MINUTE;
const GRUND = "Beansprucht faellige Nachfragen mehrerer Kunden in einem Zug";
const jetztSql = (parameter: string) => `COALESCE(${parameter}::timestamptz, now())`;
const faelligSql = (jetzt: string) => `art = 'beginn' AND (nachfrage_um IS NULL OR nachfrage_um <= ${jetzt})`;

const SUCHEN_SQL = `SELECT call_id, tenant_id FROM (
  SELECT call_id, tenant_id, nachfrage_um, row_number() OVER (PARTITION BY tenant_id ORDER BY nachfrage_um NULLS FIRST, call_id) AS platz
  FROM anruf_frist WHERE ${faelligSql(jetztSql("$2"))}) kandidaten
ORDER BY platz, nachfrage_um NULLS FIRST LIMIT $1`;
const BEANSPRUCHEN_SQL = `UPDATE anruf_frist SET nachfrage_um = ${jetztSql("$3")} + $4::double precision * interval '1 millisecond'
  WHERE art = 'beginn' AND call_id IN (SELECT call_id FROM anruf_frist
    WHERE tenant_id = $1 AND call_id = ANY($2::text[]) AND ${faelligSql(jetztSql("$3"))} FOR UPDATE SKIP LOCKED)
  RETURNING call_id, tenant_id, lebte_um`;
const LEBT_SQL = "UPDATE anruf_frist SET lebte_um = $3::timestamptz WHERE tenant_id = $1 AND call_id = $2 AND art = 'beginn'";

export function macheLeitungNachfrageSql({ runner, schreiber }: { runner: Laeufer; schreiber: Laeufer }): LeitungNachfrageSpeicher {
  return {
    faelligeNachfragen: async ({ limit }) => {
      const jetzt = angehalteneZeit();
      const beansprucht = await beanspruecheJeKunde({ runner, schreiber }, {
        grund: GRUND,
        suche: SUCHEN_SQL,
        werte: [limit, jetzt],
        beanspruchen: (client, { tenantId, zeilen }) => client.query(BEANSPRUCHEN_SQL, [tenantId, zeilen.map(({ call_id: callId }) => callId), jetzt, ABSTAND_MS]),
      });
      return beansprucht.map((zeile) => ({
        callId: zeile.call_id,
        lebteUm: zeile["lebte_um"] == null ? null : new Date(Number(zeile["lebte_um"])).toISOString(),
      }));
    },
    vermerkeLeitungLebt: async ({ callId, tenantId, lebteUm }) => {
      await schreiber.withClient((client) => imMandantenArbeit(client, { tenantId }, () => client.query(LEBT_SQL, [tenantId, callId, lebteUm])));
    },
  };
}

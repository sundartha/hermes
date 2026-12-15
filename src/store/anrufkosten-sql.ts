import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";

const KONTEXT_SQL = `SELECT set_config('app.current_tenant', $1, false)`;
const MANDANTEN_SQL = `SELECT id FROM tenant ORDER BY id`;
const OFFENE_SQL = `SELECT call.id, call.tenant_id, call.direction, call.to_e164, call.answered_at,
    call.answered_unclear_reason, call.ended_at, call.elevenlabs_conversation_id,
    anruf_kosten.call_id IS NOT NULL AS zeile_vorhanden
  FROM call LEFT JOIN anruf_kosten ON anruf_kosten.call_id = call.id
  WHERE call.tenant_id = $1 AND call.status <> $2 AND call.ended_at >= $3 COLLATE "C"
    AND ((anruf_kosten.call_id IS NULL AND call.ended_at <= $4 COLLATE "C")
      OR (anruf_kosten.elevenlabs_geprueft_am IS NULL AND call.ended_at <= $5 COLLATE "C"))
  ORDER BY call.ended_at ASC`;
const ABLEGEN_SQL = `INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, elevenlabs_geprueft_am,
    telnyx_minuten, telnyx_mikro_usd)
  VALUES ($1, $2, $3, CASE WHEN $4::boolean THEN now() END, $5, $6) ON CONFLICT DO NOTHING`;
const GEPRUEFT_SQL = `UPDATE anruf_kosten SET elevenlabs_mikro_usd = $3, elevenlabs_geprueft_am = now()
  WHERE call_id = $1 AND tenant_id = $2 AND elevenlabs_geprueft_am IS NULL`;

interface Zeile {
  id: string;
  tenant_id: string;
  direction: string;
  to_e164: string | null;
  answered_at: string | null;
  answered_unclear_reason: string | null;
  ended_at: string;
  elevenlabs_conversation_id: string | null;
  zeile_vorhanden: boolean;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Runner {
  withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
}

export interface OffenerAnruf {
  id: string;
  tenantId: string;
  direction: string;
  toE164: string | null;
  answeredAt: string | null;
  answeredUnclearReason: string | null;
  endedAt: string;
  elevenlabsConversationId: string | null;
  zeileVorhanden: boolean;
}

export interface OffeneAnrufeAnfrage {
  seitIso: string;
  bisIso: string;
  reifBisIso: string;
}

export interface KostenZeile {
  tenantId: string;
  callId: string;
  elevenlabsMikroUsd: number;
  geprueft: boolean;
  telnyxMinuten: number;
  telnyxMikroUsd: number;
}

export interface Anrufkosten {
  offeneAnrufe: (anfrage: OffeneAnrufeAnfrage) => Promise<OffenerAnruf[]>;
  ablegen: (zeile: KostenZeile) => Promise<void>;
  elevenlabsGeprueft: (aenderung: { tenantId: string; callId: string; elevenlabsMikroUsd: number }) => Promise<void>;
}

const zuAnruf = (zeile: Zeile): OffenerAnruf => ({
  id: zeile.id,
  tenantId: zeile.tenant_id,
  direction: zeile.direction,
  toE164: zeile.to_e164,
  answeredAt: zeile.answered_at,
  answeredUnclearReason: zeile.answered_unclear_reason,
  endedAt: zeile.ended_at,
  elevenlabsConversationId: zeile.elevenlabs_conversation_id,
  zeileVorhanden: zeile.zeile_vorhanden,
});

export function makePostgresAnrufkosten(runner: Runner): Anrufkosten {
  const imKontext = (tenantId: string, abfrage: string, werte: unknown[]) =>
    runner.withClient(async (client) => {
      await client.query(KONTEXT_SQL, [tenantId]);
      await client.query(abfrage, werte);
    });
  return {
    offeneAnrufe: ({ seitIso, bisIso, reifBisIso }) =>
      runner.withClient(async (client) => {
        const offene: OffenerAnruf[] = [];
        for (const { id } of (await client.query(MANDANTEN_SQL)).rows) {
          await client.query(KONTEXT_SQL, [id]);
          const { rows } = await client.query(OFFENE_SQL, [id, ANRUF_AKTIV, seitIso, bisIso, reifBisIso]);
          offene.push(...rows.map(zuAnruf));
        }
        return offene;
      }),
    ablegen: async (zeile) => {
      await imKontext(zeile.tenantId, ABLEGEN_SQL, [
        zeile.callId, zeile.tenantId, zeile.elevenlabsMikroUsd, zeile.geprueft, zeile.telnyxMinuten, zeile.telnyxMikroUsd,
      ]);
    },
    elevenlabsGeprueft: async ({ tenantId, callId, elevenlabsMikroUsd }) => {
      await imKontext(tenantId, GEPRUEFT_SQL, [callId, tenantId, elevenlabsMikroUsd]);
    },
  };
}

export function macheAnrufkostenFassade(offenes: () => Anrufkosten | null | undefined): Anrufkosten {
  return {
    offeneAnrufe: (anfrage) => offenes()?.offeneAnrufe(anfrage) ?? Promise.resolve([]),
    ablegen: (zeile) => offenes()?.ablegen(zeile) ?? Promise.resolve(),
    elevenlabsGeprueft: (aenderung) => offenes()?.elevenlabsGeprueft(aenderung) ?? Promise.resolve(),
  };
}
